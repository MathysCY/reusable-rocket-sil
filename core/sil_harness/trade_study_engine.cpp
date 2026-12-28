#include "trade_study_engine.hpp"
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <thread>

namespace rocket::sil {

void TradeStudyEngine::apply_axis_value(ScenarioConfig& sc, const std::string& param, double val) {
    if (param == "wind_speed") {
        const Vec2 w0(sc.wind.mean_wind_ground_l.x(), sc.wind.mean_wind_ground_l.y());
        const double ang = (w0.norm() > 1e-4) ? std::atan2(w0.y(), w0.x()) : (-26.5 * kDeg2Rad);
        const double ws = clamp(val, 0.0, 35.0);
        sc.wind.mean_wind_ground_l = Vec3(ws * std::cos(ang), ws * std::sin(ang), 0.0);
    } else if (param == "propellant_kg") {
        const double p = clamp(val, 1500.0, 28000.0);
        sc.vehicle.initial_propellant_kg = p;
        sc.vehicle.propellant_capacity_kg = std::max(sc.vehicle.propellant_capacity_kg, p);
    } else if (param == "init_alt_m") {
        sc.initial_conditions.pos_l.z() = clamp(val, 600.0, 26000.0);
        if (val > 5000.0) sc.max_sim_time_s = std::max(sc.max_sim_time_s, 220.0);
    } else if (param == "init_crossrange_m") {
        const Vec2 xy(sc.initial_conditions.pos_l.x(), sc.initial_conditions.pos_l.y());
        const double ang = (xy.norm() > 1e-4) ? std::atan2(xy.y(), xy.x()) : (-32.0 * kDeg2Rad);
        const double r = clamp(val, 0.0, 3500.0);
        sc.initial_conditions.pos_l.x() = r * std::cos(ang);
        sc.initial_conditions.pos_l.y() = r * std::sin(ang);
    } else if (param == "wind_shear") {
        sc.wind.wind_shear_per_km = clamp(val, 0.0, 25.0);
    }
}

TradeStudyResult TradeStudyEngine::run(const ScenarioConfig& base_sc, const TradeStudyConfig& cfg) {
    const auto t0 = std::chrono::steady_clock::now();
    TradeStudyResult res;
    res.config = cfg;

    const int rows = static_cast<int>(cfg.y_values.size());
    const int cols = static_cast<int>(cfg.x_values.size());
    const int total = rows * cols;
    res.total_cells = total;
    res.cells.resize(static_cast<size_t>(total));

    if (total <= 0) return res;

    const unsigned hw = std::max(1u, std::thread::hardware_concurrency());
    const int n_threads = std::min(total, cfg.num_threads > 0 ? cfg.num_threads : static_cast<int>(hw));
    std::atomic<int> next_idx{0};

    auto worker = [&]() {
        while (true) {
            const int idx = next_idx.fetch_add(1);
            if (idx >= total) break;
            const int r = idx / cols;
            const int c = idx % cols;
            ScenarioConfig sc = base_sc;
            apply_axis_value(sc, cfg.x_param, cfg.x_values[c]);
            apply_axis_value(sc, cfg.y_param, cfg.y_values[r]);
            SilRunner runner(sc);
            const auto flight = runner.run_full(false);

            TradeStudyCell cell;
            cell.row = r;
            cell.col = c;
            cell.x_val = cfg.x_values[c];
            cell.y_val = cfg.y_values[r];
            cell.outcome = flight.outcome;
            res.cells[static_cast<size_t>(idx)] = std::move(cell);
        }
    };

    std::vector<std::thread> threads;
    threads.reserve(static_cast<size_t>(n_threads));
    for (int i = 0; i < n_threads; ++i) threads.emplace_back(worker);
    for (auto& th : threads) th.join();

    int pass = 0;
    for (const auto& cell : res.cells) {
        if (cell.outcome.success) pass++;
    }
    res.pass_count = pass;
    const auto t1 = std::chrono::steady_clock::now();
    res.elapsed_ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
    return res;
}

SilFlightResult TradeStudyEngine::replay_cell(const ScenarioConfig& base_sc,
                                              const TradeStudyConfig& cfg,
                                              int row,
                                              int col) {
    ScenarioConfig sc = base_sc;
    if (col >= 0 && col < static_cast<int>(cfg.x_values.size())) {
        apply_axis_value(sc, cfg.x_param, cfg.x_values[col]);
    }
    if (row >= 0 && row < static_cast<int>(cfg.y_values.size())) {
        apply_axis_value(sc, cfg.y_param, cfg.y_values[row]);
    }
    SilRunner runner(sc);
    return runner.run_full(true, 4); // 25 Hz clean replay
}

nlohmann::json TradeStudyEngine::result_to_json(const TradeStudyResult& res) {
    nlohmann::json cells = nlohmann::json::array();
    for (const auto& c : res.cells) {
        cells.push_back({
            {"row", c.row},
            {"col", c.col},
            {"x_val", c.x_val},
            {"y_val", c.y_val},
            {"success", c.outcome.success},
            {"failure_reason", c.outcome.failure_reason},
            {"pos_error_m", c.outcome.pos_error_m},
            {"vz_td", c.outcome.vz_touchdown_m_s},
            {"vxy_td", c.outcome.vxy_touchdown_m_s},
            {"prop_rem_kg", c.outcome.propellant_remaining_kg},
            {"max_g", c.outcome.max_g_load},
            {"max_q_alpha", c.outcome.max_q_alpha_pa_deg},
            {"max_t_fin_k", c.outcome.max_temp_grid_fin_k}
        });
    }
    return {
        {"x_param", res.config.x_param},
        {"y_param", res.config.y_param},
        {"x_values", res.config.x_values},
        {"y_values", res.config.y_values},
        {"pass_count", res.pass_count},
        {"total_cells", res.total_cells},
        {"elapsed_ms", res.elapsed_ms},
        {"cells", std::move(cells)}
    };
}

} // namespace rocket::sil
