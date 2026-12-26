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
    last_gnss_time_s_ = 0.0;
    est_throttle_ = 0.0;
    gnss_updates_count_ = 0;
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
                             const icd::ActuatorCommand& last_cmd) {
    if (dt <= 0.0 || !imu.valid) return;

    state_.time_s = imu.timestamp_s;
    state_.time_since_gnss_s = state_.time_s - last_gnss_time_s_;
    state_.gnss_healthy = (state_.time_since_gnss_s < 0.8);

    // 1. Propellant dead-reckoning mass estimate (with 1st-order engine lag tracking)
    const double target_th = (last_cmd.engine_ignition && state_.mass_kg > vp_.dry_mass_kg)
        ? clamp(last_cmd.throttle, vp_.min_throttle, 1.0)
        : 0.0;
    const double tau_e = (target_th > 0.0) ? vp_.engine_tau_s : 0.04;
    const double alpha_e = 1.0 - std::exp(-dt / std::max(tau_e, 1e-4));
    est_throttle_ += alpha_e * (target_th - est_throttle_);
    if (!last_cmd.engine_ignition && est_throttle_ < 1e-3) est_throttle_ = 0.0;

    if (est_throttle_ > 0.01 && state_.mass_kg > vp_.dry_mass_kg) {
        const double mdot = -(est_throttle_ * vp_.max_thrust_vac_n) / (vp_.isp_vac_s * kGravity0);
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
    const double z_cg = vp_.cg_z_from_nozzle(state_.mass_kg);
    const Vec3 r_imu_b(0.0, 0.0, vp_.imu_z_m - z_cg);
    const Vec3 lever_accel_b = alpha_est_b_.cross(r_imu_b)
                             + omega_b.cross(omega_b.cross(r_imu_b));
    const Vec3 f_cg_b = (imu.accel_specific_b - state_.ba_b) - lever_accel_b;

    // 4. Midpoint strapdown nominal state integration
    const Quat q_mid = canonicalize_quat(state_.quat_lb * exp_so3_quat(0.5 * omega_b * dt));
    const Mat3 R_lb = state_.quat_lb.toRotationMatrix();
    const Mat3 R_mid = q_mid.toRotationMatrix();

    const Vec3 g_l(0.0, 0.0, -gravity_at_alt(state_.pos_l.z()));
    const Vec3 f_cg_l = R_mid * f_cg_b;
    const Vec3 a_l = f_cg_l + g_l;

    // 4b. Online IMU-based disturbance acceleration observer (aero lift/drag + wind + thrust error)
    //     Includes commanded TVC gimbal angles so TVC lateral kicks do NOT feed back into guidance!
    Vec3 a_thrust_nom_l = Vec3::Zero();
    if (est_throttle_ > 0.01 && state_.mass_kg > vp_.dry_mass_kg) {
        const double p_atm = 101325.0 * std::exp(-std::max(0.0, state_.pos_l.z()) / 8500.0);
        const double p_loss = p_atm * vp_.nozzle_exit_area_m2 * std::min(1.0, est_throttle_ / std::max(vp_.min_throttle, 0.1));
        const double t_nom = std::max(0.0, est_throttle_ * vp_.max_thrust_vac_n - p_loss);
        const double dy = last_cmd.gimbal_y_rad;
        const double dz = last_cmd.gimbal_z_rad;
        const Vec3 f_tvc_b = t_nom * Vec3(std::sin(dy) * std::cos(dz), -std::sin(dz), std::cos(dy) * std::cos(dz));
        a_thrust_nom_l = R_mid * (f_tvc_b / std::max(state_.mass_kg, vp_.dry_mass_kg));
    }
    const Vec3 a_dist_raw = f_cg_l - a_thrust_nom_l;
    // Smooth 0.90 s time constant isolates true steady wind/aero from inner attitude dynamics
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

    // 6. Discrete process noise covariance Qd (includes lever-arm derivative uncertainty)
    const double lever_sigma = 0.08 * alpha_est_b_.norm() * std::abs(r_imu_b.z()) + 0.04;
    const double sigma_a = std::hypot(std::max(sc_.accel_noise_std, 0.01), lever_sigma);
    const double sigma_g = std::max(sc_.gyro_noise_std, 0.0004);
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

    // Latency compensation using strapdown delta from history ring buffer
    Vec3 z_pos = gnss.pos_l;
    Vec3 z_vel = gnss.vel_l;
    if (gnss.latency_s > 1e-4 && !history_.empty()) {
        const HistoryEntry* closest = &history_.front();
        double min_diff = std::abs(closest->time_s - gnss.timestamp_s);
        for (const auto& h : history_) {
            const double diff = std::abs(h.time_s - gnss.timestamp_s);
            if (diff < min_diff) {
                min_diff = diff;
                closest = &h;
            }
        }
        z_pos += (state_.pos_l - closest->pos_l);
        z_vel += (state_.vel_l - closest->vel_l);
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

    const Eigen::Matrix<double, 6, 6> S = H * P_ * H.transpose() + R;
    const Eigen::LDLT<Eigen::Matrix<double, 6, 6>> S_ldlt(S);
    const double nis = y.dot(S_ldlt.solve(y));
    state_.nis_gnss = nis;

    // Chi-squared gating (6 DoF, 99.99% ~ 28) after initial convergence
    if (gnss_updates_count_ > 10 && nis > 45.0) {
        return;
    }

    const Eigen::Matrix<double, 15, 6> K = P_ * H.transpose() * S_ldlt.solve(Eigen::Matrix<double, 6, 6>::Identity());
    const Vec15 dx = K * y;

    // Joseph-form covariance update for guaranteed PSD symmetry
    const Mat15 I_KH = Mat15::Identity() - K * H;
    P_ = I_KH * P_ * I_KH.transpose() + K * R * K.transpose();
    P_ = 0.5 * (P_ + P_.transpose());

    inject_error_and_reset(dx);
    last_gnss_time_s_ = state_.time_s;
    state_.time_since_gnss_s = 0.0;
    state_.gnss_healthy = true;
    gnss_updates_count_++;
}

void NavigationESKF::update_radar(const icd::RadarMeasurement& radar) {
    if (!radar.valid) return;

    const Mat3 R_lb = state_.quat_lb.toRotationMatrix();
    const double r22 = R_lb(2, 2);
    if (r22 < 0.45) return; // Excessive tilt for reliable slant range

    const double z_cg = vp_.cg_z_from_nozzle(state_.mass_kg);
    const double h_pred = (state_.pos_l.z() - r22 * z_cg) / r22; // = pz/r22 - z_cg
    const double y = radar.range_m - h_pred;

    Eigen::Matrix<double, 1, 15> H = Eigen::Matrix<double, 1, 15>::Zero();
    H(0, 2) = 1.0 / r22;
    // dh/ddtheta = (pz / r22^2) * (e3^T * R_lb * [e3]_x)
    const Eigen::RowVector3d d_r22_dtheta = -R_lb.row(2) * skew(Vec3::UnitZ());
    H.block<1, 3>(0, 6) = -(state_.pos_l.z() / (r22 * r22)) * d_r22_dtheta;

    const double sr = std::max(sc_.radar_noise_std, 0.03);
    const double R = sr * sr;
    const double S = (H * P_ * H.transpose())(0, 0) + R;
    const double nis = (y * y) / std::max(S, 1e-9);
    state_.nis_radar = nis;

    if (nis > 30.0) return;

    const Vec15 K = (P_ * H.transpose()) / S;
    const Vec15 dx = K * y;

    const Mat15 I_KH = Mat15::Identity() - K * H;
    P_ = I_KH * P_ * I_KH.transpose() + (K * R) * K.transpose();
    P_ = 0.5 * (P_ + P_.transpose());

    inject_error_and_reset(dx);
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

} // namespace rocket::fsw
