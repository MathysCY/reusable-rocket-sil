#pragma once

#include "config_loader.hpp"
#include "sil_runner.hpp"
#include <map>
#include <nlohmann/json.hpp>
#include <string>
#include <vector>

namespace rocket::sil {

struct MonteCarloRunRecord {
    int run_id = 0;
    uint64_t seed = 0;
    icd::FlightOutcome outcome;

    // Sampled dispersion inputs (for comprehensive Spearman sensitivity correlation)
    double init_offset_m = 0.0;
    double init_alt_m = 0.0;
    double init_vxy_m_s = 0.0;
    double init_vz_m_s = 0.0;
    double init_tilt_deg = 0.0;
    double wind_ground_m_s = 0.0;
    double wind_shear_m_s_km = 0.0;
    double gust_peak_m_s = 0.0;
    double density_pert_pct = 0.0;
    double mass_pert_pct = 0.0;
    double prop_pert_pct = 0.0;
    double isp_pert_pct = 0.0;
    double tvc_bias_deg = 0.0;
    double aero_cd_pert_pct = 0.0;
    double cp_shift_m = 0.0;

    // Compact 3D trajectory (35-60 points) for 3D Monte-Carlo spaghetti visualization
    std::vector<Vec3> compact_path_l;
};

struct SensitivityEntry {
    std::string parameter;
    double spearman_pos_error = 0.0;
    double spearman_prop_used = 0.0;
    double spearman_vz_td = 0.0;
};

struct MonteCarloSummary {
    int total_runs = 0;
    int successes = 0;
    double success_rate_pct = 0.0;
    double wall_time_s = 0.0;

    double cep50_m = 0.0;
    double cep95_m = 0.0;
    double cep99_m = 0.0;
    double max_pos_error_m = 0.0;
    Vec2 mean_landing_xy_m = Vec2::Zero();
    double ellipse_1sigma_a_m = 0.0;
    double ellipse_1sigma_b_m = 0.0;
    double ellipse_angle_deg = 0.0;

    double mean_vz_td_m_s = 0.0;
    double p95_vz_td_m_s = 0.0;
    double p95_vxy_td_m_s = 0.0;
    double mean_tilt_td_deg = 0.0;
    double p95_tilt_td_deg = 0.0;
    double p95_max_g_load = 0.0;
    double mean_prop_used_kg = 0.0;
    double min_prop_remaining_kg = 0.0;
    double mean_eskf_pos_rms_m = 0.0;

    int median_run_id = -1;
    int worst_pass_run_id = -1;
    int worst_fail_run_id = -1;

    std::map<std::string, int> failure_counts;
    std::vector<MonteCarloRunRecord> runs;
    std::vector<SensitivityEntry> sensitivity;

    // Full telemetry frames of showcase flights (median + worst pass/fail) for 3D replay
    SilFlightResult featured_median_flight;
    SilFlightResult featured_worst_flight;
};

class MonteCarloEngine {
public:
    static MonteCarloSummary run(const ScenarioConfig& nominal_scenario,
                                 const MonteCarloConfig& mc_cfg,
                                 int num_threads = 0);

    /// Deterministically re-simulate ANY run_id from a Monte-Carlo campaign at full 25 Hz for 3D replay!
    static SilFlightResult replay_single_run(const ScenarioConfig& nominal_scenario,
                                             const MonteCarloConfig& mc_cfg,
                                             int run_id);

    static nlohmann::json summary_to_json(const MonteCarloSummary& s,
                                          const ScenarioConfig& nominal_scenario);
};

} // namespace rocket::sil
