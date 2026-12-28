#pragma once

#include "icd_packets.hpp"
#include <nlohmann/json.hpp>
#include <string>

namespace rocket::sil {

struct ScenarioConfig {
    icd::VehicleParams vehicle;
    icd::InitialConditions initial_conditions;
    icd::WindConfig wind;
    icd::SeaStateConfig sea_state;
    icd::SensorConfig sensors;
    icd::LandingCriteria criteria;
    icd::GuidanceAlgorithm guidance = icd::GuidanceAlgorithm::ZEM_ZEV;
    icd::BurnProfile burn_profile = icd::BurnProfile::SINGLE_ENGINE;
    bool offshore_abort_enabled = false;
    double sched_engine_out_s = -1.0; // Scheduled engine-out time [s] (< 0 = none)
    int sched_engine_out_idx = 1;     // Engine index to fail (1 = outer +X engine)
    double sched_fin_jam_s = -1.0;    // Scheduled CRS-16 Grid Fin jam time [s] (< 0 = none)
    int sched_fin_jam_idx = 0;        // Grid fin index to jam [0..3]
    double sched_fin_jam_deg = 16.0;  // Jammed deflection angle [deg]
    double sched_hyd_leak_s = -1.0;   // Scheduled hydraulic leak start time [s] (< 0 = none)
    double sched_hyd_leak_rate = 14.0;// Hydraulic pressure loss rate [bar/s]
    double sched_pogo_fault_s = -1.0; // Scheduled POGO accumulator fault start time [s]
    double sched_imu_fault_s = -1.0;  // Scheduled TMR IMU channel fault time [s]
    int sched_imu_fault_ch = 1;       // IMU channel to fault [0=A, 1=B, 2=C]
    int sched_imu_fault_type = 1;     // 1=bias runaway step, 2=frozen bus channel
    double dt_plant_s = 0.0025;       // 400 Hz physics
    double dt_fsw_s = 0.01;           // 100 Hz Flight Computer
    double max_sim_time_s = 90.0;
    uint64_t seed = 42;
};

struct MonteCarloDispersions {
    double pos_xy_std_m = 50.0;
    double pos_z_std_m = 40.0;
    double vel_xy_std_m_s = 5.0;
    double vel_z_std_m_s = 5.0;
    double att_rp_std_deg = 4.0;
    double att_yaw_std_deg = 15.0;
    double omega_std_deg_s = 2.0;
    double wind_ground_max_m_s = 14.0;
    double wind_shear_max_m_s_km = 10.0;
    double gust_prob = 0.35;
    double gust_max_m_s = 7.0;
    double dry_mass_rel_std = 0.015;
    double prop_mass_rel_std = 0.02;
    double isp_rel_std = 0.01;
    double tvc_bias_std_deg = 0.25;
    double aero_cd_rel_std = 0.12;
    double cp_shift_std_m = 0.6;
    double density_rel_std = 0.03;
};

struct MonteCarloConfig {
    int num_runs = 100;
    uint64_t master_seed = 20261221;
    MonteCarloDispersions dispersions;
};

ScenarioConfig load_scenario_from_file(const std::string& path);
MonteCarloConfig load_mc_config_from_file(const std::string& path);

ScenarioConfig make_default_orbital_scenario();
ScenarioConfig make_default_hopper_scenario();

nlohmann::json telemetry_frame_to_json(const icd::TelemetryFrame& f, bool include_plan = true);
nlohmann::json flight_outcome_to_json(const icd::FlightOutcome& o);
nlohmann::json vehicle_params_to_json(const icd::VehicleParams& v);

} // namespace rocket::sil
