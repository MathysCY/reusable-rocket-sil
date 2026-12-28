#include "propulsion_actuators.hpp"
#include <cmath>

namespace rocket::plant {

PropulsionActuators::PropulsionActuators(const icd::VehicleParams& params) : params_(params) {}

void PropulsionActuators::reset(bool start_legs_deployed, bool start_fins_folded) {
    state_ = ActuatorState{};
    state_.tank_pressure_bar = params_.nominal_tank_pressure_bar;
    state_.hyd_pressure_bar = params_.nominal_hyd_pressure_bar;
    state_.leg_deploy_progress = start_legs_deployed ? 1.0 : 0.0;
    state_.legs_latched = start_legs_deployed;
    state_.grid_fin_deploy = (params_.has_grid_fins && !start_fins_folded) ? 1.0 : 0.0;
    thrust_scale_ = 1.0;
    engine_health_mask_ = 0x1FFu;
    hyd_leak_rate_bar_s_ = 0.0;
    tank_leak_rate_bar_s_ = 0.0;
    cav_phase_rad_ = 0.0;
}

void PropulsionActuators::set_tvc_bias(double bias_y_rad, double bias_z_rad) {
    params_.tvc_bias_y_rad = bias_y_rad;
    params_.tvc_bias_z_rad = bias_z_rad;
}

void PropulsionActuators::set_thrust_scale(double scale) {
    thrust_scale_ = clamp(scale, 0.35, 1.15);
}

void PropulsionActuators::fail_engine(int engine_index) {
    if (engine_index >= 0 && engine_index < 9) {
        engine_health_mask_ &= static_cast<uint16_t>(~(1u << engine_index));
    }
}

void PropulsionActuators::jam_grid_fin(int fin_index, double jam_angle_rad, bool use_current_angle) {
    if (fin_index < 0 || fin_index >= 4) return;
    const double clamped = clamp(use_current_angle ? state_.grid_fins_rad[fin_index] : jam_angle_rad,
                                 -params_.grid_fin_max_deflect_rad,
                                  params_.grid_fin_max_deflect_rad);
    state_.grid_fin_jam_mask |= static_cast<uint8_t>(1u << fin_index);
    state_.grid_fin_jam_rad[fin_index] = clamped;
    state_.grid_fins_rad[fin_index] = clamped;
}

void PropulsionActuators::inject_hydraulic_leak(double leak_rate_bar_s) {
    hyd_leak_rate_bar_s_ = std::max(0.0, leak_rate_bar_s);
}

void PropulsionActuators::inject_tank_pressure_leak(double leak_rate_bar_s) {
    tank_leak_rate_bar_s_ = std::max(0.0, leak_rate_bar_s);
}

void PropulsionActuators::step(double dt,
                               const icd::ActuatorCommand& cmd,
                               double propellant_kg,
                               double dynamic_pressure_pa,
                               double axial_g_load) {
    if (dt <= 0.0) return;

    const bool has_prop = propellant_kg > 1e-3;
    const uint16_t effective_mask = (cmd.engine_ignition && has_prop)
        ? static_cast<uint16_t>((cmd.engine_cmd_mask == 0 ? 0x001u : cmd.engine_cmd_mask) & engine_health_mask_)
        : 0u;

    // Detect rising ignition edge for green TEA-TEB igniter flash
    const bool any_lit_cmd = (effective_mask != 0u);
    if (any_lit_cmd && !state_.prev_ignition) {
        state_.tea_teb_timer_s = std::max(params_.tea_teb_duration_s, 0.05);
    }
    state_.prev_ignition = any_lit_cmd;
    if (state_.tea_teb_timer_s > 0.0) {
        state_.tea_teb_timer_s = std::max(0.0, state_.tea_teb_timer_s - dt);
        state_.tea_teb_flash = clamp(state_.tea_teb_timer_s / std::max(params_.tea_teb_duration_s, 0.05), 0.0, 1.0);
    } else {
        state_.tea_teb_flash = 0.0;
    }

    // 1. Center & Outer Merlin Nonlinear Turbopump Spool-Up + Helium Ullage Pressure & Cavitation
    auto step_engine = [&](bool lit, double cmd_th, double& cur_th, double& cur_rpm) {
        const double target = lit ? clamp(cmd_th, params_.min_throttle, 1.0) : 0.0;
        if (params_.enable_turbopump_pogo) {
            // Nonlinear turbopump RPM (Pc / thrust ~ rpm^1.85; rapid chilldown spin-up during TEA-TEB)
            // Small-signal d(th)/dt = (th_cmd - th)/tau_rpm while lit; tail-off to 0 has tau_th = tau_rpm / 1.85
            const double rpm_target = (target > 1e-4) ? std::pow(target, 1.0 / 1.85) : 0.0;
            const double tau_rpm = (target > 1e-4)
                ? (cur_rpm < 0.58 ? 0.060 : params_.engine_tau_s)
                : 0.074;
            const double alpha_rpm = 1.0 - std::exp(-dt / std::max(tau_rpm, 1e-4));
            cur_rpm += alpha_rpm * (rpm_target - cur_rpm);
            if (!lit && cur_rpm < 0.03) cur_rpm = 0.0;
            cur_th = (cur_rpm > 0.03) ? clamp(std::pow(cur_rpm, 1.85), 0.0, 1.04) : 0.0;
        } else {
            const double tau_e = (target > 0.0) ? params_.engine_tau_s : 0.04;
            const double alpha_e = 1.0 - std::exp(-dt / std::max(tau_e, 1e-4));
            cur_th += alpha_e * (target - cur_th);
            if (!lit && cur_th < 1e-3) cur_th = 0.0;
            cur_rpm = (cur_th > 1e-4) ? std::pow(cur_th, 1.0 / 1.85) : 0.0;
        }
    };

    step_engine((effective_mask & 0x001u) != 0u, cmd.throttle, state_.throttle, state_.turbopump_speed[0]);
    const bool multi_cap = (params_.num_engines >= 3);
    step_engine(multi_cap && ((effective_mask & (1u << 1)) != 0u), cmd.throttle, state_.outer_throttle[0], state_.turbopump_speed[1]);
    step_engine(multi_cap && ((effective_mask & (1u << 5)) != 0u), cmd.throttle, state_.outer_throttle[1], state_.turbopump_speed[2]);

    uint16_t actual_mask = 0u;
    int lit_count = 0;
    if (state_.throttle > 1e-3) { actual_mask |= 0x001u; lit_count++; }
    if (state_.outer_throttle[0] > 1e-3) { actual_mask |= (1u << 1); lit_count++; }
    if (state_.outer_throttle[1] > 1e-3) { actual_mask |= (1u << 5); lit_count++; }
    state_.active_engines_mask = actual_mask;

    // COPV Helium Ullage Tank Pressurization & Low-NPSH Turbopump Cavitation
    const double prop_cap = std::max({params_.propellant_capacity_kg, params_.initial_propellant_kg, 100.0});
    const double prop_frac = clamp(propellant_kg / prop_cap, 0.0, 1.0);
    if (params_.enable_turbopump_pogo) {
        const double demand_sag = (lit_count >= 3 ? 0.32 : (lit_count == 1 ? 0.12 : 0.0)) * state_.throttle;
        const double target_ptank = std::max(1.1, params_.nominal_tank_pressure_bar - demand_sag);
        if (tank_leak_rate_bar_s_ > 1e-5) {
            state_.tank_pressure_bar = std::max(0.95, state_.tank_pressure_bar - tank_leak_rate_bar_s_ * dt);
        } else {
            const double alpha_p = 1.0 - std::exp(-dt / 0.45);
            state_.tank_pressure_bar += alpha_p * (target_ptank - state_.tank_pressure_bar);
        }

        const bool low_npsh = (lit_count > 0) &&
            ((state_.tank_pressure_bar < 2.15) ||
             (prop_frac < 0.028 && state_.throttle > 0.65 && axial_g_load > 2.2));
        state_.cavitation_active = low_npsh;
        if (low_npsh) {
            cav_phase_rad_ += 2.0 * kPi * 23.0 * dt; // 23 Hz cavitation pressure flutter
            const double deficit = std::max(clamp((2.15 - state_.tank_pressure_bar) / 1.1, 0.0, 1.0),
                                            clamp((0.028 - prop_frac) / 0.028, 0.0, 1.0));
            state_.cavitation_scale = clamp(1.0 - deficit * (0.06 + 0.045 * std::sin(cav_phase_rad_)), 0.82, 1.0);
        } else {
            state_.cavitation_scale = 1.0;
        }
    } else {
        state_.tank_pressure_bar = params_.nominal_tank_pressure_bar;
        state_.cavitation_active = false;
        state_.cavitation_scale = 1.0;
    }

    const double max_th_now = std::max({state_.throttle, state_.outer_throttle[0], state_.outer_throttle[1]});
    state_.chamber_pressure_bar = max_th_now * params_.nominal_chamber_pressure_bar * thrust_scale_ * state_.cavitation_scale;

    // Shared Closed-Loop Hydraulic Pressure (210 bar nominal; degrades under leak or heavy slew)
    const double hyd_nom = std::max(params_.nominal_hyd_pressure_bar, 50.0);
    if (hyd_leak_rate_bar_s_ > 1e-5) {
        state_.hyd_pressure_bar = std::max(24.0, state_.hyd_pressure_bar - hyd_leak_rate_bar_s_ * dt);
    } else {
        // Subtle realistic transient sag under active fin/TVC motion, recovered by closed-loop pump
        const double load_sag = (std::abs(state_.gimbal_y_rate) + std::abs(state_.gimbal_z_rate)) * 8.0;
        const double target_hyd = clamp(hyd_nom - load_sag, 0.85 * hyd_nom, hyd_nom);
        state_.hyd_pressure_bar += (1.0 - std::exp(-dt / 0.25)) * (target_hyd - state_.hyd_pressure_bar);
    }
    const double hyd_ratio = clamp(state_.hyd_pressure_bar / hyd_nom, 0.12, 1.0);

    // 2. 2-Axis TVC Gimbal (2nd-order servo with hydraulic pressure-scaled rate limit)
    const double eff_tvc_rate = params_.tvc_max_rate_rad_s * std::sqrt(hyd_ratio);
    auto step_axis = [&](double target_rad, double& angle, double& rate) {
        const double clamped_target = clamp(target_rad, -params_.tvc_max_angle_rad, params_.tvc_max_angle_rad);
        const double wn = params_.tvc_omega_n_rad_s * std::sqrt(hyd_ratio);
        const double zeta = params_.tvc_zeta;
        const double accel = wn * wn * (clamped_target - angle) - 2.0 * zeta * wn * rate;
        rate = clamp(rate + accel * dt, -eff_tvc_rate, eff_tvc_rate);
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

    // 3. Cold-Gas RCS Thrusters (Roll always + Pitch/Yaw during coast) + N2 Consumption
    const double target_rcs = clamp(cmd.rcs_roll_cmd, -1.0, 1.0) * params_.rcs_max_torque_nm;
    const Vec2 target_coast_xy(
        clamp(cmd.rcs_yaw_cmd, -1.0, 1.0) * params_.rcs_coast_pitch_torque_nm,
        clamp(cmd.rcs_pitch_cmd, -1.0, 1.0) * params_.rcs_coast_pitch_torque_nm
    );
    const double alpha_r = 1.0 - std::exp(-dt / std::max(params_.rcs_tau_s, 1e-4));
    state_.rcs_torque_nm += alpha_r * (target_rcs - state_.rcs_torque_nm);
    state_.rcs_coast_xy_nm += alpha_r * (target_coast_xy - state_.rcs_coast_xy_nm);

    // Estimate N2 cold-gas propellant mass consumed (moment arm ~ height*0.48 for pitch/yaw, radius for roll)
    const double r_roll = std::max(0.5 * params_.diameter_m, 0.5);
    const double l_pitch = std::max(0.45 * params_.height_m, 2.0);
    const double f_rcs_total = std::abs(state_.rcs_torque_nm) / r_roll
                             + (std::abs(state_.rcs_coast_xy_nm.x()) + std::abs(state_.rcs_coast_xy_nm.y())) / l_pitch;
    const double rcs_mdot = f_rcs_total / (std::max(params_.rcs_isp_s, 30.0) * kGravity0);
    state_.rcs_prop_used_kg += rcs_mdot * dt;

    // 4. 4 Active Titanium Grid Fins (hydraulic rate-limited + blowback + CRS-16 mechanical jam!)
    if (params_.has_grid_fins) {
        const double target_dep = cmd.fold_grid_fins ? 0.0 : 1.0;
        const double dep_rate = (1.0 / 1.8) * hyd_ratio;
        if (state_.grid_fin_deploy < target_dep) {
            state_.grid_fin_deploy = std::min(target_dep, state_.grid_fin_deploy + dep_rate * dt);
        } else if (state_.grid_fin_deploy > target_dep) {
            state_.grid_fin_deploy = std::max(target_dep, state_.grid_fin_deploy - dep_rate * dt);
        }
        const double tau_gf = 0.05 / std::max(hyd_ratio, 0.15);
        const double alpha_gf = 1.0 - std::exp(-dt / tau_gf);
        const double max_fin_step = (160.0 * kDeg2Rad) * hyd_ratio * dt; // 160 deg/s nominal -> slows under hyd leak!
        // Under low hydraulic pressure (< 95 bar) at high dynamic pressure, hinge aero load causes blowback toward 0 deg
        const double blowback_factor = (state_.hyd_pressure_bar < 95.0 && dynamic_pressure_pa > 4000.0)
            ? clamp(1.0 - ((95.0 - state_.hyd_pressure_bar) / 85.0) * clamp(dynamic_pressure_pa / 35000.0, 0.0, 1.0) * 0.65, 0.25, 1.0)
            : 1.0;

        for (int i = 0; i < 4; ++i) {
            if ((state_.grid_fin_jam_mask & static_cast<uint8_t>(1u << i)) != 0u) {
                // Mechanically jammed Grid Fin (CRS-16): frozen at jam angle!
                state_.grid_fins_rad[i] = state_.grid_fin_jam_rad[i];
                continue;
            }
            const double target_fin = (state_.grid_fin_deploy > 0.5)
                ? clamp(cmd.grid_fin_cmd_rad[i], -params_.grid_fin_max_deflect_rad, params_.grid_fin_max_deflect_rad) * blowback_factor
                : 0.0;
            const double desired_delta = alpha_gf * (target_fin - state_.grid_fins_rad[i]);
            state_.grid_fins_rad[i] += clamp(desired_delta, -max_fin_step, max_fin_step);
        }
    } else {
        state_.grid_fin_deploy = 0.0;
        state_.grid_fins_rad = {0.0, 0.0, 0.0, 0.0};
    }

    // 5. Landing Legs Deployment (supports smooth retract in Hop ascent and 2.5 s deploy for landing)
    if (cmd.deploy_legs) {
        state_.legs_latched = true;
        if (state_.leg_deploy_progress < 1.0) {
            state_.leg_deploy_progress = std::min(1.0, state_.leg_deploy_progress + dt / 2.5);
        }
    } else {
        // Allow retraction ONLY if explicitly commanded off (e.g., Hop ascent after liftoff)
        state_.legs_latched = false;
        if (state_.leg_deploy_progress > 0.0) {
            state_.leg_deploy_progress = std::max(0.0, state_.leg_deploy_progress - dt / 2.5);
        }
    }
}

PropulsionOutput PropulsionActuators::evaluate(double mass_kg, const AtmoState& atmo, double pogo_thrust_scale) const {
    PropulsionOutput out;
    out.rcs_torque_nm = state_.rcs_torque_nm;
    out.rcs_coast_xy_nm = state_.rcs_coast_xy_nm;
    out.eff_gimbal_y_rad = state_.gimbal_y_rad + params_.tvc_bias_y_rad;
    out.eff_gimbal_z_rad = state_.gimbal_z_rad + params_.tvc_bias_z_rad;
    out.active_engines_mask = state_.active_engines_mask;
    out.chamber_pressure_bar = state_.chamber_pressure_bar * clamp(pogo_thrust_scale, 0.80, 1.20);
    out.turbopump_rpm_pct = 100.0 * std::max({state_.turbopump_speed[0], state_.turbopump_speed[1], state_.turbopump_speed[2]});

    const double prop_kg = params_.propellant_mass(mass_kg);
    const double l_tvc = params_.tvc_lever_arm_m(mass_kg, state_.leg_deploy_progress);

    const double dy = out.eff_gimbal_y_rad;
    const double dz = out.eff_gimbal_z_rad;
    const double cy = std::cos(dy);
    const double sy = std::sin(dy);
    const double cz = std::cos(dz);
    const double sz = std::sin(dz);
    const Vec3 tvc_dir_b(sy * cz, -sz, cy * cz);

    const double total_thrust_mult = thrust_scale_ * state_.cavitation_scale * clamp(pogo_thrust_scale, 0.80, 1.20);
    auto eval_engine_thrust = [&](double th, double& t_vac, double& p_loss) -> double {
        if (th <= 1e-4 || prop_kg <= 1e-3) {
            t_vac = 0.0;
            p_loss = 0.0;
            return 0.0;
        }
        t_vac = th * params_.max_thrust_vac_n * total_thrust_mult;
        p_loss = atmo.pressure_pa * params_.nozzle_exit_area_m2
               * std::min(1.0, th / std::max(params_.min_throttle, 0.1));
        return std::max(0.0, t_vac - p_loss);
    };

    // Center Engine (gimbaled at [0, 0, -l_tvc])
    double tv0 = 0.0, pl0 = 0.0;
    const double t0 = eval_engine_thrust(state_.throttle, tv0, pl0);
    if (t0 > 0.0) {
        const Vec3 f0 = t0 * tvc_dir_b;
        const Vec3 r0(0.0, 0.0, -l_tvc);
        out.force_b += f0;
        out.torque_b += r0.cross(f0);
        out.thrust_mag_n += t0;
        out.thrust_vac_n += tv0;
        out.backpressure_loss_n += pl0;
        out.mass_dot_kg_s += -tv0 / (params_.isp_vac_s * kGravity0);
    }

    // Outer Landing Engines (bit 1 at +X offset, bit 5 at -X offset; fixed axial + slight gimbal)
    // Asymmetric single-outer failure creates a realistic pitching torque around Yb!
    const double x_off[2] = {params_.outer_engine_offset_m, -params_.outer_engine_offset_m};
    for (int k = 0; k < 2; ++k) {
        double tvk = 0.0, plk = 0.0;
        const double tk = eval_engine_thrust(state_.outer_throttle[k], tvk, plk);
        if (tk > 0.0) {
            // Outer Merlin engines share ~40% of center TVC gimbal for crisp 3-engine control
            const Vec3 dir_k = Vec3(0.4 * sy * cz, -0.4 * sz, std::sqrt(std::max(0.1, 1.0 - 0.16 * (sy * sy * cz * cz + sz * sz)))).normalized();
            const Vec3 fk = tk * dir_k;
            const Vec3 rk(x_off[k], 0.0, -l_tvc);
            out.force_b += fk;
            out.torque_b += rk.cross(fk);
            out.thrust_mag_n += tk;
            out.thrust_vac_n += tvk;
            out.backpressure_loss_n += plk;
            out.mass_dot_kg_s += -tvk / (params_.isp_vac_s * kGravity0);
        }
    }

    // Cold-Gas RCS torques & real-time N2 cold-gas mass flow rate
    out.torque_b.x() += state_.rcs_coast_xy_nm.x();
    out.torque_b.y() += state_.rcs_coast_xy_nm.y();
    out.torque_b.z() += state_.rcs_torque_nm;

    const double r_roll = std::max(0.5 * params_.diameter_m, 0.5);
    const double l_pitch = std::max(0.45 * params_.height_m, 2.0);
    const double f_rcs_tot = std::abs(state_.rcs_torque_nm) / r_roll
                           + (std::abs(state_.rcs_coast_xy_nm.x()) + std::abs(state_.rcs_coast_xy_nm.y())) / l_pitch;
    out.rcs_mass_dot_kg_s = -f_rcs_tot / (std::max(params_.rcs_isp_s, 30.0) * kGravity0);

    return out;
}

} // namespace rocket::plant
