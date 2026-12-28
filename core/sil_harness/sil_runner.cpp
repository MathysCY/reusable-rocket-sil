#include "sil_runner.hpp"
#include <algorithm>
#include <cmath>
#include <random>

namespace rocket::sil {

SilRunner::SilRunner(const ScenarioConfig& nominal_cfg,
                     const icd::VehicleParams* plant_override_params)
    : nominal_cfg_(nominal_cfg),
      plant_params_(plant_override_params ? *plant_override_params : nominal_cfg.vehicle),
      plant_(plant_params_, nominal_cfg.wind, nominal_cfg.seed ^ 0xA5A5A5A5ULL, nominal_cfg.sea_state),
      sensors_(nominal_cfg.sensors, nominal_cfg.seed ^ 0x5A5A5A5AULL),
      fsw_(nominal_cfg.vehicle, nominal_cfg.sensors, nominal_cfg.guidance, nominal_cfg.burn_profile),
      bus_rng_(nominal_cfg.seed ^ 0xB05D209ULL),
      bus_packet_drop_prob_(clamp(nominal_cfg.sensors.bus_packet_drop_prob, 0.0, 0.25)),
      bus_extra_delay_ticks_(std::clamp(nominal_cfg.sensors.bus_extra_delay_ticks, 0, 4)) {
    substeps_per_fsw_ = std::max(1, static_cast<int>(std::llround(nominal_cfg_.dt_fsw_s / nominal_cfg_.dt_plant_s)));
    target_pad_l_ = nominal_cfg_.initial_conditions.start_as_hop
        ? nominal_cfg_.initial_conditions.hop_target_pad_l
        : Vec3::Zero();

    plant_.initialize(nominal_cfg_.initial_conditions);
    const auto& st = plant_.state();
    sensors_.record_truth(0.0, st.pos_l, st.vel_l);

    // Initialize bus commands consistently for Hop or MECO startup
    active_cmd_.deploy_legs = nominal_cfg_.initial_conditions.start_as_hop;
    active_cmd_.fold_grid_fins = nominal_cfg_.initial_conditions.start_as_hop ||
                                 nominal_cfg_.initial_conditions.start_from_meco;
    pending_cmd_ = active_cmd_;
    for (int d = 0; d < bus_extra_delay_ticks_; ++d) {
        extra_cmd_delay_queue_.push_back(active_cmd_);
    }

    // Pre-flight navigation alignment (noisy when realistic sensors are enabled!)
    Vec3 init_pos = st.pos_l;
    Vec3 init_vel = st.vel_l;
    Quat init_quat = st.quat_lb;
    if (!nominal_cfg_.sensors.perfect_sensors) {
        std::mt19937_64 init_rng(nominal_cfg_.seed ^ 0x13579BDFULL);
        std::normal_distribution<double> N(0.0, 1.0);
        init_pos += Vec3(N(init_rng), N(init_rng), N(init_rng)) * 0.8;
        init_vel += Vec3(N(init_rng), N(init_rng), N(init_rng)) * 0.15;
        const Vec3 init_att_err = Vec3(N(init_rng), N(init_rng), N(init_rng)) * (0.6 * kDeg2Rad);
        init_quat = canonicalize_quat(init_quat * exp_so3_quat(init_att_err));
    }

    fsw_.initialize(init_pos, init_vel, init_quat, target_pad_l_,
                    nominal_cfg_.initial_conditions.start_as_hop,
                    nominal_cfg_.initial_conditions.hop_apogee_m,
                    nominal_cfg_.sensors.perfect_sensors,
                    nominal_cfg_.offshore_abort_enabled,
                    nominal_cfg_.initial_conditions.start_from_meco);
}

void SilRunner::inject_gust(double duration_s, const Vec3& peak_l) {
    plant_.inject_gust(duration_s, peak_l);
}

void SilRunner::inject_gnss_dropout(double duration_s) {
    sensors_.inject_gnss_dropout(plant_.sim_time_s(), duration_s);
}

void SilRunner::inject_radar_dropout(double duration_s) {
    sensors_.inject_radar_dropout(plant_.sim_time_s(), duration_s);
}

void SilRunner::inject_tvc_bias(double bias_y_deg, double bias_z_deg) {
    plant_.set_tvc_bias(bias_y_deg * kDeg2Rad, bias_z_deg * kDeg2Rad);
}

void SilRunner::inject_thrust_loss(double loss_fraction) {
    const double scale = clamp(1.0 - loss_fraction, 0.35, 1.05);
    plant_.set_thrust_scale(scale);
}

void SilRunner::inject_engine_out(int engine_index) {
    if (engine_index >= 0) {
        plant_.fail_engine(engine_index);
    } else if (nominal_cfg_.burn_profile == icd::BurnProfile::BURN_1_3_1 && plant_params_.num_engines >= 3) {
        // Default: fail outer +X landing engine (bit 1) so FDIR isolates & cuts symmetric opposing engine
        plant_.fail_engine(1);
    } else {
        // On single-engine vehicle, simulate severe partial turbopump/chamber loss + thrust vector asymmetry
        plant_.set_thrust_scale(0.76);
        plant_.set_tvc_bias(1.3 * kDeg2Rad, -0.7 * kDeg2Rad);
    }
}

void SilRunner::inject_grid_fin_jam(int fin_index, double jam_angle_deg, bool use_current_angle) {
    plant_.jam_grid_fin(fin_index, jam_angle_deg, use_current_angle);
}

void SilRunner::inject_hydraulic_leak(double leak_rate_bar_s) {
    plant_.inject_hydraulic_leak(leak_rate_bar_s);
}

void SilRunner::inject_tank_pressure_leak(double leak_rate_bar_s) {
    plant_.inject_tank_pressure_leak(leak_rate_bar_s);
}

void SilRunner::inject_pogo_fault(bool enabled) {
    plant_.inject_pogo_fault(enabled);
}

void SilRunner::inject_imu_fault(int channel_idx, int fault_type) {
    sensors_.inject_imu_fault(channel_idx, fault_type);
}

void SilRunner::set_bus_packet_drop_prob(double prob) {
    bus_packet_drop_prob_ = clamp(prob, 0.0, 0.25);
}

void SilRunner::set_target_pad(const Vec3& target_pad_l) {
    target_pad_l_ = Vec3(target_pad_l.x(), target_pad_l.y(), 0.0);
    fsw_.set_target_pad(target_pad_l_);
}

void SilRunner::set_guidance(icd::GuidanceAlgorithm algo) {
    fsw_.set_guidance_algorithm(algo);
}

void SilRunner::set_burn_profile(icd::BurnProfile profile) {
    nominal_cfg_.burn_profile = profile;
    fsw_.set_burn_profile(profile);
}

void SilRunner::set_notch_filter(bool enabled) {
    fsw_.set_notch_filter(enabled);
}

bool SilRunner::step_fsw_tick(icd::TelemetryFrame* out_frame) {
    if (finished_) return false;

    // Scheduled engine-out event (e.g. Engine-Out signature scenario)
    if (!sched_engine_out_fired_ && nominal_cfg_.sched_engine_out_s >= 0.0 &&
        plant_.sim_time_s() >= nominal_cfg_.sched_engine_out_s) {
        sched_engine_out_fired_ = true;
        inject_engine_out(nominal_cfg_.sched_engine_out_idx);
    }
    // Scheduled Phase 3A hardware faults (CRS-16 Grid Fin jam, hydraulic leak, POGO)
    if (!sched_fin_jam_fired_ && nominal_cfg_.sched_fin_jam_s >= 0.0 &&
        plant_.sim_time_s() >= nominal_cfg_.sched_fin_jam_s) {
        sched_fin_jam_fired_ = true;
        inject_grid_fin_jam(nominal_cfg_.sched_fin_jam_idx, nominal_cfg_.sched_fin_jam_deg, false);
    }
    if (!sched_hyd_leak_fired_ && nominal_cfg_.sched_hyd_leak_s >= 0.0 &&
        plant_.sim_time_s() >= nominal_cfg_.sched_hyd_leak_s) {
        sched_hyd_leak_fired_ = true;
        inject_hydraulic_leak(nominal_cfg_.sched_hyd_leak_rate);
    }
    if (!sched_pogo_fault_fired_ && nominal_cfg_.sched_pogo_fault_s >= 0.0 &&
        plant_.sim_time_s() >= nominal_cfg_.sched_pogo_fault_s) {
        sched_pogo_fault_fired_ = true;
        inject_pogo_fault(true);
    }
    if (!sched_imu_fault_fired_ && nominal_cfg_.sched_imu_fault_s >= 0.0 &&
        plant_.sim_time_s() >= nominal_cfg_.sched_imu_fault_s) {
        sched_imu_fault_fired_ = true;
        inject_imu_fault(nominal_cfg_.sched_imu_fault_ch, nominal_cfg_.sched_imu_fault_type);
    }

    const double dt_sub = nominal_cfg_.dt_fsw_s / static_cast<double>(substeps_per_fsw_);
    const bool allow_td_base = !nominal_cfg_.initial_conditions.start_as_hop;

    // 1. Advance high-rate Plant physics (400 Hz) using previous tick's bus command (true 1-tick latency)
    for (int i = 0; i < substeps_per_fsw_; ++i) {
        plant_.step(dt_sub, active_cmd_);
        sensors_.record_truth(plant_.sim_time_s(), plant_.state().pos_l, plant_.state().vel_l);

        // 400 Hz high-precision touchdown & peak load capture (eliminates 10 ms under-sampling!)
        const bool allow_td = allow_td_base || (plant_.sim_time_s() > 3.0);
        if (allow_td && (plant_.legs_in_contact() > 0 || plant_.body_struck_ground())) {
            const auto& st = plant_.state();
            const double cur_vz = std::abs(st.vel_l.z() - plant_.deck_state().heave_vel_m_s);
            const double cur_vxy = std::hypot(st.vel_l.x(), st.vel_l.y());
            const double cur_tilt = tilt_angle_rad(st.quat_lb) * kRad2Deg;
            const double cur_omega = st.omega_b.norm() * kRad2Deg;
            if (!touchdown_recorded_) {
                touchdown_recorded_ = true;
                touchdown_time_s_ = plant_.sim_time_s();
                vz_td_ = cur_vz;
                vxy_td_ = cur_vxy;
                tilt_td_deg_ = cur_tilt;
                omega_td_deg_s_ = cur_omega;
            } else {
                // Track peak post-contact tilt and hardest bounce impact within first 0.5 s
                if (plant_.sim_time_s() - touchdown_time_s_ < 0.5) {
                    vz_td_ = std::max(vz_td_, cur_vz);
                }
            }
            if (plant_.body_struck_ground()) body_struck_ground_ = true;
            if (plant_.off_deck_splashdown()) off_deck_splashdown_ = true;
        }
    }

    // 2. Sample strict ICD SensorPacket from Plant truth (+ optional avionics bus packet drops)
    icd::SensorPacket pkt = sensors_.sample(fsw_tick_, nominal_cfg_.dt_fsw_s, plant_, target_pad_l_);
    if (!nominal_cfg_.sensors.perfect_sensors && bus_packet_drop_prob_ > 1e-6) {
        std::uniform_real_distribution<double> u01(0.0, 1.0);
        if (u01(bus_rng_) < bus_packet_drop_prob_) {
            bus_packet_drops_++;
            pkt.gnss.valid = false;
            pkt.radar.valid = false;
            pkt.mag.valid = false;
            pkt.trn.valid = false;
            pkt.air_data.valid = false;
            pkt.deck_link_valid = false;
            if (has_last_valid_imu_) {
                pkt.imu = last_valid_imu_;
                pkt.imu.timestamp_s = pkt.sim_time_s;
            }
        } else if (pkt.imu.valid) {
            last_valid_imu_ = pkt.imu;
            has_last_valid_imu_ = true;
        }
    } else if (pkt.imu.valid) {
        last_valid_imu_ = pkt.imu;
        has_last_valid_imu_ = true;
    }

    // 3. Execute isolated Flight Computer (100 Hz) & enforce true 1-tick (+ optional extra delay) bus pipeline
    const icd::ActuatorCommand next_cmd = fsw_.step(nominal_cfg_.dt_fsw_s, pkt);
    icd::ActuatorCommand bus_in_cmd = next_cmd;
    if (bus_extra_delay_ticks_ > 0) {
        extra_cmd_delay_queue_.push_back(next_cmd);
        bus_in_cmd = extra_cmd_delay_queue_.front();
        extra_cmd_delay_queue_.pop_front();
    }
    if (!bus_primed_) {
        // First FSW tick initializes pending queue; takes effect on tick 1
        pending_cmd_ = bus_in_cmd;
        bus_primed_ = true;
    } else {
        active_cmd_ = pending_cmd_;
        pending_cmd_ = bus_in_cmd;
    }
    fsw_tick_++;

    // 4. Collect truth & FSW metrics
    auto truth = plant_.telemetry();
    truth.plasma_blackout = sensors_.last_plasma_blackout();
    truth.radar_plume_noise_m = sensors_.last_radar_plume_noise_m();
    truth.bus_packet_drops = bus_packet_drops_;
    auto fsw_t = fsw_.telemetry();

    // Populate per-frame NEES consistency diagnostics (computed by harness using truth)
    fsw_t.pos_nees = fsw_.navigator().compute_pos_nees(truth.pos_l);
    fsw_t.vel_nees = fsw_.navigator().compute_vel_nees(truth.vel_l);
    fsw_t.att_nees = fsw_.navigator().compute_att_nees(truth.quat_lb);

    max_q_pa_ = std::max(max_q_pa_, truth.dynamic_pressure_pa);
    max_q_alpha_pa_deg_ = std::max(max_q_alpha_pa_deg_, truth.q_alpha_pa_deg);
    max_heat_flux_kw_m2_ = std::max(max_heat_flux_kw_m2_, truth.heat_flux_kw_m2);
    max_temp_tps_k_ = std::max(max_temp_tps_k_, truth.temp_tps_k);
    max_temp_grid_fin_k_ = std::max(max_temp_grid_fin_k_, truth.temp_grid_fin_k);
    max_flex_deflection_mm_ = std::max(max_flex_deflection_mm_, truth.flex_deflection_mm);
    if (truth.sonic_boom_active) sonic_boom_occurred_ = true;
    if (fsw_t.trn_locked) trn_locked_samples_++;
    max_g_load_ = std::max(max_g_load_, truth.g_load);
    for (int i = 0; i < 4; ++i) {
        peak_leg_force_n_ = std::max(peak_leg_force_n_, truth.leg_forces_n[i]);
        max_leg_crush_pct_ = std::max(max_leg_crush_pct_, truth.leg_crush_pct[i]);
    }
    if (fsw_t.offshore_abort_active) offshore_divert_triggered_ = true;

    // Track ESKF estimation error statistics
    const Vec3 pos_err = truth.pos_l - fsw_t.pos_est_l;
    const Vec3 vel_err = truth.vel_l - fsw_t.vel_est_l;
    const Vec3 att_err = log_so3_quat(fsw_t.quat_est_lb.conjugate() * truth.quat_lb);
    sum_sq_pos_err_ += pos_err.squaredNorm();
    sum_sq_vel_err_ += vel_err.squaredNorm();
    sum_sq_att_err_ += (att_err * kRad2Deg).squaredNorm();
    sum_nees_pos_ += fsw_t.pos_nees;
    nav_samples_++;

    if (touchdown_recorded_) {
        post_td_timer_s_ += nominal_cfg_.dt_fsw_s;
        const double cur_tilt = tilt_angle_rad(truth.quat_lb) * kRad2Deg;
        max_tilt_after_td_deg_ = std::max(max_tilt_after_td_deg_, cur_tilt);
        if (cur_tilt > 25.0 || body_struck_ground_ || off_deck_splashdown_) {
            tipped_over_ = true;
        }
    }

    // Termination conditions
    if (fsw_t.mode == icd::FlightMode::LANDED) {
        finished_ = true;
    } else if (touchdown_recorded_ && post_td_timer_s_ >= 4.0) {
        finished_ = true;
    } else if (plant_.sim_time_s() >= nominal_cfg_.max_sim_time_s) {
        finished_ = true;
    } else if (tipped_over_ && post_td_timer_s_ >= 1.5) {
        finished_ = true;
    }

    if (out_frame) {
        out_frame->time_s = plant_.sim_time_s();
        out_frame->truth = truth;
        out_frame->fsw = fsw_t;
        out_frame->cmd = next_cmd;
        out_frame->gnss_valid = pkt.gnss.valid;
        out_frame->radar_valid = pkt.radar.valid;
    }

    return !finished_;
}

SilFlightResult SilRunner::run_full(bool record_telemetry, int telemetry_decimation) {
    SilFlightResult res;
    res.vehicle_params = nominal_cfg_.vehicle;
    res.target_pad_l = target_pad_l_;
    const int decim = std::max(1, telemetry_decimation);

    if (record_telemetry) {
        res.frames.reserve(static_cast<size_t>(nominal_cfg_.max_sim_time_s / (nominal_cfg_.dt_fsw_s * decim)) + 16);
    }

    icd::TelemetryFrame frame;
    int tick_idx = 0;
    while (step_fsw_tick(record_telemetry ? &frame : nullptr)) {
        if (record_telemetry && (tick_idx % decim == 0)) {
            res.frames.push_back(frame);
        }
        tick_idx++;
    }
    if (record_telemetry) {
        res.frames.push_back(frame);
    }

    res.outcome = evaluate_outcome();
    return res;
}

icd::FlightOutcome SilRunner::evaluate_outcome() const {
    icd::FlightOutcome out;
    const auto truth = plant_.telemetry();
    const auto& cr = nominal_cfg_.criteria;

    out.flight_duration_s = plant_.sim_time_s();
    out.touchdown_time_s = touchdown_recorded_ ? touchdown_time_s_ : out.flight_duration_s;
    out.landing_xy_m = Vec2(truth.nozzle_pos_l.x() - target_pad_l_.x(),
                            truth.nozzle_pos_l.y() - target_pad_l_.y());
    out.pos_error_m = out.landing_xy_m.norm();
    out.vz_touchdown_m_s = std::abs(vz_td_);
    out.vxy_touchdown_m_s = vxy_td_;
    out.tilt_touchdown_deg = tilt_td_deg_;
    out.max_tilt_after_contact_deg = max_tilt_after_td_deg_;
    out.omega_touchdown_deg_s = omega_td_deg_s_;
    out.propellant_remaining_kg = truth.propellant_kg;
    out.propellant_used_kg = std::max(0.0, plant_params_.initial_propellant_kg - truth.propellant_kg);
    out.rcs_prop_used_kg = truth.rcs_prop_used_kg;
    out.max_q_pa = max_q_pa_;
    out.max_q_alpha_pa_deg = max_q_alpha_pa_deg_;
    out.max_heat_flux_kw_m2 = max_heat_flux_kw_m2_;
    out.max_g_load = max_g_load_;
    out.peak_leg_force_n = peak_leg_force_n_;
    out.max_leg_crush_pct = max_leg_crush_pct_;
    out.dv_ideal_m_s = truth.dv_ideal_m_s;
    out.dv_gravity_loss_m_s = truth.dv_gravity_loss_m_s;
    out.dv_drag_loss_m_s = truth.dv_drag_loss_m_s;
    out.dv_steering_loss_m_s = truth.dv_steering_loss_m_s;
    out.dv_backpressure_loss_m_s = truth.dv_backpressure_loss_m_s;
    out.max_temp_tps_k = max_temp_tps_k_;
    out.max_temp_grid_fin_k = max_temp_grid_fin_k_;
    out.total_heat_load_mj_m2 = truth.heat_load_mj_m2;
    out.max_flex_deflection_mm = max_flex_deflection_mm_;
    out.sonic_boom_occurred = sonic_boom_occurred_;
    out.trn_lock_pct = (nav_samples_ > 0)
        ? (100.0 * static_cast<double>(trn_locked_samples_) / static_cast<double>(nav_samples_))
        : 0.0;
    out.tipped_over = tipped_over_;
    out.body_struck_ground = body_struck_ground_;
    out.off_deck_splashdown = off_deck_splashdown_;
    out.offshore_divert_triggered = offshore_divert_triggered_;

    if (nav_samples_ > 0) {
        const double inv_n = 1.0 / static_cast<double>(nav_samples_);
        out.eskf_rms_pos_err_m = std::sqrt(sum_sq_pos_err_ * inv_n);
        out.eskf_rms_vel_err_m_s = std::sqrt(sum_sq_vel_err_ * inv_n);
        out.eskf_rms_att_err_deg = std::sqrt(sum_sq_att_err_ * inv_n);
        out.mean_nees_pos = sum_nees_pos_ * inv_n;
    }

    // Complete multi-criterion qualification evaluation (never masks simultaneous faults!)
    if (!touchdown_recorded_) out.failure_reasons.push_back("NO_TOUCHDOWN_TIMEOUT");
    if (off_deck_splashdown_) out.failure_reasons.push_back("OFF_DECK_SPLASHDOWN");
    if (body_struck_ground_) out.failure_reasons.push_back("HULL_OR_NOZZLE_STRIKE");
    if (tipped_over_ && !off_deck_splashdown_ && !body_struck_ground_) out.failure_reasons.push_back("TIPPED_OVER");
    if (touchdown_recorded_ && out.vz_touchdown_m_s > cr.max_vz_touchdown_m_s) out.failure_reasons.push_back("EXCESSIVE_VERTICAL_SPEED");
    if (touchdown_recorded_ && out.vxy_touchdown_m_s > cr.max_vxy_touchdown_m_s) out.failure_reasons.push_back("EXCESSIVE_HORIZONTAL_SPEED");
    if (touchdown_recorded_ && out.tilt_touchdown_deg > cr.max_tilt_deg) out.failure_reasons.push_back("EXCESSIVE_TILT");
    if (touchdown_recorded_ && out.omega_touchdown_deg_s > cr.max_omega_deg_s) out.failure_reasons.push_back("EXCESSIVE_ANGULAR_RATE");
    if (touchdown_recorded_ && out.pos_error_m > cr.max_pos_error_m) out.failure_reasons.push_back("MISSED_LANDING_PAD");
    if (out.propellant_remaining_kg <= 1.0) out.failure_reasons.push_back("PROPELLANT_DEPLETED");
    if (out.max_g_load > cr.max_g_load) out.failure_reasons.push_back("STRUCTURAL_OVERLOAD");

    if (out.failure_reasons.empty()) {
        out.success = true;
        out.failure_reason = "NONE";
    } else {
        out.success = false;
        out.failure_reason = out.failure_reasons.front();
    }

    return out;
}

} // namespace rocket::sil
