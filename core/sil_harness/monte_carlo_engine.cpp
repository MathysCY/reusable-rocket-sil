#include "monte_carlo_engine.hpp"
#include <Eigen/Eigenvalues>
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <numeric>
#include <random>
#include <thread>

namespace rocket::sil {

namespace {

double percentile(std::vector<double> vals, double p) {
    if (vals.empty()) return 0.0;
    std::sort(vals.begin(), vals.end());
    const double idx = clamp(p, 0.0, 1.0) * static_cast<double>(vals.size() - 1);
    const size_t lo = static_cast<size_t>(std::floor(idx));
    const size_t hi = static_cast<size_t>(std::ceil(idx));
    const double frac = idx - static_cast<double>(lo);
    return vals[lo] * (1.0 - frac) + vals[hi] * frac;
}

std::vector<double> compute_ranks(const std::vector<double>& v) {
    const size_t n = v.size();
    std::vector<size_t> order(n);
    std::iota(order.begin(), order.end(), 0);
    std::sort(order.begin(), order.end(), [&](size_t a, size_t b) { return v[a] < v[b]; });
    std::vector<double> ranks(n, 0.0);
    size_t i = 0;
    while (i < n) {
        size_t j = i;
        while (j + 1 < n && std::abs(v[order[j + 1]] - v[order[i]]) < 1e-12) {
            j++;
        }
        const double avg_rank = 0.5 * static_cast<double>(i + j) + 1.0;
        for (size_t k = i; k <= j; ++k) {
            ranks[order[k]] = avg_rank;
        }
        i = j + 1;
    }
    return ranks;
}

double spearman_corr(const std::vector<double>& x, const std::vector<double>& y) {
    const size_t n = x.size();
    if (n < 3 || y.size() != n) return 0.0;
    const auto rx = compute_ranks(x);
    const auto ry = compute_ranks(y);
    const double mx = std::accumulate(rx.begin(), rx.end(), 0.0) / static_cast<double>(n);
    const double my = std::accumulate(ry.begin(), ry.end(), 0.0) / static_cast<double>(n);
    double num = 0.0, dx2 = 0.0, dy2 = 0.0;
    for (size_t i = 0; i < n; ++i) {
        const double a = rx[i] - mx;
        const double b = ry[i] - my;
        num += a * b;
        dx2 += a * a;
        dy2 += b * b;
    }
    const double denom = std::sqrt(dx2 * dy2);
    return (denom > 1e-12) ? (num / denom) : 0.0;
}

struct SampledCase {
    ScenarioConfig scenario;
    icd::VehicleParams plant_params;
    MonteCarloRunRecord meta;
};

SampledCase sample_dispersed_case(const ScenarioConfig& nom,
                                  const MonteCarloDispersions& d,
                                  int run_id,
                                  uint64_t master_seed) {
    SampledCase sc;
    sc.scenario = nom;
    sc.plant_params = nom.vehicle;
    const uint64_t run_seed = master_seed + 0x9E3779B97F4A7C15ULL * static_cast<uint64_t>(run_id + 1);
    sc.scenario.seed = run_seed;
    sc.meta.run_id = run_id;
    sc.meta.seed = run_seed;

    std::mt19937_64 rng(run_seed);
    std::normal_distribution<double> N(0.0, 1.0);
    std::uniform_real_distribution<double> U(0.0, 1.0);

    // 1. Initial state dispersions
    if (!nom.initial_conditions.start_as_hop) {
        sc.scenario.initial_conditions.pos_l.x() += N(rng) * d.pos_xy_std_m;
        sc.scenario.initial_conditions.pos_l.y() += N(rng) * d.pos_xy_std_m;
        sc.scenario.initial_conditions.pos_l.z() = std::max(
            600.0, sc.scenario.initial_conditions.pos_l.z() + N(rng) * d.pos_z_std_m);
        sc.scenario.initial_conditions.vel_l.x() += N(rng) * d.vel_xy_std_m_s;
        sc.scenario.initial_conditions.vel_l.y() += N(rng) * d.vel_xy_std_m_s;
        sc.scenario.initial_conditions.vel_l.z() += N(rng) * d.vel_z_std_m_s;
        sc.scenario.initial_conditions.rpy_deg.x() += N(rng) * d.att_rp_std_deg;
        sc.scenario.initial_conditions.rpy_deg.y() += N(rng) * d.att_rp_std_deg;
        sc.scenario.initial_conditions.rpy_deg.z() += N(rng) * d.att_yaw_std_deg;
        sc.scenario.initial_conditions.omega_deg_s += Vec3(N(rng), N(rng), N(rng)) * d.omega_std_deg_s;
    }

    sc.meta.init_offset_m = std::hypot(sc.scenario.initial_conditions.pos_l.x(),
                                       sc.scenario.initial_conditions.pos_l.y());
    sc.meta.init_alt_m = sc.scenario.initial_conditions.pos_l.z();
    sc.meta.init_vxy_m_s = std::hypot(sc.scenario.initial_conditions.vel_l.x(),
                                      sc.scenario.initial_conditions.vel_l.y());
    sc.meta.init_vz_m_s = sc.scenario.initial_conditions.vel_l.z();
    sc.meta.init_tilt_deg = std::hypot(sc.scenario.initial_conditions.rpy_deg.x(),
                                       sc.scenario.initial_conditions.rpy_deg.y());

    // 2. Wind, Atmosphere & Ocean Swell Phase dispersions
    const double w_ang = U(rng) * 2.0 * kPi;
    const double w_mag = U(rng) * d.wind_ground_max_m_s;
    const double w_shear = U(rng) * d.wind_shear_max_m_s_km;
    const double rho_scale = clamp(1.0 + N(rng) * d.density_rel_std, 0.85, 1.15);
    sc.scenario.wind.mean_wind_ground_l = Vec3(w_mag * std::cos(w_ang), w_mag * std::sin(w_ang), 0.0);
    sc.scenario.wind.wind_shear_per_km = w_shear;
    sc.scenario.wind.wind_direction_shear_deg_per_km = (U(rng) * 2.0 - 1.0) * 35.0;
    sc.scenario.wind.air_density_scale = rho_scale;
    sc.scenario.sea_state.phase_offset_rad = U(rng) * 2.0 * kPi;

    sc.meta.wind_ground_m_s = w_mag;
    sc.meta.wind_shear_m_s_km = w_shear;
    sc.meta.density_pert_pct = (rho_scale - 1.0) * 100.0;

    if (U(rng) < d.gust_prob) {
        const double g_ang = U(rng) * 2.0 * kPi;
        const double g_mag = (0.4 + 0.6 * U(rng)) * d.gust_max_m_s;
        sc.scenario.wind.gust_start_s = 6.0 + U(rng) * 18.0;
        sc.scenario.wind.gust_duration_s = 2.0 + U(rng) * 3.0;
        sc.scenario.wind.gust_peak_l = Vec3(g_mag * std::cos(g_ang), g_mag * std::sin(g_ang), 0.0);
        sc.meta.gust_peak_m_s = g_mag;
    } else {
        sc.scenario.wind.gust_start_s = -1.0;
        sc.scenario.wind.gust_peak_l = Vec3::Zero();
        sc.meta.gust_peak_m_s = 0.0;
    }

    // 3. Plant-Model Mismatch (applied ONLY to Plant; FSW retains nominal VehicleParams!)
    const double dry_scale = clamp(1.0 + N(rng) * d.dry_mass_rel_std, 0.92, 1.08);
    const double prop_scale = clamp(1.0 + N(rng) * d.prop_mass_rel_std, 0.90, 1.10);
    const double isp_scale = clamp(1.0 + N(rng) * d.isp_rel_std, 0.95, 1.05);
    const double cd_scale = clamp(1.0 + N(rng) * d.aero_cd_rel_std, 0.65, 1.40);
    const double cp_shift = N(rng) * d.cp_shift_std_m;
    const double bias_y_deg = N(rng) * d.tvc_bias_std_deg;
    const double bias_z_deg = N(rng) * d.tvc_bias_std_deg;

    sc.plant_params.dry_mass_kg *= dry_scale;
    sc.plant_params.initial_propellant_kg *= prop_scale;
    sc.plant_params.isp_vac_s *= isp_scale;
    sc.plant_params.isp_sl_s *= isp_scale;
    sc.plant_params.cd_axial_base *= cd_scale;
    sc.plant_params.cd_lateral *= cd_scale;
    sc.plant_params.cp_z_m += cp_shift;
    sc.plant_params.tvc_bias_y_rad = bias_y_deg * kDeg2Rad;
    sc.plant_params.tvc_bias_z_rad = bias_z_deg * kDeg2Rad;

    sc.meta.mass_pert_pct = (dry_scale - 1.0) * 100.0;
    sc.meta.prop_pert_pct = (prop_scale - 1.0) * 100.0;
    sc.meta.isp_pert_pct = (isp_scale - 1.0) * 100.0;
    sc.meta.tvc_bias_deg = std::hypot(bias_y_deg, bias_z_deg);
    sc.meta.aero_cd_pert_pct = (cd_scale - 1.0) * 100.0;
    sc.meta.cp_shift_m = cp_shift;

    return sc;
}

} // namespace

SilFlightResult MonteCarloEngine::replay_single_run(const ScenarioConfig& nominal_scenario,
                                                    const MonteCarloConfig& mc_cfg,
                                                    int run_id) {
    if (run_id < 0) return SilFlightResult{};
    SampledCase sc = sample_dispersed_case(nominal_scenario, mc_cfg.dispersions, run_id, mc_cfg.master_seed);
    SilRunner runner(sc.scenario, &sc.plant_params);
    return runner.run_full(true, 4); // Full 25 Hz telemetry for 3D replay
}

MonteCarloSummary MonteCarloEngine::run(const ScenarioConfig& nominal_scenario,
                                        const MonteCarloConfig& mc_cfg,
                                        int num_threads) {
    const auto t0 = std::chrono::steady_clock::now();
    const int n_runs = std::max(1, mc_cfg.num_runs);
    const int hw = static_cast<int>(std::thread::hardware_concurrency());
    const int threads = std::max(1, std::min(n_runs, num_threads > 0 ? num_threads : (hw > 0 ? hw : 4)));

    MonteCarloSummary sum;
    sum.total_runs = n_runs;
    sum.runs.resize(n_runs);

    std::atomic<int> next_idx{0};
    auto worker = [&]() {
        while (true) {
            const int id = next_idx.fetch_add(1);
            if (id >= n_runs) break;

            SampledCase sc = sample_dispersed_case(nominal_scenario, mc_cfg.dispersions, id, mc_cfg.master_seed);
            SilRunner runner(sc.scenario, &sc.plant_params);
            auto res = runner.run_full(true, 25);

            sc.meta.outcome = res.outcome;
            sc.meta.compact_path_l.reserve(res.frames.size());
            for (const auto& f : res.frames) {
                sc.meta.compact_path_l.push_back(f.truth.nozzle_pos_l);
            }
            sum.runs[id] = std::move(sc.meta);
        }
    };

    std::vector<std::thread> pool;
    pool.reserve(threads);
    for (int t = 0; t < threads; ++t) {
        pool.emplace_back(worker);
    }
    for (auto& th : pool) {
        th.join();
    }

    // Aggregate statistics & KPIs
    std::vector<double> pos_errs, vz_vals, vxy_vals, tilt_vals, g_vals, prop_used_vals, prop_rem_vals, eskf_rms_vals;
    pos_errs.reserve(n_runs);
    vz_vals.reserve(n_runs);
    vxy_vals.reserve(n_runs);
    tilt_vals.reserve(n_runs);
    g_vals.reserve(n_runs);
    prop_used_vals.reserve(n_runs);
    prop_rem_vals.reserve(n_runs);
    eskf_rms_vals.reserve(n_runs);

    Vec2 mean_xy = Vec2::Zero();
    double worst_pass_err = -1.0;
    double worst_fail_err = -1.0;

    for (const auto& r : sum.runs) {
        if (r.outcome.success) {
            sum.successes++;
            if (r.outcome.pos_error_m > worst_pass_err) {
                worst_pass_err = r.outcome.pos_error_m;
                sum.worst_pass_run_id = r.run_id;
            }
        } else {
            sum.failure_counts[r.outcome.failure_reason]++;
            if (r.outcome.pos_error_m > worst_fail_err) {
                worst_fail_err = r.outcome.pos_error_m;
                sum.worst_fail_run_id = r.run_id;
            }
        }
        pos_errs.push_back(r.outcome.pos_error_m);
        vz_vals.push_back(r.outcome.vz_touchdown_m_s);
        vxy_vals.push_back(r.outcome.vxy_touchdown_m_s);
        tilt_vals.push_back(r.outcome.tilt_touchdown_deg);
        g_vals.push_back(r.outcome.max_g_load);
        prop_used_vals.push_back(r.outcome.propellant_used_kg);
        prop_rem_vals.push_back(r.outcome.propellant_remaining_kg);
        eskf_rms_vals.push_back(r.outcome.eskf_rms_pos_err_m);
        mean_xy += r.outcome.landing_xy_m;
    }

    sum.success_rate_pct = 100.0 * static_cast<double>(sum.successes) / static_cast<double>(n_runs);
    sum.cep50_m = percentile(pos_errs, 0.50);
    sum.cep95_m = percentile(pos_errs, 0.95);
    sum.cep99_m = percentile(pos_errs, 0.99);
    sum.max_pos_error_m = *std::max_element(pos_errs.begin(), pos_errs.end());
    sum.mean_landing_xy_m = mean_xy / static_cast<double>(n_runs);

    Eigen::Matrix2d cov = Eigen::Matrix2d::Zero();
    for (const auto& r : sum.runs) {
        const Vec2 d = r.outcome.landing_xy_m - sum.mean_landing_xy_m;
        cov += d * d.transpose();
    }
    cov /= std::max(1.0, static_cast<double>(n_runs - 1));
    Eigen::SelfAdjointEigenSolver<Eigen::Matrix2d> eig(cov);
    if (eig.info() == Eigen::Success) {
        const auto vals = eig.eigenvalues();
        const auto vecs = eig.eigenvectors();
        sum.ellipse_1sigma_a_m = std::sqrt(std::max(0.0, vals(1)));
        sum.ellipse_1sigma_b_m = std::sqrt(std::max(0.0, vals(0)));
        sum.ellipse_angle_deg = std::atan2(vecs(1, 1), vecs(0, 1)) * kRad2Deg;
    }

    sum.mean_vz_td_m_s = std::accumulate(vz_vals.begin(), vz_vals.end(), 0.0) / n_runs;
    sum.p95_vz_td_m_s = percentile(vz_vals, 0.95);
    sum.p95_vxy_td_m_s = percentile(vxy_vals, 0.95);
    sum.mean_tilt_td_deg = std::accumulate(tilt_vals.begin(), tilt_vals.end(), 0.0) / n_runs;
    sum.p95_tilt_td_deg = percentile(tilt_vals, 0.95);
    sum.p95_max_g_load = percentile(g_vals, 0.95);
    sum.mean_prop_used_kg = std::accumulate(prop_used_vals.begin(), prop_used_vals.end(), 0.0) / n_runs;
    sum.min_prop_remaining_kg = *std::min_element(prop_rem_vals.begin(), prop_rem_vals.end());
    sum.mean_eskf_pos_rms_m = std::accumulate(eskf_rms_vals.begin(), eskf_rms_vals.end(), 0.0) / n_runs;

    std::vector<int> idx_by_err(n_runs);
    std::iota(idx_by_err.begin(), idx_by_err.end(), 0);
    std::sort(idx_by_err.begin(), idx_by_err.end(), [&](int a, int b) {
        return sum.runs[a].outcome.pos_error_m < sum.runs[b].outcome.pos_error_m;
    });
    sum.median_run_id = idx_by_err[n_runs / 2];

    // Comprehensive Spearman sensitivity ranking across all 15 dispersed inputs
    auto add_sens = [&](const std::string& name, auto getter) {
        std::vector<double> x(n_runs);
        for (int i = 0; i < n_runs; ++i) x[i] = getter(sum.runs[i]);
        SensitivityEntry se;
        se.parameter = name;
        se.spearman_pos_error = spearman_corr(x, pos_errs);
        se.spearman_prop_used = spearman_corr(x, prop_used_vals);
        se.spearman_vz_td = spearman_corr(x, vz_vals);
        sum.sensitivity.push_back(se);
    };
    add_sens("wind_ground_m_s",   [](const auto& r) { return r.wind_ground_m_s; });
    add_sens("wind_shear_m_s_km", [](const auto& r) { return r.wind_shear_m_s_km; });
    add_sens("gust_peak_m_s",     [](const auto& r) { return r.gust_peak_m_s; });
    add_sens("density_pert_pct",  [](const auto& r) { return r.density_pert_pct; });
    add_sens("init_offset_m",     [](const auto& r) { return r.init_offset_m; });
    add_sens("init_alt_m",        [](const auto& r) { return r.init_alt_m; });
    add_sens("init_vxy_m_s",      [](const auto& r) { return r.init_vxy_m_s; });
    add_sens("init_vz_m_s",       [](const auto& r) { return std::abs(r.init_vz_m_s); });
    add_sens("init_tilt_deg",     [](const auto& r) { return r.init_tilt_deg; });
    add_sens("tvc_bias_deg",      [](const auto& r) { return r.tvc_bias_deg; });
    add_sens("mass_pert_pct",     [](const auto& r) { return r.mass_pert_pct; });
    add_sens("prop_pert_pct",     [](const auto& r) { return r.prop_pert_pct; });
    add_sens("isp_pert_pct",      [](const auto& r) { return r.isp_pert_pct; });
    add_sens("aero_cd_pert_pct",  [](const auto& r) { return r.aero_cd_pert_pct; });
    add_sens("cp_shift_m",        [](const auto& r) { return r.cp_shift_m; });

    std::sort(sum.sensitivity.begin(), sum.sensitivity.end(), [](const auto& a, const auto& b) {
        return std::abs(a.spearman_pos_error) > std::abs(b.spearman_pos_error);
    });

    sum.featured_median_flight = replay_single_run(nominal_scenario, mc_cfg, sum.median_run_id);
    const int worst_id = (sum.worst_fail_run_id >= 0) ? sum.worst_fail_run_id : sum.worst_pass_run_id;
    sum.featured_worst_flight = replay_single_run(nominal_scenario, mc_cfg, worst_id);

    const auto t1 = std::chrono::steady_clock::now();
    sum.wall_time_s = std::chrono::duration<double>(t1 - t0).count();
    return sum;
}

nlohmann::json MonteCarloEngine::summary_to_json(const MonteCarloSummary& s,
                                                 const ScenarioConfig& nominal_scenario) {
    nlohmann::json j;
    j["vehicle"] = vehicle_params_to_json(nominal_scenario.vehicle);
    j["guidance"] = icd::guidance_name(nominal_scenario.guidance);
    j["burn_profile"] = icd::burn_profile_name(nominal_scenario.burn_profile);
    j["sea_state"] = nominal_scenario.sea_state.enable_asds ? nominal_scenario.sea_state.sea_state : 0;
    j["summary"] = {
        {"total_runs", s.total_runs},
        {"successes", s.successes},
        {"success_rate_pct", s.success_rate_pct},
        {"wall_time_s", s.wall_time_s},
        {"cep50_m", s.cep50_m},
        {"cep95_m", s.cep95_m},
        {"cep99_m", s.cep99_m},
        {"max_pos_error_m", s.max_pos_error_m},
        {"mean_landing_xy_m", {s.mean_landing_xy_m.x(), s.mean_landing_xy_m.y()}},
        {"ellipse_1sigma_a_m", s.ellipse_1sigma_a_m},
        {"ellipse_1sigma_b_m", s.ellipse_1sigma_b_m},
        {"ellipse_angle_deg", s.ellipse_angle_deg},
        {"mean_vz_td_m_s", s.mean_vz_td_m_s},
        {"p95_vz_td_m_s", s.p95_vz_td_m_s},
        {"p95_vxy_td_m_s", s.p95_vxy_td_m_s},
        {"mean_tilt_td_deg", s.mean_tilt_td_deg},
        {"p95_tilt_td_deg", s.p95_tilt_td_deg},
        {"p95_max_g_load", s.p95_max_g_load},
        {"mean_prop_used_kg", s.mean_prop_used_kg},
        {"min_prop_remaining_kg", s.min_prop_remaining_kg},
        {"mean_eskf_pos_rms_m", s.mean_eskf_pos_rms_m},
        {"median_run_id", s.median_run_id},
        {"worst_pass_run_id", s.worst_pass_run_id},
        {"worst_fail_run_id", s.worst_fail_run_id},
        {"failure_counts", s.failure_counts}
    };

    nlohmann::json sens = nlohmann::json::array();
    for (const auto& se : s.sensitivity) {
        sens.push_back({
            {"parameter", se.parameter},
            {"spearman_pos_error", se.spearman_pos_error},
            {"spearman_prop_used", se.spearman_prop_used},
            {"spearman_vz_td", se.spearman_vz_td}
        });
    }
    j["sensitivity"] = std::move(sens);

    nlohmann::json runs_j = nlohmann::json::array();
    for (const auto& r : s.runs) {
        nlohmann::json path = nlohmann::json::array();
        for (const auto& pt : r.compact_path_l) {
            path.push_back({pt.x(), pt.y(), pt.z()});
        }
        runs_j.push_back({
            {"run_id", r.run_id},
            {"seed", r.seed},
            {"outcome", flight_outcome_to_json(r.outcome)},
            {"inputs", {
                {"init_offset_m", r.init_offset_m},
                {"init_alt_m", r.init_alt_m},
                {"init_vxy_m_s", r.init_vxy_m_s},
                {"init_vz_m_s", r.init_vz_m_s},
                {"init_tilt_deg", r.init_tilt_deg},
                {"wind_ground_m_s", r.wind_ground_m_s},
                {"wind_shear_m_s_km", r.wind_shear_m_s_km},
                {"gust_peak_m_s", r.gust_peak_m_s},
                {"density_pert_pct", r.density_pert_pct},
                {"mass_pert_pct", r.mass_pert_pct},
                {"prop_pert_pct", r.prop_pert_pct},
                {"isp_pert_pct", r.isp_pert_pct},
                {"tvc_bias_deg", r.tvc_bias_deg},
                {"aero_cd_pert_pct", r.aero_cd_pert_pct},
                {"cp_shift_m", r.cp_shift_m}
            }},
            {"path", std::move(path)}
        });
    }
    j["runs"] = std::move(runs_j);

    auto serialize_frames = [](const SilFlightResult& fl) {
        nlohmann::json arr = nlohmann::json::array();
        for (size_t i = 0; i < fl.frames.size(); ++i) {
            arr.push_back(telemetry_frame_to_json(fl.frames[i], (i % 4 == 0)));
        }
        return arr;
    };

    j["featured_median_frames"] = serialize_frames(s.featured_median_flight);
    j["featured_worst_frames"] = serialize_frames(s.featured_worst_flight);
    return j;
}

} // namespace rocket::sil
