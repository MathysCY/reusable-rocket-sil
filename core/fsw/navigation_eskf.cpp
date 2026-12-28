#include "navigation_eskf.hpp"
#include <Eigen/Cholesky>
#include <cmath>

namespace rocket::fsw {

namespace {
constexpr double kEarthRadiusM = 6371000.0;

double gravity_at_alt(double z_m) {
    const double h = std::max(0.0, z_m);
    const double r = kEarthRadiusM / (kEarthRadiusM + h);
    return kGravity0 * r * r;
}

int count_bits(uint16_t mask) {
    int c = 0;
    while (mask) {
        c += (mask & 1u);
        mask >>= 1;
    }
    return c;
}
} // namespace

NavigationESKF::NavigationESKF(const icd::VehicleParams& nominal_vehicle,
                               const icd::SensorConfig& sensor_cfg)
    : vp_(nominal_vehicle), sc_(sensor_cfg) {}

void NavigationESKF::initialize(const Vec3& pos_l,
                                const Vec3& vel_l,
                                const Quat& quat_lb,
                                double initial_mass_kg,
                                bool tight_init) {
    state_ = NavState{};
    state_.pos_l = pos_l;
    state_.vel_l = vel_l;
    state_.quat_lb = canonicalize_quat(quat_lb);
    state_.mass_kg = initial_mass_kg;
    state_.gnss_healthy = true;
    state_.radar_healthy = true;
    last_gnss_time_s_ = 0.0;
    last_radar_time_s_ = 0.0;
    last_trn_time_s_ = -100.0;
    last_air_data_time_s_ = -100.0;
    est_throttle_ = 0.0;
    est_outer_throttle_ = 0.0;
    gnss_updates_count_ = 0;
    consecutive_gnss_rejects_ = 0;
    prev_engine_health_mask_ = 0xFFFFu;
    engine_mask_stable_s_ = 10.0;
    prev_air_alt_m_ = -1.0;
    prev_air_wind_mag_ = 0.0;
    has_prev_imu_ = false;
    prev_omega_b_.setZero();
    alpha_est_b_.setZero();
    history_.clear();

    P_.setZero();
    const double s = tight_init ? 0.25 : 1.0;
    P_.block<3, 3>(0, 0)   = Mat3::Identity() * std::pow(2.5 * s, 2);
    P_.block<3, 3>(3, 3)   = Mat3::Identity() * std::pow(0.6 * s, 2);
    P_.block<3, 3>(6, 6)   = Mat3::Identity() * std::pow(2.5 * kDeg2Rad * s, 2);
    P_.block<3, 3>(9, 9)   = Mat3::Identity() * std::pow(std::max(sc_.accel_bias_init_std, 0.01) * 1.5, 2);
    P_.block<3, 3>(12, 12) = Mat3::Identity() * std::pow(std::max(sc_.gyro_bias_init_std, 0.0002) * 1.5, 2);

    update_std_telemetry();
}

void NavigationESKF::predict(double dt,
                             const icd::ImuMeasurement& imu,
                             const icd::ActuatorCommand& last_cmd,
                             uint16_t engine_health_mask,
                             double leg_deploy_progress) {
    if (dt <= 0.0 || !imu.valid) return;

    state_.time_s = imu.timestamp_s;
    state_.leg_deploy_progress = clamp(leg_deploy_progress, 0.0, 1.0);
    state_.time_since_gnss_s = state_.time_s - last_gnss_time_s_;
    state_.time_since_radar_s = state_.time_s - last_radar_time_s_;
    state_.time_since_trn_s = state_.time_s - last_trn_time_s_;
    state_.gnss_healthy = (state_.time_since_gnss_s < 0.8);
    state_.trn_locked = (state_.time_since_trn_s < 0.45);

    const double z_cg_est = vp_.cg_z_from_nozzle(state_.mass_kg, state_.leg_deploy_progress);
    const double z_nozzle_est = state_.pos_l.z() - z_cg_est;
    // Radar is expected to report valid measurements once inside range (< 550 m AGL)
    state_.radar_healthy = (z_nozzle_est > sc_.radar_max_range_m * 0.92) || (state_.time_since_radar_s < 0.5);

    // 1. Multi-engine propellant dead-reckoning mass estimate (1st-order engine lag)
    const uint16_t lit_mask = (last_cmd.engine_ignition && state_.mass_kg > vp_.dry_mass_kg)
        ? static_cast<uint16_t>((last_cmd.engine_cmd_mask == 0 ? 0x001u : last_cmd.engine_cmd_mask) & engine_health_mask)
        : 0u;
    const bool center_lit = (lit_mask & 0x001u) != 0u;
    const int n_outer_lit = (vp_.num_engines >= 3) ? count_bits(static_cast<uint16_t>(lit_mask & ~0x001u)) : 0;

    const double target_c = center_lit ? clamp(last_cmd.throttle, vp_.min_throttle, 1.0) : 0.0;
    const double tau_c = (target_c > 0.0) ? vp_.engine_tau_s : 0.04;
    est_throttle_ += (1.0 - std::exp(-dt / std::max(tau_c, 1e-4))) * (target_c - est_throttle_);
    if (!center_lit && est_throttle_ < 1e-3) est_throttle_ = 0.0;

    const double target_o = (n_outer_lit > 0) ? clamp(last_cmd.throttle, vp_.min_throttle, 1.0) * n_outer_lit : 0.0;
    const double tau_o = (target_o > 0.0) ? vp_.engine_tau_s : 0.04;
    est_outer_throttle_ += (1.0 - std::exp(-dt / std::max(tau_o, 1e-4))) * (target_o - est_outer_throttle_);
    if (n_outer_lit == 0 && est_outer_throttle_ < 1e-3) est_outer_throttle_ = 0.0;

    const double total_th_equiv = est_throttle_ + est_outer_throttle_;
    if (total_th_equiv > 0.01 && state_.mass_kg > vp_.dry_mass_kg) {
        const double mdot = -(total_th_equiv * vp_.max_thrust_vac_n) / (vp_.isp_vac_s * kGravity0);
        state_.mass_kg = std::max(vp_.dry_mass_kg, state_.mass_kg + mdot * dt);
    }

    // 2. Unbiased angular velocity & low-pass filtered angular acceleration
    const Vec3 omega_b = imu.gyro_b - state_.bg_b;
    if (has_prev_imu_) {
        const Vec3 raw_alpha = (omega_b - prev_omega_b_) / dt;
        const double lpf = clamp(dt / (0.04 + dt), 0.0, 1.0);
        alpha_est_b_ += lpf * (raw_alpha - alpha_est_b_);
    } else {
        alpha_est_b_.setZero();
        has_prev_imu_ = true;
    }
    prev_omega_b_ = omega_b;
    state_.omega_b = omega_b;

    // 3. Lever-arm compensated specific force at instantaneous CG
    const double z_cg = vp_.cg_z_from_nozzle(state_.mass_kg, state_.leg_deploy_progress);
    const Vec3 r_imu_b(0.0, 0.0, vp_.imu_z_m - z_cg);
    const Vec3 lever_accel_b = alpha_est_b_.cross(r_imu_b)
                             + omega_b.cross(omega_b.cross(r_imu_b));
    const Vec3 f_cg_b = (imu.accel_specific_b - state_.ba_b) - lever_accel_b;

    // 4. Midpoint strapdown nominal state integration
    const Quat q_mid = canonicalize_quat(state_.quat_lb * exp_so3_quat(0.5 * omega_b * dt));
    const Mat3 R_lb = state_.quat_lb.toRotationMatrix();
    const Mat3 R_mid = q_mid.toRotationMatrix();

    // Spherical WGS-84 J2 gravity + Earth Coriolis when operating on rotating spherical Earth!
    Vec3 g_l(0.0, 0.0, -gravity_at_alt(state_.pos_l.z()));
    Vec3 coriolis_l = Vec3::Zero();
    if (vp_.enable_spherical_earth) {
        constexpr double kWgs84A = 6378137.0;
        constexpr double kWgs84Flat = 1.0 / 298.257223563;
        constexpr double kOmegaEarth = 7.2921150e-5;
        constexpr double kJ2 = 1.08262668e-3;

        const double lat = vp_.launch_latitude_deg * kDeg2Rad;
        const double sin_lat = std::sin(lat);
        const double cos_lat = std::cos(lat);
        const double R_e = kWgs84A * (1.0 - kWgs84Flat * sin_lat * sin_lat);

        const Vec3 r_geo(state_.pos_l.x(), state_.pos_l.y(), R_e + state_.pos_l.z());
        const double r_norm = std::max(r_geo.norm(), 1.0);
        const double inv_r = R_e / r_norm;
        const double inv_r2 = inv_r * inv_r;
        const double j2_scale = 1.0 + 1.5 * kJ2 * inv_r2 * (1.0 - 3.0 * sin_lat * sin_lat);
        const double j2_pad0 = 1.0 + 1.5 * kJ2 * (1.0 - 3.0 * sin_lat * sin_lat);
        const double g_mag = kGravity0 * inv_r2 * (j2_scale / j2_pad0);
        const Vec3 g_central_j2 = -(g_mag / r_norm) * r_geo;

        const Vec3 omega_e_l(0.0, kOmegaEarth * cos_lat, kOmegaEarth * sin_lat);
        const Vec3 r_pad0(0.0, 0.0, R_e);
        const Vec3 a_cent_delta = -omega_e_l.cross(omega_e_l.cross(r_geo - r_pad0));
        coriolis_l = -2.0 * omega_e_l.cross(state_.vel_l);
        g_l = g_central_j2 + a_cent_delta;
    }

    const Vec3 f_cg_l = R_mid * f_cg_b;
    const Vec3 a_l = f_cg_l + g_l + coriolis_l;

    if (engine_health_mask != prev_engine_health_mask_) {
        prev_engine_health_mask_ = engine_health_mask;
        engine_mask_stable_s_ = 0.0;
    } else {
        engine_mask_stable_s_ += dt;
    }

    // 4b. Online IMU-based disturbance acceleration observer + Phase 3B Adaptive Thrust/CG Estimators
    Vec3 a_thrust_nom_l = Vec3::Zero();
    double t_nom_total = 0.0;
    if (total_th_equiv > 0.01 && state_.mass_kg > vp_.dry_mass_kg) {
        double rho_isa = 1.225, p_atm = 101325.0, a_isa = 340.3;
        icd::isa_atmosphere_simple(std::max(0.0, state_.pos_l.z()), rho_isa, p_atm, a_isa);
        const int n_eng_eff = (est_throttle_ > 0.01 ? 1 : 0) + n_outer_lit;
        const double p_loss = p_atm * vp_.nozzle_exit_area_m2 * std::max(1, n_eng_eff)
                            * std::min(1.0, total_th_equiv / std::max(vp_.min_throttle, 0.1));
        t_nom_total = std::max(0.0, total_th_equiv * vp_.max_thrust_vac_n - p_loss);
        const double dy = last_cmd.gimbal_y_rad;
        const double dz = last_cmd.gimbal_z_rad;
        const Vec3 f_tvc_b = (t_nom_total * state_.thrust_eff_est)
                           * Vec3(std::sin(dy) * std::cos(dz), -std::sin(dz), std::cos(dy) * std::cos(dz));
        a_thrust_nom_l = R_mid * (f_tvc_b / std::max(state_.mass_kg, vp_.dry_mass_kg));

        // Online Adaptive Thrust Efficiency Estimator eta_T (purely from IMU specific force!)
        // Gated to steady burn, stable engine health mask (>0.45 s), and moderate dynamic pressure (<9.5 kPa)
        // so high-Mach Entry Burn drag or outer engine-out transients never bias center-engine eta_T!
        const bool steady_burn = last_cmd.engine_ignition && (total_th_equiv > 0.38) &&
                                 (engine_mask_stable_s_ > 0.45) &&
                                 (std::abs(target_c - est_throttle_) < 0.04) &&
                                 (std::abs(target_o - est_outer_throttle_) < 0.06) &&
                                 (z_nozzle_est > 18.0) &&
                                 (state_.mass_kg > vp_.dry_mass_kg + 150.0);
        if (steady_burn && t_nom_total > 40000.0) {
            const Vec3 v_rel_b = R_mid.transpose() * (state_.vel_l - state_.wind_est_l);
            const double q_b = 0.5 * rho_isa * v_rel_b.squaredNorm();
            if (q_b < 9500.0) {
                // Account for fuselage + deployed grid fins axial drag with SRP shielding factor (~0.68x)
                const double fin_area_eq = vp_.has_grid_fins ? (4.0 * 0.24 * vp_.grid_fin_area_m2) : 0.0;
                const double a_drag_z_est = (q_b > 20.0)
                    ? clamp(-0.68 * 0.5 * rho_isa * (vp_.ref_area_m2 * vp_.cd_axial_base + fin_area_eq)
                            * std::abs(v_rel_b.z()) * v_rel_b.z()
                            / std::max(state_.mass_kg, vp_.dry_mass_kg), -8.0, 8.0)
                    : 0.0;
                const double a_th_nom_z = (t_nom_total * std::cos(dy) * std::cos(dz))
                                        / std::max(state_.mass_kg, vp_.dry_mass_kg);
                if (a_th_nom_z > 5.0) {
                    const double a_th_meas_z = f_cg_b.z() - a_drag_z_est;
                    const double eta_raw = clamp(a_th_meas_z / a_th_nom_z, 0.58, 1.04);
                    // Nominal +/-3.5% deadzone prevents drag model noise from perturbing healthy Hoverslam!
                    const double eta_target = (std::abs(eta_raw - 1.0) < 0.035) ? 1.0 : eta_raw;
                    const double lpf_eta = clamp(dt / (0.42 + dt), 0.0, 1.0);
                    state_.thrust_eff_est += lpf_eta * (eta_target - state_.thrust_eff_est);
                    state_.thrust_eff_est = clamp(state_.thrust_eff_est, 0.60, 1.03);
                }
            }

            // Online Axial CG / TVC Lever-Arm Offset Observer (low-q powered TVC slews)
            if (q_b < 2500.0 && std::abs(dy) > 2.2 * kDeg2Rad) {
                const double l_nom = std::max(0.5, vp_.tvc_lever_arm_m(state_.mass_kg, state_.leg_deploy_progress));
                const double J_perp = vp_.inertia_body(state_.mass_kg, state_.leg_deploy_progress)(0, 0);
                const double alpha_y_nom = -(l_nom * t_nom_total * state_.thrust_eff_est * std::sin(dy)) / std::max(J_perp, 200.0);
                if (std::abs(alpha_y_nom) > 0.14) {
                    const double ratio_l = clamp(alpha_est_b_.y() / alpha_y_nom, 0.85, 1.15);
                    const double cg_off_raw = clamp((ratio_l - 1.0) * l_nom, -1.5, 1.5);
                    state_.cg_offset_est_m += clamp(dt / (2.2 + dt), 0.0, 1.0) * (cg_off_raw - state_.cg_offset_est_m);
                }
            }
        }
    }
    const Vec3 a_dist_raw = f_cg_l - a_thrust_nom_l;
    const double lpf_d = clamp(dt / (0.90 + dt), 0.0, 1.0);
    state_.a_dist_est_l += lpf_d * (a_dist_raw - state_.a_dist_est_l);
    const double d_norm = state_.a_dist_est_l.norm();
    if (d_norm > 6.5) {
        state_.a_dist_est_l *= (6.5 / d_norm);
    }

    state_.pos_l += state_.vel_l * dt + 0.5 * a_l * dt * dt;
    state_.vel_l += a_l * dt;
    state_.quat_lb = canonicalize_quat(state_.quat_lb * exp_so3_quat(omega_b * dt));

    // Store history for GNSS latency compensation
    history_.push_back(HistoryEntry{state_.time_s, state_.pos_l, state_.vel_l});
    while (history_.size() > 60) {
        history_.pop_front();
    }

    // 5. Error-state transition matrix Fx (15x15)
    Mat15 Fx = Mat15::Identity();
    Fx.block<3, 3>(0, 3)   = Mat3::Identity() * dt;
    Fx.block<3, 3>(3, 6)   = -R_lb * skew(f_cg_b) * dt;
    Fx.block<3, 3>(3, 9)   = -R_lb * dt;
    Fx.block<3, 3>(6, 6)   = exp_so3_quat(-omega_b * dt).toRotationMatrix();
    Fx.block<3, 3>(6, 12)  = -Mat3::Identity() * dt;

    // 6. Discrete process noise covariance Qd (includes lever-arm derivative + IMU scale-factor uncertainty)
    const double lever_sigma = 0.08 * alpha_est_b_.norm() * std::abs(r_imu_b.z()) + 0.04;
    const double imu_sf_sigma = 0.0022 * f_cg_b.norm();
    const double sigma_a = std::hypot(std::hypot(std::max(sc_.accel_noise_std, 0.01), lever_sigma), imu_sf_sigma);
    const double sigma_g = std::hypot(std::max(sc_.gyro_noise_std, 0.0004), 0.0015 * omega_b.norm());
    const double sigma_ba = std::max(sc_.accel_bias_rw, 0.0005);
    const double sigma_bg = std::max(sc_.gyro_bias_rw, 0.00002);

    Mat15 Qd = Mat15::Zero();
    const double va = (sigma_a * dt) * (sigma_a * dt);
    const double vg = (sigma_g * dt) * (sigma_g * dt);
    Qd.block<3, 3>(0, 0)   = Mat3::Identity() * (0.25 * va * dt * dt + 1e-7);
    Qd.block<3, 3>(3, 3)   = Mat3::Identity() * (va + 1e-6);
    Qd.block<3, 3>(6, 6)   = Mat3::Identity() * (vg + 1e-9);
    Qd.block<3, 3>(9, 9)   = Mat3::Identity() * (sigma_ba * sigma_ba * dt);
    Qd.block<3, 3>(12, 12) = Mat3::Identity() * (sigma_bg * sigma_bg * dt);

    P_ = Fx * P_ * Fx.transpose() + Qd;
    P_ = 0.5 * (P_ + P_.transpose());
    update_std_telemetry();
}

void NavigationESKF::update_gnss(const icd::GnssMeasurement& gnss) {
    if (!gnss.valid) return;

    Vec3 z_pos = gnss.pos_l;
    Vec3 z_vel = gnss.vel_l;
    if (gnss.latency_s > 1e-4 && !history_.empty()) {
        // Linear interpolation in ESKF state history eliminates 10 ms bucket quantization during 4.5g burns!
        Vec3 h_pos = history_.front().pos_l;
        Vec3 h_vel = history_.front().vel_l;
        if (gnss.timestamp_s >= history_.back().time_s) {
            h_pos = history_.back().pos_l;
            h_vel = history_.back().vel_l;
        } else {
            for (size_t i = 1; i < history_.size(); ++i) {
                if (history_[i].time_s >= gnss.timestamp_s) {
                    const auto& h0 = history_[i - 1];
                    const auto& h1 = history_[i];
                    const double frac = clamp((gnss.timestamp_s - h0.time_s) / std::max(h1.time_s - h0.time_s, 1e-6), 0.0, 1.0);
                    h_pos = h0.pos_l + (h1.pos_l - h0.pos_l) * frac;
                    h_vel = h0.vel_l + (h1.vel_l - h0.vel_l) * frac;
                    break;
                }
            }
        }
        z_pos += (state_.pos_l - h_pos);
        z_vel += (state_.vel_l - h_vel);
    }

    Eigen::Matrix<double, 6, 1> y;
    y.head<3>() = z_pos - state_.pos_l;
    y.tail<3>() = z_vel - state_.vel_l;

    Eigen::Matrix<double, 6, 15> H = Eigen::Matrix<double, 6, 15>::Zero();
    H.block<3, 3>(0, 0) = Mat3::Identity();
    H.block<3, 3>(3, 3) = Mat3::Identity();

    const double sp = std::max(sc_.gnss_pos_noise_std, 0.08);
    const double sv = std::max(sc_.gnss_vel_noise_std, 0.02);
    Eigen::Matrix<double, 6, 6> R = Eigen::Matrix<double, 6, 6>::Zero();
    R(0, 0) = sp * sp;
    R(1, 1) = sp * sp;
    R(2, 2) = (1.3 * sp) * (1.3 * sp);
    R(3, 3) = sv * sv;
    R(4, 4) = sv * sv;
    R(5, 5) = (1.2 * sv) * (1.2 * sv);

    Eigen::Matrix<double, 6, 6> S = H * P_ * H.transpose() + R;
    Eigen::LDLT<Eigen::Matrix<double, 6, 6>> S_ldlt(S);
    const double nis = y.dot(S_ldlt.solve(y));
    state_.nis_gnss = nis;

    if (gnss_updates_count_ > 10 && nis > 45.0) {
        consecutive_gnss_rejects_++;
        if (consecutive_gnss_rejects_ < 4) {
            state_.gnss_reject_count++;
            return;
        }
        // Re-acquisition after blackout or high-g transient: inflate P_pos/P_vel and recover cleanly!
        P_.block<3, 3>(0, 0) += Mat3::Identity() * 25.0;
        P_.block<3, 3>(3, 3) += Mat3::Identity() * 4.0;
        S = H * P_ * H.transpose() + 4.0 * R;
        S_ldlt.compute(S);
    }
    consecutive_gnss_rejects_ = 0;

    const Eigen::Matrix<double, 15, 6> K = P_ * H.transpose() * S_ldlt.solve(Eigen::Matrix<double, 6, 6>::Identity());
    const Vec15 dx = K * y;

    const Mat15 I_KH = Mat15::Identity() - K * H;
    P_ = I_KH * P_ * I_KH.transpose() + K * R * K.transpose();
    P_ = 0.5 * (P_ + P_.transpose());

    inject_error_and_reset(dx);
    last_gnss_time_s_ = state_.time_s;
    state_.time_since_gnss_s = 0.0;
    state_.gnss_healthy = true;
    gnss_updates_count_++;
}

void NavigationESKF::update_radar(const icd::RadarMeasurement& radar,
                                  double expected_surface_z_m,
                                  double surface_sigma_m) {
    if (!radar.valid) return;

    const Mat3 R_lb = state_.quat_lb.toRotationMatrix();
    const double r22 = R_lb(2, 2);
    if (r22 < 0.45) return;

    const double z_cg = vp_.cg_z_from_nozzle(state_.mass_kg, state_.leg_deploy_progress);
    const double h_pred = (state_.pos_l.z() - expected_surface_z_m - r22 * z_cg) / r22;
    const double y = radar.range_m - h_pred;

    Eigen::Matrix<double, 1, 15> H = Eigen::Matrix<double, 1, 15>::Zero();
    H(0, 2) = 1.0 / r22;
    const Eigen::RowVector3d d_r22_dtheta = -R_lb.row(2) * skew(Vec3::UnitZ());
    H.block<1, 3>(0, 6) = -((state_.pos_l.z() - expected_surface_z_m) / (r22 * r22)) * d_r22_dtheta;

    const double sr = std::hypot(std::max(sc_.radar_noise_std, 0.03), std::max(0.0, surface_sigma_m));
    const double R = sr * sr;
    const double S = (H * P_ * H.transpose())(0, 0) + R;
    const double nis = (y * y) / std::max(S, 1e-9);
    state_.nis_radar = nis;

    if (nis > 30.0) {
        state_.radar_reject_count++;
        return;
    }

    const Vec15 K = (P_ * H.transpose()) / S;
    const Vec15 dx = K * y;

    const Mat15 I_KH = Mat15::Identity() - K * H;
    P_ = I_KH * P_ * I_KH.transpose() + (K * R) * K.transpose();
    P_ = 0.5 * (P_ + P_.transpose());

    inject_error_and_reset(dx);
    last_radar_time_s_ = state_.time_s;
    state_.time_since_radar_s = 0.0;
    state_.radar_healthy = true;
}

void NavigationESKF::update_mag(const icd::MagMeasurement& mag) {
    if (!mag.valid) return;

    const Mat3 R_lb = state_.quat_lb.toRotationMatrix();
    const Vec3 mag_north_l(0.0, 1.0, 0.0);
    const Vec3 m_pred_b = R_lb.transpose() * mag_north_l;
    const Vec3 y = mag.field_dir_b.normalized() - m_pred_b;

    Eigen::Matrix<double, 3, 15> H = Eigen::Matrix<double, 3, 15>::Zero();
    H.block<3, 3>(0, 6) = skew(m_pred_b);

    const double sm = std::max(sc_.mag_noise_std, 0.01);
    const Mat3 R = Mat3::Identity() * (sm * sm);
    const Mat3 S = H * P_ * H.transpose() + R;
    const Eigen::LDLT<Mat3> S_ldlt(S);

    const Eigen::Matrix<double, 15, 3> K = P_ * H.transpose() * S_ldlt.solve(Mat3::Identity());
    const Vec15 dx = K * y;

    const Mat15 I_KH = Mat15::Identity() - K * H;
    P_ = I_KH * P_ * I_KH.transpose() + K * R * K.transpose();
    P_ = 0.5 * (P_ + P_.transpose());

    inject_error_and_reset(dx);
}

void NavigationESKF::update_trn(const icd::TrnMeasurement& trn) {
    if (!trn.valid) return;

    const Vec2 y(trn.pos_xy_l.x() - state_.pos_l.x(),
                 trn.pos_xy_l.y() - state_.pos_l.y());

    Eigen::Matrix<double, 2, 15> H = Eigen::Matrix<double, 2, 15>::Zero();
    H(0, 0) = 1.0;
    H(1, 1) = 1.0;

    const double s_xy = std::max(trn.sigma_xy_m, 0.15);
    const Eigen::Matrix2d R = Eigen::Matrix2d::Identity() * (s_xy * s_xy);
    const Eigen::Matrix2d S = H * P_ * H.transpose() + R;
    const Eigen::LDLT<Eigen::Matrix2d> S_ldlt(S);
    const double nis = y.dot(S_ldlt.solve(y));
    state_.nis_trn = nis;

    if (nis > 28.0) {
        return;
    }

    const Eigen::Matrix<double, 15, 2> K = P_ * H.transpose() * S_ldlt.solve(Eigen::Matrix2d::Identity());
    const Vec15 dx = K * y;

    const Mat15 I_KH = Mat15::Identity() - K * H;
    P_ = I_KH * P_ * I_KH.transpose() + K * R * K.transpose();
    P_ = 0.5 * (P_ + P_.transpose());

    inject_error_and_reset(dx);
    last_trn_time_s_ = state_.time_s;
    state_.time_since_trn_s = 0.0;
    state_.trn_locked = true;
}

void NavigationESKF::update_air_data(const icd::AirDataMeasurement& air, double dt) {
    if (air.valid) {
        const bool was_valid = state_.air_data_valid;
        last_air_data_time_s_ = state_.time_s;
        state_.air_data_valid = true;
        // Smooth LPF on dynamic pressure & Mach (prevents Pitot noise chatter on grid-fin gains)
        const double lpf_q = was_valid ? clamp(dt / (0.12 + dt), 0.0, 1.0) : 1.0;
        state_.q_air_est_pa += lpf_q * (air.q_pa - state_.q_air_est_pa);
        state_.mach_air_est += lpf_q * (air.mach - state_.mach_air_est);
        // Online 3D wind observer: v_wind = v_ground_est - v_air_meas (LPF tau = 0.9 s)
        const Vec3 wind_meas = state_.vel_l - air.v_air_l;
        const double lpf_w = clamp(dt / (0.90 + dt), 0.0, 1.0);
        state_.wind_est_l += lpf_w * (wind_meas - state_.wind_est_l);
        const double w_norm = state_.wind_est_l.norm();
        if (w_norm > 65.0) state_.wind_est_l *= (65.0 / w_norm);

        // Track multi-layer vertical wind shear rate [m/s/km] across altitude descent
        const double cur_alt = std::max(0.0, state_.pos_l.z());
        if (prev_air_alt_m_ < 0.0) {
            prev_air_alt_m_ = cur_alt;
            prev_air_wind_mag_ = w_norm;
        } else if (std::abs(prev_air_alt_m_ - cur_alt) >= 120.0) {
            const double d_alt_km = (cur_alt - prev_air_alt_m_) * 1e-3;
            const double shear_meas = clamp((w_norm - prev_air_wind_mag_) / d_alt_km, 0.0, 22.0);
            state_.wind_shear_est_per_km += 0.25 * (shear_meas - state_.wind_shear_est_per_km);
            prev_air_alt_m_ = cur_alt;
            prev_air_wind_mag_ = w_norm;
        }
    } else if ((state_.time_s - last_air_data_time_s_) > 0.15) {
        // Only mark air-data invalid after genuine >150 ms dropout/plume blackout (NOT between 50 Hz ticks!)
        state_.air_data_valid = false;
        state_.wind_est_l *= std::exp(-dt / 12.0);
    }
}

void NavigationESKF::inject_error_and_reset(const Vec15& dx) {
    state_.pos_l += dx.segment<3>(0);
    state_.vel_l += dx.segment<3>(3);
    const Vec3 dtheta = dx.segment<3>(6);
    state_.quat_lb = canonicalize_quat(state_.quat_lb * exp_so3_quat(dtheta));
    state_.ba_b += dx.segment<3>(9);
    state_.bg_b += dx.segment<3>(12);

    // ESKF reset Jacobian G on attitude error block (Joan Sola eq. 285)
    Mat15 G = Mat15::Identity();
    G.block<3, 3>(6, 6) = Mat3::Identity() - 0.5 * skew(dtheta);
    P_ = G * P_ * G.transpose();
    P_ = 0.5 * (P_ + P_.transpose());

    update_std_telemetry();
}

void NavigationESKF::update_std_telemetry() {
    for (int i = 0; i < 3; ++i) {
        state_.pos_std_l(i)   = std::sqrt(std::max(0.0, P_(i, i)));
        state_.vel_std_l(i)   = std::sqrt(std::max(0.0, P_(3 + i, 3 + i)));
        state_.att_std_rad(i) = std::sqrt(std::max(0.0, P_(6 + i, 6 + i)));
    }
}

double NavigationESKF::compute_pos_nees(const Vec3& true_pos_l) const {
    const Vec3 err = true_pos_l - state_.pos_l;
    const Mat3 P_pos = P_.block<3, 3>(0, 0);
    return err.dot(P_pos.ldlt().solve(err));
}

double NavigationESKF::compute_vel_nees(const Vec3& true_vel_l) const {
    const Vec3 err = true_vel_l - state_.vel_l;
    const Mat3 P_vel = P_.block<3, 3>(3, 3);
    return err.dot(P_vel.ldlt().solve(err));
}

double NavigationESKF::compute_att_nees(const Quat& true_quat_lb) const {
    const Vec3 err = log_so3_quat(state_.quat_lb.conjugate() * true_quat_lb);
    const Mat3 P_att = P_.block<3, 3>(6, 6);
    return err.dot(P_att.ldlt().solve(err));
}

} // namespace rocket::fsw
