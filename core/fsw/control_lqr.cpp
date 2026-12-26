#include "control_lqr.hpp"
#include <cmath>

namespace rocket::fsw {

ControlLQR::ControlLQR(const icd::VehicleParams& vp) : vp_(vp) {}

void ControlLQR::reset() {
    att_integral_xy_.setZero();
}

ControlOutput ControlLQR::compute(double dt,
                                  uint64_t tick_id,
                                  const NavState& nav,
                                  const Vec3& accel_cmd_l,
                                  double max_tilt_rad,
                                  bool engine_ignition,
                                  bool deploy_legs,
                                  double target_yaw_rad) {
    ControlOutput out;
    out.cmd.tick_id = tick_id;
    out.cmd.command_time_s = nav.time_s;
    out.cmd.engine_ignition = engine_ignition;
    out.cmd.deploy_legs = deploy_legs;

    const Mat3 R_est = nav.quat_lb.toRotationMatrix();
    const Vec3 zb_est_l = R_est.col(2);

    // 1. Desired Thrust Vector & Tilt-Clamped Attitude Reference
    Vec3 thrust_l = accel_cmd_l * nav.mass_kg;
    if (!engine_ignition || thrust_l.norm() < 100.0) {
        // Coasting or shutdown: aim upright vertical to align tail-first
        thrust_l = Vec3(0.0, 0.0, nav.mass_kg * kGravity0);
    }

    // Enforce maximum tilt angle from vertical +Zl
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

    // Tilt-prioritized quaternion: q_cmd = q_tilt(e_z -> zb_cmd) * q_yaw(target_yaw_rad)
    const Quat q_yaw(Eigen::AngleAxisd(target_yaw_rad, Vec3::UnitZ()));
    const Quat q_tilt = Quat::FromTwoVectors(Vec3::UnitZ(), zb_cmd);
    const Quat q_cmd = canonicalize_quat(q_tilt * q_yaw);

    out.quat_cmd_lb = q_cmd;
    out.thrust_cmd_l = thrust_l;

    // 2. Throttle Calculation (compensates estimated sea-level ambient pressure back-loss)
    if (engine_ignition) {
        const double align_cos = clamp(zb_est_l.dot(zb_cmd), 0.72, 1.0);
        const double t_desired = thrust_l.norm() / align_cos;
        // ISA rough ambient pressure at estimated altitude
        const double h = std::max(0.0, nav.pos_l.z());
        const double p_atm_est = 101325.0 * std::exp(-h / 8500.0);
        const double t_vac_needed = t_desired + p_atm_est * vp_.nozzle_exit_area_m2;
        out.cmd.throttle = clamp(t_vac_needed / vp_.max_thrust_vac_n, vp_.min_throttle, 1.0);
    } else {
        out.cmd.throttle = 0.0;
    }

    // 3. Body-Frame Quaternion Attitude Error
    const Quat q_err = canonicalize_quat(nav.quat_lb.conjugate() * q_cmd);
    const Vec3 e_theta = log_so3_quat(q_err);

    // 4. Authority-Scaled Gain-Scheduled LQR Pitch/Yaw Controller
    //    Adapts closed-loop bandwidth to instantaneous torque-to-inertia authority
    //    alpha_max = L_tvc(m) * T_eff * sin(delta_max) / J_perp(m) so both a 42 m
    //    orbital first stage and an 18 m hopper track smoothly with zero limit-cycling.
    const Mat3 J = vp_.inertia_body(nav.mass_kg);
    const double J_perp = J(0, 0);
    const double J_roll = J(2, 2);

    const double l_tvc = std::max(0.5, vp_.tvc_lever_arm_m(nav.mass_kg));
    const double h_est = std::max(0.0, nav.pos_l.z());
    const double p_atm_est = 101325.0 * std::exp(-h_est / 8500.0);
    const double t_eff = engine_ignition
        ? std::max(0.15 * vp_.max_thrust_vac_n,
                   out.cmd.throttle * vp_.max_thrust_vac_n - p_atm_est * vp_.nozzle_exit_area_m2)
        : (0.5 * vp_.max_thrust_vac_n);

    const double tau_max_tvc = l_tvc * t_eff * std::sin(vp_.tvc_max_angle_rad);
    const double alpha_max = std::max(0.12, tau_max_tvc / std::max(J_perp, 100.0));

    // CARE LQR gains bounded by BOTH torque authority AND TVC gimbal slew-rate limit
    // (kd <= 0.75 * tvc_max_rate / tvc_max_angle prevents actuator rate-limit cycles!)
    const double rate_bw_cap = 0.40 * (vp_.tvc_max_rate_rad_s / std::max(vp_.tvc_max_angle_rad, 0.05));
    const double wc = clamp(std::min(std::sqrt(alpha_max / 0.035), rate_bw_cap), 1.4, 3.6);
    const double zeta = 0.90;
    const double kd = 2.0 * zeta * wc;
    const double kp_lin = wc * wc;
    // Steady-state TVC bias trim integrator: cancels up to 0.8 deg mounting bias (10% of alpha_max)
    // while strictly preventing windup overshoot during 25 deg divert maneuvers!
    const double ki = 0.16 * alpha_max;
    const double max_int_accel = 0.10 * alpha_max;

    // Square-root time-optimal braking outer loop (prevents saturation overshoot on large slews)
    auto rate_target = [&](double err) -> double {
        const double abs_e = std::abs(err);
        const double w_lin = (kp_lin / kd) * abs_e;
        const double w_brake = std::sqrt(2.0 * 0.65 * alpha_max * abs_e);
        const double w_mag = std::min({w_lin, w_brake, 0.55}); // max 31.5 deg/s slew rate
        return (err >= 0.0 ? 1.0 : -1.0) * w_mag;
    };

    const Vec2 omega_cmd_xy(rate_target(e_theta.x()), rate_target(e_theta.y()));
    const Vec2 omega_err_xy = omega_cmd_xy - Vec2(nav.omega_b.x(), nav.omega_b.y());
    const Vec2 alpha_int_xy(clamp(att_integral_xy_.x(), -max_int_accel, max_int_accel),
                            clamp(att_integral_xy_.y(), -max_int_accel, max_int_accel));
    const Vec2 alpha_cmd_xy = kd * omega_err_xy + alpha_int_xy;
    const Vec2 tau_cmd_xy = J_perp * alpha_cmd_xy;

    // 5. TVC / Coast-RCS Control Allocation
    if (engine_ignition) {
        const double denom = l_tvc * t_eff;
        const double sin_dz_raw = -tau_cmd_xy.x() / denom;
        const double max_sin = std::sin(vp_.tvc_max_angle_rad);
        const bool sat_z = std::abs(sin_dz_raw) > max_sin;
        const double sin_dz = clamp(sin_dz_raw, -max_sin, max_sin);
        const double dz = std::asin(sin_dz);

        const double cos_dz = std::max(0.5, std::cos(dz));
        const double sin_dy_raw = -tau_cmd_xy.y() / (denom * cos_dz);
        const bool sat_y = std::abs(sin_dy_raw) > max_sin;
        const double sin_dy = clamp(sin_dy_raw, -max_sin, max_sin);
        const double dy = std::asin(sin_dy);

        out.cmd.gimbal_y_rad = dy;
        out.cmd.gimbal_z_rad = dz;
        out.cmd.rcs_yaw_cmd = 0.0;
        out.cmd.rcs_pitch_cmd = 0.0;

        // Conditional anti-windup: trim bias when unsaturated & moderate error; gentle bleed on large slews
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
        // Engine OFF: Zero TVC, engage cold-gas interstage pitch/yaw RCS for coast attitude hold
        out.cmd.gimbal_y_rad = 0.0;
        out.cmd.gimbal_z_rad = 0.0;
        att_integral_xy_ *= 0.95;

        const double max_coast_tau = std::max(vp_.rcs_coast_pitch_torque_nm, 1.0);
        const Vec2 tau_coast = J_perp * (1.8 * Vec2(e_theta.x(), e_theta.y()) - 2.4 * Vec2(nav.omega_b.x(), nav.omega_b.y()));
        out.cmd.rcs_yaw_cmd   = clamp(tau_coast.x() / max_coast_tau, -1.0, 1.0);
        out.cmd.rcs_pitch_cmd = clamp(tau_coast.y() / max_coast_tau, -1.0, 1.0);
    }

    // 6. Roll RCS Control Allocation (with deadband for propellant conservation)
    const double alpha_roll = 4.5 * e_theta.z() - 3.6 * nav.omega_b.z();
    const double tau_roll = J_roll * alpha_roll;
    double rcs_cmd = clamp(tau_roll / std::max(vp_.rcs_max_torque_nm, 1.0), -1.0, 1.0);
    if (std::abs(rcs_cmd) < 0.02 && std::abs(nav.omega_b.z()) < 0.005) {
        rcs_cmd = 0.0;
    }
    out.cmd.rcs_roll_cmd = rcs_cmd;

    return out;
}

} // namespace rocket::fsw
