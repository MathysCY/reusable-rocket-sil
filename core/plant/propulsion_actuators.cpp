#include "propulsion_actuators.hpp"
#include <cmath>

namespace rocket::plant {

PropulsionActuators::PropulsionActuators(const icd::VehicleParams& params) : params_(params) {}

void PropulsionActuators::reset() {
    state_ = ActuatorState{};
    thrust_scale_ = 1.0;
}

void PropulsionActuators::set_tvc_bias(double bias_y_rad, double bias_z_rad) {
    params_.tvc_bias_y_rad = bias_y_rad;
    params_.tvc_bias_z_rad = bias_z_rad;
}

void PropulsionActuators::set_thrust_scale(double scale) {
    thrust_scale_ = clamp(scale, 0.5, 1.15);
}

void PropulsionActuators::step(double dt, const icd::ActuatorCommand& cmd, double propellant_kg) {
    if (dt <= 0.0) return;

    // 1. Main Engine Throttle (1st-order lag, hard cutoff when ignition off or fuel depleted)
    double target_throttle = 0.0;
    if (cmd.engine_ignition && propellant_kg > 1e-3) {
        target_throttle = clamp(cmd.throttle, params_.min_throttle, 1.0);
    }
    const double tau_e = (target_throttle > 0.0) ? params_.engine_tau_s : 0.04; // faster shutdown tail-off
    const double alpha_e = 1.0 - std::exp(-dt / std::max(tau_e, 1e-4));
    state_.throttle += alpha_e * (target_throttle - state_.throttle);
    if (!cmd.engine_ignition && state_.throttle < 1e-3) {
        state_.throttle = 0.0;
    }

    // 2. 2-Axis TVC Gimbal (2nd-order servo with rate & position saturation)
    auto step_axis = [&](double target_rad, double& angle, double& rate) {
        const double clamped_target = clamp(target_rad, -params_.tvc_max_angle_rad, params_.tvc_max_angle_rad);
        const double wn = params_.tvc_omega_n_rad_s;
        const double zeta = params_.tvc_zeta;
        const double accel = wn * wn * (clamped_target - angle) - 2.0 * zeta * wn * rate;
        rate = clamp(rate + accel * dt, -params_.tvc_max_rate_rad_s, params_.tvc_max_rate_rad_s);
        angle += rate * dt;
        if (angle > params_.tvc_max_angle_rad) {
            angle = params_.tvc_max_angle_rad;
            if (rate > 0.0) rate = 0.0;
        } else if (angle < -params_.tvc_max_angle_rad) {
            angle = -params_.tvc_max_angle_rad;
            if (rate < 0.0) rate = 0.0;
        }
    };
    step_axis(cmd.gimbal_y_rad, state_.gimbal_y_rad, state_.gimbal_y_rate);
    step_axis(cmd.gimbal_z_rad, state_.gimbal_z_rad, state_.gimbal_z_rate);

    // 3. Cold-Gas RCS Thrusters (Roll always + Pitch/Yaw during coast)
    const double target_rcs = clamp(cmd.rcs_roll_cmd, -1.0, 1.0) * params_.rcs_max_torque_nm;
    const Vec2 target_coast_xy(
        clamp(cmd.rcs_yaw_cmd, -1.0, 1.0) * params_.rcs_coast_pitch_torque_nm,
        clamp(cmd.rcs_pitch_cmd, -1.0, 1.0) * params_.rcs_coast_pitch_torque_nm
    );
    const double alpha_r = 1.0 - std::exp(-dt / std::max(params_.rcs_tau_s, 1e-4));
    state_.rcs_torque_nm += alpha_r * (target_rcs - state_.rcs_torque_nm);
    state_.rcs_coast_xy_nm += alpha_r * (target_coast_xy - state_.rcs_coast_xy_nm);

    // 4. Landing Legs Deployment (latched 2.5 s pneumatic deployment)
    if (cmd.deploy_legs) {
        state_.legs_latched = true;
    }
    if (state_.legs_latched && state_.leg_deploy_progress < 1.0) {
        state_.leg_deploy_progress = std::min(1.0, state_.leg_deploy_progress + dt / 2.5);
    }
}

PropulsionOutput PropulsionActuators::evaluate(double mass_kg, const AtmoState& atmo) const {
    PropulsionOutput out;
    out.rcs_torque_nm = state_.rcs_torque_nm;
    out.eff_gimbal_y_rad = state_.gimbal_y_rad + params_.tvc_bias_y_rad;
    out.eff_gimbal_z_rad = state_.gimbal_z_rad + params_.tvc_bias_z_rad;

    const double prop_kg = params_.propellant_mass(mass_kg);
    if (state_.throttle > 1e-4 && prop_kg > 1e-3) {
        const double thrust_vac = state_.throttle * params_.max_thrust_vac_n * thrust_scale_;
        // Ambient back-pressure loss (scaled smoothly with throttle so low throttle remains viable)
        const double p_loss = atmo.pressure_pa * params_.nozzle_exit_area_m2 * std::min(1.0, state_.throttle / std::max(params_.min_throttle, 0.1));
        out.thrust_mag_n = std::max(0.0, thrust_vac - p_loss);
        out.mass_dot_kg_s = -thrust_vac / (params_.isp_vac_s * kGravity0);
    }

    const double dy = out.eff_gimbal_y_rad;
    const double dz = out.eff_gimbal_z_rad;
    const double cy = std::cos(dy);
    const double sy = std::sin(dy);
    const double cz = std::cos(dz);
    const double sz = std::sin(dz);

    // Thrust force in Body Frame B (+Zb along rocket axis)
    out.force_b = out.thrust_mag_n * Vec3(sy * cz, -sz, cy * cz);

    // TVC Torque about instantaneous CG: r_nozzle_b = (0, 0, -z_cg)
    const double l_tvc = params_.tvc_lever_arm_m(mass_kg);
    const Vec3 r_nozzle_b(0.0, 0.0, -l_tvc);
    out.torque_b = r_nozzle_b.cross(out.force_b);
    out.torque_b.x() += state_.rcs_coast_xy_nm.x();
    out.torque_b.y() += state_.rcs_coast_xy_nm.y();
    out.torque_b.z() += state_.rcs_torque_nm;

    return out;
}

} // namespace rocket::plant
