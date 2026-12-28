#include "control_lqr.hpp"
#include <cmath>

namespace rocket::fsw {

namespace {
int count_engines(uint16_t mask) {
    int c = 0;
    while (mask) {
        c += (mask & 1u);
        mask >>= 1;
    }
    return std::max(1, c);
}
} // namespace

double ControlLQR::BiquadState::step(double x, double f0_hz, double q_factor, double fs_hz) {
    if (!primed) {
        x1 = x2 = y1 = y2 = x;
        primed = true;
        return x;
    }
    const double w0 = 2.0 * kPi * clamp(f0_hz, 0.5, 0.42 * fs_hz) / std::max(fs_hz, 10.0);
    const double cos_w0 = std::cos(w0);
    const double alpha = std::sin(w0) / (2.0 * std::max(q_factor, 0.5));
    const double inv_a0 = 1.0 / (1.0 + alpha);
    const double b0 = 1.0 * inv_a0;
    const double b1 = (-2.0 * cos_w0) * inv_a0;
    const double b2 = 1.0 * inv_a0;
    const double a1 = (-2.0 * cos_w0) * inv_a0;
    const double a2 = (1.0 - alpha) * inv_a0;
    const double y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    return y;
}

ControlLQR::ControlLQR(const icd::VehicleParams& vp)
    : vp_(vp), notch_enabled_(vp.enable_notch_filter) {}

void ControlLQR::reset() {
    att_integral_xy_.setZero();
    notch_x_.reset();
    notch_y_.reset();
}

ControlOutput ControlLQR::compute(double dt,
                                  uint64_t tick_id,
                                  const NavState& nav,
                                  const Vec3& accel_cmd_l,
                                  double max_tilt_rad,
                                  bool engine_ignition,
                                  uint16_t engine_cmd_mask,
                                  bool deploy_legs,
                                  bool fold_grid_fins,
                                  icd::FlightMode mode,
                                  double target_yaw_rad,
                                  uint8_t detected_fin_jam_mask,
                                  const std::array<double, 4>& fin_pos_meas_rad,
                                  double hyd_pressure_meas_bar) {
    ControlOutput out;
    out.cmd.tick_id = tick_id;
    out.cmd.command_time_s = nav.time_s;
    out.cmd.engine_ignition = engine_ignition;
    out.cmd.engine_cmd_mask = engine_ignition ? (engine_cmd_mask == 0u ? 0x001u : engine_cmd_mask) : 0u;
    out.cmd.deploy_legs = deploy_legs;
    out.cmd.fold_grid_fins = fold_grid_fins;
    out.ftcs_active = (detected_fin_jam_mask != 0u) || (hyd_pressure_meas_bar < 145.0);

    // CRITICAL SIL INTEGRITY: Completely safe/deactivate TVC, Grid Fins, and ALL RCS
    // after touchdown (TOUCHDOWN_SHUTDOWN / LANDED) and in ABORT / PREFLIGHT!
    if (mode == icd::FlightMode::TOUCHDOWN_SHUTDOWN ||
        mode == icd::FlightMode::LANDED ||
        mode == icd::FlightMode::ABORT ||
        mode == icd::FlightMode::PREFLIGHT) {
        out.cmd.engine_ignition = false;
        out.cmd.engine_cmd_mask = 0u;
        out.cmd.throttle = 0.0;
        out.cmd.gimbal_y_rad = 0.0;
        out.cmd.gimbal_z_rad = 0.0;
        out.cmd.rcs_roll_cmd = 0.0;
        out.cmd.rcs_pitch_cmd = 0.0;
        out.cmd.rcs_yaw_cmd = 0.0;
        out.cmd.grid_fin_cmd_rad = {0.0, 0.0, 0.0, 0.0};
        out.quat_cmd_lb = Quat::Identity();
        out.thrust_cmd_l = Vec3::Zero();
        out.att_err_deg = tilt_angle_rad(nav.quat_lb) * kRad2Deg;
        att_integral_xy_.setZero();
        return out;
    }

    const Mat3 R_est = nav.quat_lb.toRotationMatrix();
    const Vec3 zb_est_l = R_est.col(2);
    const int n_eng = engine_ignition ? count_engines(out.cmd.engine_cmd_mask) : 1;

    // 1. Desired Thrust / Attitude Vector & Tilt-Clamped Reference
    Vec3 thrust_l = accel_cmd_l * nav.mass_kg;
    if (thrust_l.norm() < 100.0) {
        thrust_l = Vec3(0.0, 0.0, nav.mass_kg * kGravity0);
    }

    Vec3 zb_cmd = thrust_l.normalized();
    const double tilt = std::acos(clamp(zb_cmd.z(), -1.0, 1.0));
    if (tilt > max_tilt_rad && tilt > 1e-6) {
        const Vec2 xy(zb_cmd.x(), zb_cmd.y());
        const double xy_n = xy.norm();
        if (xy_n > 1e-6) {
            zb_cmd = Vec3((xy.x() / xy_n) * std::sin(max_tilt_rad),
                          (xy.y() / xy_n) * std::sin(max_tilt_rad),
                          std::cos(max_tilt_rad));
        } else {
            zb_cmd = Vec3::UnitZ();
        }
    }

    const Quat q_yaw(Eigen::AngleAxisd(target_yaw_rad, Vec3::UnitZ()));
    const Quat q_tilt = Quat::FromTwoVectors(Vec3::UnitZ(), zb_cmd);
    const Quat q_cmd = canonicalize_quat(q_tilt * q_yaw);

    out.quat_cmd_lb = q_cmd;
    out.thrust_cmd_l = thrust_l;

    // 2. Throttle Calculation (7-layer US-1976 ambient backpressure + online adaptive thrust efficiency eta_T!)
    const double h_est = std::max(0.0, nav.pos_l.z());
    double rho_isa = 1.225, p_atm_est = 101325.0, a_isa = 340.3;
    icd::isa_atmosphere_simple(h_est, rho_isa, p_atm_est, a_isa);
    const double eta_t = clamp(nav.thrust_eff_est, 0.65, 1.10);
    if (engine_ignition) {
        const double align_cos = clamp(zb_est_l.dot(zb_cmd), 0.72, 1.0);
        const double t_desired = thrust_l.norm() / align_cos;
        const double t_vac_needed = t_desired + static_cast<double>(n_eng) * p_atm_est * vp_.nozzle_exit_area_m2;
        const double th_raw = t_vac_needed / (static_cast<double>(n_eng) * eta_t * vp_.max_thrust_vac_n);
        out.throttle_saturated = (th_raw < vp_.min_throttle + 1e-3 || th_raw > 0.999);
        out.cmd.throttle = clamp(th_raw, vp_.min_throttle, 1.0);
    } else {
        out.cmd.throttle = 0.0;
    }

    // 3. Body-Frame Quaternion Attitude Error
    const Quat q_err = canonicalize_quat(nav.quat_lb.conjugate() * q_cmd);
    const Vec3 e_theta = log_so3_quat(q_err);
    out.att_err_deg = e_theta.norm() * kRad2Deg;

    // 4. Authority-Scaled Gain-Scheduled LQR Pitch/Yaw Controller (Hydraulic & Adaptive CG Aware!)
    const Mat3 J = vp_.inertia_body(nav.mass_kg, nav.leg_deploy_progress);
    const double J_perp = J(0, 0);
    const double J_roll = J(2, 2);

    const double hyd_ratio = clamp(hyd_pressure_meas_bar / std::max(vp_.nominal_hyd_pressure_bar, 50.0), 0.14, 1.0);
    const double l_tvc = std::max(0.5, vp_.tvc_lever_arm_m(nav.mass_kg, nav.leg_deploy_progress)
                                     + clamp(nav.cg_offset_est_m, -1.2, 1.2));
    // Outer engines contribute ~40% of center TVC gimbal authority
    const double eff_tvc_mult = (n_eng >= 3) ? 1.8 : 1.0;
    const double t_eff_1 = engine_ignition
        ? std::max(0.15 * vp_.max_thrust_vac_n,
                   out.cmd.throttle * eta_t * vp_.max_thrust_vac_n - p_atm_est * vp_.nozzle_exit_area_m2)
        : (0.5 * vp_.max_thrust_vac_n);
    const double t_eff_tvc = eff_tvc_mult * t_eff_1;

    const double tau_max_tvc = l_tvc * t_eff_tvc * std::sin(vp_.tvc_max_angle_rad);
    const double alpha_max = std::max(0.12, tau_max_tvc / std::max(J_perp, 100.0));

    // Scale TVC closed-loop bandwidth by sqrt(hyd_ratio) when hydraulic pressure degrades (FTCS anti-oscillation)
    const double rate_bw_cap = 0.40 * (vp_.tvc_max_rate_rad_s * std::sqrt(hyd_ratio) / std::max(vp_.tvc_max_angle_rad, 0.05));
    const double wc = clamp(std::min(std::sqrt(alpha_max / 0.035), rate_bw_cap), 1.1, 3.6);
    const double zeta = 0.90;
    const double kd = 2.0 * zeta * wc;
    const double kp_lin = wc * wc;
    const double ki = 0.16 * alpha_max;
    const double max_int_accel = 0.10 * alpha_max;

    auto rate_target = [&](double err) -> double {
        const double abs_e = std::abs(err);
        const double w_lin = (kp_lin / kd) * abs_e;
        // Conservative braking margin (0.44 * alpha_max) accounts for TVC gimbal slew reversal time (~0.4 s)
        // preventing bang-bang pitch overshoot when heavy propellant loads lower angular authority
        const double w_brake = std::sqrt(2.0 * 0.44 * alpha_max * abs_e);
        const double w_mag = std::min({w_lin, w_brake, 0.50});
        return (err >= 0.0 ? 1.0 : -1.0) * w_mag;
    };

    // Mass-scheduled 2nd-order Biquad Notch Filter on gyro pitch/yaw rates to reject 1st bending mode
    Vec2 omega_fb_xy(nav.omega_b.x(), nav.omega_b.y());
    const bool apply_notch = notch_enabled_ && vp_.enable_flex_mode && (dt > 1e-4);
    out.notch_filter_active = apply_notch;
    if (apply_notch) {
        const double cap = std::max({vp_.propellant_capacity_kg, vp_.initial_propellant_kg, 1e-3});
        const double prop_frac = clamp(vp_.propellant_mass(nav.mass_kg) / cap, 0.0, 1.0);
        const double f_notch_hz = vp_.flex_freq_dry_hz + prop_frac * (vp_.flex_freq_full_hz - vp_.flex_freq_dry_hz);
        const double fs_hz = 1.0 / dt;
        // Narrow aerospace structural notch (Q = 6.5): deep attenuation at f_flex with <5 deg lag at crossover
        omega_fb_xy.x() = notch_x_.step(omega_fb_xy.x(), f_notch_hz, 6.5, fs_hz);
        omega_fb_xy.y() = notch_y_.step(omega_fb_xy.y(), f_notch_hz, 6.5, fs_hz);
    }

    const Vec2 omega_cmd_xy(rate_target(e_theta.x()), rate_target(e_theta.y()));
    const Vec2 omega_err_xy = omega_cmd_xy - omega_fb_xy;
    const Vec2 alpha_int_xy(clamp(att_integral_xy_.x(), -max_int_accel, max_int_accel),
                            clamp(att_integral_xy_.y(), -max_int_accel, max_int_accel));
    const Vec2 alpha_cmd_xy = kd * omega_err_xy + alpha_int_xy;
    const Vec2 tau_cmd_xy = J_perp * alpha_cmd_xy;

    // Desired roll torque
    const double alpha_roll = 4.5 * e_theta.z() - 3.6 * nav.omega_b.z();
    const double tau_roll_des = J_roll * alpha_roll;

    // Estimate local dynamic pressure & Mach-scaled grid-fin effectiveness (matching plant aero!)
    const double v_mag = (nav.vel_l - nav.wind_est_l).norm();
    const double q_est = nav.air_data_valid ? nav.q_air_est_pa : (0.5 * rho_isa * v_mag * v_mag);
    const double mach_est = nav.air_data_valid ? nav.mach_air_est : (v_mag / std::max(a_isa, 1.0));
    const double transonic_choke = 1.0 - 0.18 * std::exp(-std::pow((mach_est - 1.04) / 0.16, 2));
    const double supersonic_scale = (mach_est > 1.35)
        ? std::max(0.55, 1.0 / std::sqrt(1.0 + 0.45 * (mach_est * mach_est - 1.35 * 1.35)))
        : 1.0;
    const Vec3 v_b_est = R_est.transpose() * nav.vel_l;
    const bool tail_first_aero = vp_.has_grid_fins && !fold_grid_fins && (v_b_est.z() < -12.0) && (q_est > 50.0);
    const double z_fin = std::max(1.0, vp_.grid_fin_z_m - vp_.cg_z_from_nozzle(nav.mass_kg, nav.leg_deploy_progress));
    const double fin_r = 0.5 * vp_.diameter_m + 0.85;
    const double k_fin = q_est * transonic_choke * supersonic_scale * vp_.grid_fin_area_m2 * vp_.grid_fin_cl_alpha;

    // 5. TVC / FTCS Reconfigurable WLS Grid Fins / Cold-Gas RCS Control Allocation
    const double d_max = vp_.grid_fin_max_deflect_rad;
    const double s_max = std::sin(d_max);
    // Normalized 3x4 Grid Fin effectiveness matrix B_norm (rows: yaw/z_fin, pitch/z_fin, roll/fin_r)
    const std::array<Vec3, 4> B_norm = {
        Vec3(-1.0,  0.0,  1.0), // Fin 0 (+X)
        Vec3(-1.0,  0.0, -1.0), // Fin 1 (-X)
        Vec3( 0.0,  1.0, -1.0), // Fin 2 (+Y)
        Vec3( 0.0,  1.0,  1.0)  // Fin 3 (-Y)
    };
    const std::array<Vec3, 4> B_phys = {
        Vec3(-z_fin * k_fin, 0.0,  fin_r * k_fin),
        Vec3(-z_fin * k_fin, 0.0, -fin_r * k_fin),
        Vec3( 0.0,  z_fin * k_fin, -fin_r * k_fin),
        Vec3( 0.0,  z_fin * k_fin,  fin_r * k_fin)
    };
    // Account for hydraulic blowback attenuation when pressure < 95 bar at high q
    const double blowback_est = (hyd_pressure_meas_bar < 95.0 && q_est > 4000.0)
        ? clamp(1.0 - ((95.0 - hyd_pressure_meas_bar) / 85.0) * clamp(q_est / 35000.0, 0.0, 1.0) * 0.65, 0.25, 1.0)
        : 1.0;

    // Reusable 3-axis Weighted Least-Squares (WLS) Grid Fin allocator supporting any jammed fin mask!
    auto allocate_grid_fins_wls = [&](const Vec3& tau_des_b, double max_u_frac) -> Vec3 {
        Vec3 tau_jam_b = Vec3::Zero();
        for (int i = 0; i < 4; ++i) {
            if ((detected_fin_jam_mask & static_cast<uint8_t>(1u << i)) != 0u) {
                tau_jam_b += B_phys[i] * std::sin(fin_pos_meas_rad[i]);
                out.cmd.grid_fin_cmd_rad[i] = clamp(fin_pos_meas_rad[i], -d_max, d_max);
            }
        }
        const Vec3 tau_need = tau_des_b - tau_jam_b;
        const Vec3 y_norm(
            tau_need.x() / std::max(z_fin * k_fin, 1.0),
            tau_need.y() / std::max(z_fin * k_fin, 1.0),
            tau_need.z() / std::max(fin_r * k_fin, 1.0)
        );

        Mat3 BBt = Mat3::Identity() * 1e-4;
        for (int i = 0; i < 4; ++i) {
            if ((detected_fin_jam_mask & static_cast<uint8_t>(1u << i)) == 0u) {
                BBt += B_norm[i] * B_norm[i].transpose();
            }
        }
        const Vec3 lam = BBt.ldlt().solve(y_norm);
        const double u_lim = clamp(max_u_frac, 0.1, 1.0) * s_max;

        Vec3 tau_delivered = tau_jam_b;
        for (int i = 0; i < 4; ++i) {
            if ((detected_fin_jam_mask & static_cast<uint8_t>(1u << i)) == 0u) {
                const double u_raw = B_norm[i].dot(lam) / std::max(blowback_est, 0.35);
                const double u_clamped = clamp(u_raw, -u_lim, u_lim);
                out.cmd.grid_fin_cmd_rad[i] = std::asin(u_clamped);
                tau_delivered += B_phys[i] * (u_clamped * blowback_est);
            }
        }
        return tau_delivered;
    };

    double tau_roll_rem = tau_roll_des;

    if (engine_ignition) {
        Vec2 tau_tvc_req_xy = tau_cmd_xy;

        // During powered descent:
        //  - Nominal: Grid Fins provide free aerodynamic roll stabilization (saving N2 RCS).
        //  - FTCS (Grid Fin Jam detected!): WLS 3-fin reconfiguration actively cancels BOTH parasitic
        //    yaw/pitch AND parasitic roll of the jammed fin, feeding any uncancelled XY torque into TVC!
        if (tail_first_aero && k_fin > 400.0) {
            if (detected_fin_jam_mask != 0u) {
                const Vec3 tau_gf_des(0.0, 0.0, tau_roll_des);
                const Vec3 tau_gf_del = allocate_grid_fins_wls(tau_gf_des, 0.96);
                // Any residual parasitic pitch/yaw torque that healthy fins couldn't cancel is cancelled by TVC!
                tau_tvc_req_xy.x() -= tau_gf_del.x();
                tau_tvc_req_xy.y() -= tau_gf_del.y();
                tau_roll_rem = tau_roll_des - tau_gf_del.z();
            } else {
                const double d_roll = clamp(tau_roll_des / (4.0 * fin_r * k_fin), -0.45 * d_max, 0.45 * d_max);
                out.cmd.grid_fin_cmd_rad[0] = clamp( d_roll, -d_max, d_max);
                out.cmd.grid_fin_cmd_rad[1] = clamp(-d_roll, -d_max, d_max);
                out.cmd.grid_fin_cmd_rad[2] = clamp(-d_roll, -d_max, d_max);
                out.cmd.grid_fin_cmd_rad[3] = clamp( d_roll, -d_max, d_max);
                tau_roll_rem -= 4.0 * fin_r * k_fin * std::sin(d_roll) * blowback_est;
            }
        }

        const double denom = l_tvc * t_eff_tvc;
        const double sin_dz_raw = -tau_tvc_req_xy.x() / denom;
        const double max_sin = std::sin(vp_.tvc_max_angle_rad);
        const bool sat_z = std::abs(sin_dz_raw) > max_sin;
        const double sin_dz = clamp(sin_dz_raw, -max_sin, max_sin);
        const double dz = std::asin(sin_dz);

        const double cos_dz = std::max(0.5, std::cos(dz));
        const double sin_dy_raw = -tau_tvc_req_xy.y() / (denom * cos_dz);
        const bool sat_y = std::abs(sin_dy_raw) > max_sin;
        const double sin_dy = clamp(sin_dy_raw, -max_sin, max_sin);
        const double dy = std::asin(sin_dy);

        out.tvc_saturated = sat_y || sat_z;
        out.cmd.gimbal_y_rad = dy;
        out.cmd.gimbal_z_rad = dz;

        // FTCS Hydraulic Degradation Assist: if hydraulic pressure drops (< 145 bar) or TVC saturates,
        // supplement sluggish TVC pitch/yaw authority with fast cold-gas interstage N2 RCS!
        if (out.ftcs_active && (hyd_ratio < 0.72 || out.tvc_saturated)) {
            const double tau_tvc_del_x = -denom * sin_dz;
            const double tau_tvc_del_y = -denom * cos_dz * sin_dy;
            const double assist_gain = clamp((0.75 - hyd_ratio) / 0.50, 0.0, 0.70);
            const double rcs_tau_x = (tau_tvc_req_xy.x() - tau_tvc_del_x) + assist_gain * tau_tvc_req_xy.x() * 0.45;
            const double rcs_tau_y = (tau_tvc_req_xy.y() - tau_tvc_del_y) + assist_gain * tau_tvc_req_xy.y() * 0.45;
            const double max_rcs_xy = std::max(vp_.rcs_coast_pitch_torque_nm, 1.0);
            out.cmd.rcs_yaw_cmd   = clamp(rcs_tau_x / max_rcs_xy, -1.0, 1.0);
            out.cmd.rcs_pitch_cmd = clamp(rcs_tau_y / max_rcs_xy, -1.0, 1.0);
        } else {
            out.cmd.rcs_yaw_cmd = 0.0;
            out.cmd.rcs_pitch_cmd = 0.0;
        }

        if (!sat_z && std::abs(e_theta.x()) < 10.0 * kDeg2Rad) {
            att_integral_xy_.x() = clamp(att_integral_xy_.x() + ki * e_theta.x() * dt, -max_int_accel, max_int_accel);
        } else if (std::abs(e_theta.x()) > 16.0 * kDeg2Rad) {
            att_integral_xy_.x() *= (1.0 - 0.8 * dt);
        }
        if (!sat_y && std::abs(e_theta.y()) < 10.0 * kDeg2Rad) {
            att_integral_xy_.y() = clamp(att_integral_xy_.y() + ki * e_theta.y() * dt, -max_int_accel, max_int_accel);
        } else if (std::abs(e_theta.y()) > 16.0 * kDeg2Rad) {
            att_integral_xy_.y() *= (1.0 - 0.8 * dt);
        }
    } else {
        // COAST / EXOATMO / FLIP: Gain-scheduled Active Grid-Fin + Cold-Gas RCS Attitude Controller
        out.cmd.gimbal_y_rad = 0.0;
        out.cmd.gimbal_z_rad = 0.0;

        const bool is_space_flip = (mode == icd::FlightMode::STAGE_SEP ||
                                    mode == icd::FlightMode::FLIP_MANEUVER ||
                                    mode == icd::FlightMode::EXOATMO_COAST);
        const double tau_gf_avail = (tail_first_aero && k_fin > 200.0)
            ? (2.0 * z_fin * k_fin * s_max)
            : vp_.rcs_coast_pitch_torque_nm;
        const double alpha_coast_max = std::max(0.05, tau_gf_avail / std::max(J_perp, 500.0));
        const double wc_c = is_space_flip
            ? clamp(std::sqrt(alpha_coast_max / 0.16), 0.65, 1.8)
            : clamp(std::sqrt(alpha_coast_max / 0.14), 1.7, 3.2);
        const double kp_c = wc_c * wc_c;
        const double kd_c = 2.0 * 0.92 * wc_c;
        const double ki_c = 0.22 * wc_c * wc_c;
        const double max_coast_int = std::min(0.45 * alpha_coast_max, 0.35);

        if (tail_first_aero && k_fin > 300.0) {
            if (std::abs(e_theta.x()) < 12.0 * kDeg2Rad) {
                att_integral_xy_.x() = clamp(att_integral_xy_.x() + ki_c * e_theta.x() * dt, -max_coast_int, max_coast_int);
            } else {
                att_integral_xy_.x() *= (1.0 - 0.8 * dt);
            }
            if (std::abs(e_theta.y()) < 12.0 * kDeg2Rad) {
                att_integral_xy_.y() = clamp(att_integral_xy_.y() + ki_c * e_theta.y() * dt, -max_coast_int, max_coast_int);
            } else {
                att_integral_xy_.y() *= (1.0 - 0.8 * dt);
            }
        } else {
            att_integral_xy_ *= 0.95;
        }

        Vec2 alpha_coast = Vec2::Zero();
        if (is_space_flip) {
            // Smooth rate-limited exo-atmospheric flip profile (~22 deg/s max rate for 180 deg flip!)
            auto flip_rate_cmd = [&](double err) -> double {
                const double abs_e = std::abs(err);
                const double w_lin = (kp_c / kd_c) * abs_e;
                const double w_brake = std::sqrt(2.0 * 0.65 * alpha_coast_max * abs_e);
                const double w_mag = std::min({w_lin, w_brake, 0.38});
                return (err >= 0.0 ? 1.0 : -1.0) * w_mag;
            };
            const Vec2 w_cmd_flip(flip_rate_cmd(e_theta.x()), flip_rate_cmd(e_theta.y()));
            alpha_coast = kd_c * (w_cmd_flip - omega_fb_xy);
        } else {
            alpha_coast = kp_c * Vec2(e_theta.x(), e_theta.y())
                        - kd_c * omega_fb_xy
                        + Vec2(clamp(att_integral_xy_.x(), -max_coast_int, max_coast_int),
                               clamp(att_integral_xy_.y(), -max_coast_int, max_coast_int));
        }

        const Vec2 tau_coast = J_perp * alpha_coast;
        Vec2 tau_rem_xy = tau_coast;

        if (tail_first_aero && k_fin > 200.0) {
            if (detected_fin_jam_mask != 0u) {
                // Phase 3B FTCS WLS 3-Fin Reconfiguration (CRS-16 survival!):
                // Exact pseudo-inverse over healthy fins cancels jammed fin roll + yaw + maintains AoA!
                const Vec3 tau_des_3(tau_coast.x(), tau_coast.y(), tau_roll_des);
                const Vec3 tau_del_3 = allocate_grid_fins_wls(tau_des_3, 0.98);
                tau_rem_xy.x() = tau_coast.x() - tau_del_3.x();
                tau_rem_xy.y() = tau_coast.y() - tau_del_3.y();
                tau_roll_rem = tau_roll_des - tau_del_3.z();
            } else {
                // Nominal symmetric 4-fin allocation (preserves exact existing behavior!)
                const double d_x = clamp(-tau_coast.x() / (2.0 * z_fin * k_fin), -0.94 * d_max, 0.94 * d_max);
                const double d_y = clamp( tau_coast.y() / (2.0 * z_fin * k_fin), -0.94 * d_max, 0.94 * d_max);
                const double d_roll = clamp(tau_roll_des / (4.0 * fin_r * k_fin), -0.30 * d_max, 0.30 * d_max);

                out.cmd.grid_fin_cmd_rad[0] = clamp(d_x + d_roll, -d_max, d_max);
                out.cmd.grid_fin_cmd_rad[1] = clamp(d_x - d_roll, -d_max, d_max);
                out.cmd.grid_fin_cmd_rad[2] = clamp(d_y - d_roll, -d_max, d_max);
                out.cmd.grid_fin_cmd_rad[3] = clamp(d_y + d_roll, -d_max, d_max);

                const double tau_gf_x = -2.0 * z_fin * k_fin * std::sin(d_x) * blowback_est;
                const double tau_gf_y =  2.0 * z_fin * k_fin * std::sin(d_y) * blowback_est;
                const double tau_gf_z =  4.0 * fin_r * k_fin * std::sin(d_roll) * blowback_est;
                tau_rem_xy.x() -= tau_gf_x;
                tau_rem_xy.y() -= tau_gf_y;
                tau_roll_rem -= tau_gf_z;
            }
        }

        const double max_coast_tau = std::max(vp_.rcs_coast_pitch_torque_nm, 1.0);
        // Only engage cold-gas RCS if fins actually saturated, jammed, or dynamic pressure is too low
        out.cmd.rcs_yaw_cmd   = (std::abs(tau_rem_xy.x()) > 1200.0) ? clamp(tau_rem_xy.x() / max_coast_tau, -1.0, 1.0) : 0.0;
        out.cmd.rcs_pitch_cmd = (std::abs(tau_rem_xy.y()) > 1200.0) ? clamp(tau_rem_xy.y() / max_coast_tau, -1.0, 1.0) : 0.0;
    }

    // 6. Roll RCS Control Allocation (with deadband for propellant conservation)
    double rcs_cmd = clamp(tau_roll_rem / std::max(vp_.rcs_max_torque_nm, 1.0), -1.0, 1.0);
    if (std::abs(rcs_cmd) < 0.02 && std::abs(nav.omega_b.z()) < 0.005) {
        rcs_cmd = 0.0;
    }
    out.cmd.rcs_roll_cmd = rcs_cmd;

    return out;
}

} // namespace rocket::fsw
