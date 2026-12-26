#pragma once

#include "config_loader.hpp"
#include "flight_computer.hpp"
#include "rigid_body_6dof.hpp"
#include "sensor_suite.hpp"
#include <memory>
#include <vector>

namespace rocket::sil {

struct SilFlightResult {
    icd::FlightOutcome outcome;
    std::vector<icd::TelemetryFrame> frames;
    icd::VehicleParams vehicle_params;
    Vec3 target_pad_l = Vec3::Zero();
};

/// Multi-rate Software-in-the-Loop (SIL) Runner
/// Enforces strict separation between Plant (400 Hz) and FSW (100 Hz) with 1-tick command bus delay.
class SilRunner {
public:
    /// Construct with nominal FSW params and (optionally perturbed) Plant params
    SilRunner(const ScenarioConfig& nominal_cfg,
              const icd::VehicleParams* plant_override_params = nullptr);

    /// Step the SIL simulation forward by one FSW tick (dt_fsw_s, internally N plant RK4 substeps)
    /// Returns true while flight is still active, false once landed/aborted/timed out.
    bool step_fsw_tick(icd::TelemetryFrame* out_frame = nullptr);

    /// Run complete flight from t = 0 to completion
    SilFlightResult run_full(bool record_telemetry = true, int telemetry_decimation = 2);

    /// Runtime fault/disturbance injection for live interactive Web SIL
    void inject_gust(double duration_s, const Vec3& peak_l);
    void inject_gnss_dropout(double duration_s);
    void inject_radar_dropout(double duration_s);
    void inject_tvc_bias(double bias_y_deg, double bias_z_deg);
    void inject_thrust_loss(double loss_fraction);
    void set_target_pad(const Vec3& target_pad_l);
    void set_guidance(icd::GuidanceAlgorithm algo);

    icd::FlightOutcome evaluate_outcome() const;
    bool is_finished() const { return finished_; }
    double sim_time_s() const { return plant_.sim_time_s(); }
    const icd::VehicleParams& vehicle_params() const { return nominal_cfg_.vehicle; }
    const Vec3& target_pad_l() const { return target_pad_l_; }

private:
    ScenarioConfig nominal_cfg_;
    icd::VehicleParams plant_params_;
    plant::RigidBody6DoF plant_;
    plant::SensorSuite sensors_;
    fsw::FlightComputer fsw_;

    Vec3 target_pad_l_ = Vec3::Zero();
    icd::ActuatorCommand active_cmd_;
    icd::ActuatorCommand pending_cmd_;
    uint64_t fsw_tick_ = 0;
    int substeps_per_fsw_ = 4;
    bool finished_ = false;

    // Flight KPI accumulators
    bool touchdown_recorded_ = false;
    double touchdown_time_s_ = 0.0;
    double vz_td_ = 0.0;
    double vxy_td_ = 0.0;
    double tilt_td_deg_ = 0.0;
    double omega_td_deg_s_ = 0.0;
    double max_tilt_after_td_deg_ = 0.0;
    double max_q_pa_ = 0.0;
    double max_g_load_ = 0.0;
    double post_td_timer_s_ = 0.0;
    bool tipped_over_ = false;

    // ESKF accuracy accumulators
    double sum_sq_pos_err_ = 0.0;
    double sum_sq_vel_err_ = 0.0;
    double sum_sq_att_err_ = 0.0;
    double sum_nees_pos_ = 0.0;
    uint64_t nav_samples_ = 0;
};

} // namespace rocket::sil
