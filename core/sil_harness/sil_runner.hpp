#pragma once

#include "config_loader.hpp"
#include "flight_computer.hpp"
#include "rigid_body_6dof.hpp"
#include "sensor_suite.hpp"
#include <deque>
#include <memory>
#include <random>
#include <vector>

namespace rocket::sil {

struct SilFlightResult {
    icd::FlightOutcome outcome;
    std::vector<icd::TelemetryFrame> frames;
    icd::VehicleParams vehicle_params;
    Vec3 target_pad_l = Vec3::Zero();
};

/// Multi-rate Software-in-the-Loop (SIL) Runner
/// Enforces strict separation between Plant (400 Hz) and FSW (100 Hz) with true 1-tick command bus delay.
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
    void inject_engine_out(int engine_index = -1);
    void inject_grid_fin_jam(int fin_index = 0, double jam_angle_deg = 16.0, bool use_current_angle = false);
    void inject_hydraulic_leak(double leak_rate_bar_s = 14.0);
    void inject_tank_pressure_leak(double leak_rate_bar_s = 0.25);
    void inject_pogo_fault(bool enabled = true);
    void inject_imu_fault(int channel_idx = 1, int fault_type = 1);
    void set_bus_packet_drop_prob(double prob);
    void set_target_pad(const Vec3& target_pad_l);
    void set_guidance(icd::GuidanceAlgorithm algo);
    void set_burn_profile(icd::BurnProfile profile);
    void set_notch_filter(bool enabled);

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
    std::deque<icd::ActuatorCommand> extra_cmd_delay_queue_;
    bool bus_primed_ = false;
    bool sched_engine_out_fired_ = false;
    bool sched_fin_jam_fired_ = false;
    bool sched_hyd_leak_fired_ = false;
    bool sched_pogo_fault_fired_ = false;
    bool sched_imu_fault_fired_ = false;
    std::mt19937_64 bus_rng_;
    double bus_packet_drop_prob_ = 0.0;
    int bus_extra_delay_ticks_ = 0;
    uint32_t bus_packet_drops_ = 0;
    icd::ImuMeasurement last_valid_imu_;
    bool has_last_valid_imu_ = false;
    uint64_t fsw_tick_ = 0;
    int substeps_per_fsw_ = 4;
    bool finished_ = false;

    // Flight KPI accumulators (captured at 400 Hz substep precision!)
    bool touchdown_recorded_ = false;
    double touchdown_time_s_ = 0.0;
    double vz_td_ = 0.0;
    double vxy_td_ = 0.0;
    double tilt_td_deg_ = 0.0;
    double omega_td_deg_s_ = 0.0;
    double max_tilt_after_td_deg_ = 0.0;
    double max_q_pa_ = 0.0;
    double max_q_alpha_pa_deg_ = 0.0;
    double max_heat_flux_kw_m2_ = 0.0;
    double max_temp_tps_k_ = 295.0;
    double max_temp_grid_fin_k_ = 295.0;
    double max_flex_deflection_mm_ = 0.0;
    bool sonic_boom_occurred_ = false;
    uint64_t trn_locked_samples_ = 0;
    double max_g_load_ = 0.0;
    double peak_leg_force_n_ = 0.0;
    double max_leg_crush_pct_ = 0.0;
    double post_td_timer_s_ = 0.0;
    bool tipped_over_ = false;
    bool body_struck_ground_ = false;
    bool off_deck_splashdown_ = false;
    bool offshore_divert_triggered_ = false;

    // ESKF accuracy accumulators
    double sum_sq_pos_err_ = 0.0;
    double sum_sq_vel_err_ = 0.0;
    double sum_sq_att_err_ = 0.0;
    double sum_nees_pos_ = 0.0;
    uint64_t nav_samples_ = 0;
};

} // namespace rocket::sil
