#include "sil_runner.hpp"
#include <cmath>
#include <random>

namespace rocket::sil {

SilRunner::SilRunner(const ScenarioConfig& nominal_cfg,
                     const icd::VehicleParams* plant_override_params)
    : nominal_cfg_(nominal_cfg),
      plant_params_(plant_override_params ? *plant_override_params : nominal_cfg.vehicle),
      plant_(plant_params_, nominal_cfg.wind, nominal_cfg.seed ^ 0xA5A5A5A5ULL),
      sensors_(nominal_cfg.sensors, nominal_cfg.seed ^ 0x5A5A5A5AULL),
      fsw_(nominal_cfg.vehicle, nominal_cfg.sensors, nominal_cfg.guidance) {
    substeps_per_fsw_ = std::max(1, static_cast<int>(std::llround(nominal_cfg_.dt_fsw_s / nominal_cfg_.dt_plant_s)));
    target_pad_l_ = nominal_cfg_.initial_conditions.start_as_hop
        ? nominal_cfg_.initial_conditions.hop_target_pad_l
        : Vec3::Zero();

    plant_.initialize(nominal_cfg_.initial_conditions);
    const auto& st = plant_.state();
    sensors_.record_truth(0.0, st.pos_l, st.vel_l);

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
                    nominal_cfg_.sensors.perfect_sensors);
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
    const double scale = clamp(1.0 - loss_fraction, 0.55, 1.05);
    plant_.set_thrust_scale(scale);
}

void SilRunner::set_target_pad(const Vec3& target_pad_l) {
    target_pad_l_ = Vec3(target_pad_l.x(), target_pad_l.y(), 0.0);
    fsw_.set_target_pad(target_pad_l_);
}

void SilRunner::set_guidance(icd::GuidanceAlgorithm algo) {
    fsw_.set_guidance_algorithm(algo);
}

bool SilRunner::step_fsw_tick(icd::TelemetryFrame* out_frame) {
    if (finished_) return false;

    const double dt_sub = nominal_cfg_.dt_fsw_s / static_cast<double>(substeps_per_fsw_);

    // 1. Advance high-rate Plant physics (400 Hz) using previous tick's command (1-tick bus latency)
    for (int i = 0; i < substeps_per_fsw_; ++i) {
        plant_.step(dt_sub, active_cmd_);
        sensors_.record_truth(plant_.sim_time_s(), plant_.state().pos_l, plant_.state().vel_l);
    }

    // 2. Sample strict ICD SensorPacket from Plant truth
    const icd::SensorPacket pkt = sensors_.sample(fsw_tick_, nominal_cfg_.dt_fsw_s, plant_);

    // 3. Execute isolated Flight Computer (100 Hz)
    pending_cmd_ = fsw_.step(nominal_cfg_.dt_fsw_s, pkt);
    active_cmd_ = pending_cmd_;
    fsw_tick_++;

    // 4. Collect truth & FSW metrics
    const auto truth = plant_.telemetry();
    const auto fsw_t = fsw_.telemetry();

    max_q_pa_ = std::max(max_q_pa_, truth.dynamic_pressure_pa);
    max_g_load_ = std::max(max_g_load_, truth.g_load);

    // Track ESKF estimation error statistics
    const Vec3 pos_err = truth.pos_l - fsw_t.pos_est_l;
    const Vec3 vel_err = truth.vel_l - fsw_t.vel_est_l;
    const Vec3 att_err = log_so3_quat(fsw_t.quat_est_lb.conjugate() * truth.quat_lb);
    sum_sq_pos_err_ += pos_err.squaredNorm();
    sum_sq_vel_err_ += vel_err.squaredNorm();
    sum_sq_att_err_ += (att_err * kRad2Deg).squaredNorm();
    sum_nees_pos_ += fsw_.navigator().compute_pos_nees(truth.pos_l);
    nav_samples_++;

    // Record first ground contact (skip t < 1.5 s in Hop mode where vehicle launches from pad)
    const bool allow_td = !nominal_cfg_.initial_conditions.start_as_hop || (plant_.sim_time_s() > 3.0);
    if (allow_td && !touchdown_recorded_ && (truth.legs_in_contact > 0 || plant_.body_struck_ground())) {
        touchdown_recorded_ = true;
        touchdown_time_s_ = plant_.sim_time_s();
        vz_td_ = truth.vel_l.z();
        vxy_td_ = std::hypot(truth.vel_l.x(), truth.vel_l.y());
        tilt_td_deg_ = tilt_angle_rad(truth.quat_lb) * kRad2Deg;
        omega_td_deg_s_ = truth.omega_b.norm() * kRad2Deg;
    }

    if (touchdown_recorded_) {
        post_td_timer_s_ += nominal_cfg_.dt_fsw_s;
        const double cur_tilt = tilt_angle_rad(truth.quat_lb) * kRad2Deg;
        max_tilt_after_td_deg_ = std::max(max_tilt_after_td_deg_, cur_tilt);
        if (cur_tilt > 25.0 || plant_.body_struck_ground()) {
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
        out_frame->cmd = active_cmd_;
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
    out.max_q_pa = max_q_pa_;
    out.max_g_load = max_g_load_;
    out.tipped_over = tipped_over_;

    if (nav_samples_ > 0) {
        const double inv_n = 1.0 / static_cast<double>(nav_samples_);
        out.eskf_rms_pos_err_m = std::sqrt(sum_sq_pos_err_ * inv_n);
        out.eskf_rms_vel_err_m_s = std::sqrt(sum_sq_vel_err_ * inv_n);
        out.eskf_rms_att_err_deg = std::sqrt(sum_sq_att_err_ * inv_n);
        out.mean_nees_pos = sum_nees_pos_ * inv_n;
    }

    // Strict aerospace landing qualification scoring
    if (!touchdown_recorded_) {
        out.success = false;
        out.failure_reason = "NO_TOUCHDOWN_TIMEOUT";
    } else if (tipped_over_) {
        out.success = false;
        out.failure_reason = "TIPPED_OVER";
    } else if (out.vz_touchdown_m_s > cr.max_vz_touchdown_m_s) {
        out.success = false;
        out.failure_reason = "EXCESSIVE_VERTICAL_SPEED";
    } else if (out.vxy_touchdown_m_s > cr.max_vxy_touchdown_m_s) {
        out.success = false;
        out.failure_reason = "EXCESSIVE_HORIZONTAL_SPEED";
    } else if (out.tilt_touchdown_deg > cr.max_tilt_deg) {
        out.success = false;
        out.failure_reason = "EXCESSIVE_TILT";
    } else if (out.omega_touchdown_deg_s > cr.max_omega_deg_s) {
        out.success = false;
        out.failure_reason = "EXCESSIVE_ANGULAR_RATE";
    } else if (out.pos_error_m > cr.max_pos_error_m) {
        out.success = false;
        out.failure_reason = "MISSED_LANDING_PAD";
    } else if (out.propellant_remaining_kg <= 1.0) {
        out.success = false;
        out.failure_reason = "PROPELLANT_DEPLETED";
    } else if (out.max_g_load > cr.max_g_load) {
        out.success = false;
        out.failure_reason = "STRUCTURAL_OVERLOAD";
    } else {
        out.success = true;
        out.failure_reason = "NONE";
    }

    return out;
}

} // namespace rocket::sil
