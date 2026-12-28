#pragma once

#include "config_loader.hpp"
#include "sil_runner.hpp"
#include <nlohmann/json.hpp>
#include <string>
#include <vector>

namespace rocket::sil {

struct TradeStudyConfig {
    std::string x_param = "wind_speed";       // wind_speed | propellant_kg | init_alt_m | init_crossrange_m | wind_shear
    std::vector<double> x_values = {2.0, 6.0, 10.0, 14.0, 18.0};
    std::string y_param = "propellant_kg";
    std::vector<double> y_values = {4500.0, 5800.0, 7200.0, 8600.0, 10000.0};
    int num_threads = 0; // 0 = auto hardware_concurrency
};

struct TradeStudyCell {
    int row = 0;
    int col = 0;
    double x_val = 0.0;
    double y_val = 0.0;
    icd::FlightOutcome outcome;
};

struct TradeStudyResult {
    TradeStudyConfig config;
    std::vector<TradeStudyCell> cells; // row-major: row * cols + col
    int pass_count = 0;
    int total_cells = 0;
    double elapsed_ms = 0.0;
};

class TradeStudyEngine {
public:
    static TradeStudyResult run(const ScenarioConfig& base_sc, const TradeStudyConfig& cfg);
    static SilFlightResult replay_cell(const ScenarioConfig& base_sc,
                                       const TradeStudyConfig& cfg,
                                       int row,
                                       int col);
    static nlohmann::json result_to_json(const TradeStudyResult& res);

private:
    static void apply_axis_value(ScenarioConfig& sc, const std::string& param, double val);
};

} // namespace rocket::sil
