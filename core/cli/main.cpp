#include "config_loader.hpp"
#include "monte_carlo_engine.hpp"
#include "sil_runner.hpp"
#include <fstream>
#include <iomanip>
#include <iostream>
#include <memory>
#include <string>

using namespace rocket;

namespace {

sil::ScenarioConfig build_scenario(const std::string& profile,
                                   const std::string& config_path,
                                   const std::string& guidance_str,
                                   bool perfect_sensors,
                                   bool hop_mode,
                                   uint64_t seed) {
    sil::ScenarioConfig sc;
    if (!config_path.empty()) {
        sc = sil::load_scenario_from_file(config_path);
    } else if (profile == "hopper") {
        sc = sil::make_default_hopper_scenario();
    } else {
        sc = sil::make_default_orbital_scenario();
    }

    sc.guidance = (guidance_str == "lcvx") ? icd::GuidanceAlgorithm::LCVX : icd::GuidanceAlgorithm::ZEM_ZEV;
    if (perfect_sensors) sc.sensors.perfect_sensors = true;
    if (hop_mode) sc.initial_conditions.start_as_hop = true;
    sc.seed = seed;
    return sc;
}

void apply_mission_overrides(sil::ScenarioConfig& sc, const nlohmann::json& msg) {
    // Vehicle & Propellant customization (choose initial remaining propellant, dry mass, min throttle)
    if (msg.contains("initial_propellant_kg") && msg["initial_propellant_kg"].is_number()) {
        sc.vehicle.initial_propellant_kg = clamp(msg["initial_propellant_kg"].get<double>(), 400.0, 22000.0);
    }
    if (msg.contains("dry_mass_kg") && msg["dry_mass_kg"].is_number()) {
        sc.vehicle.dry_mass_kg = clamp(msg["dry_mass_kg"].get<double>(), 1500.0, 45000.0);
    }
    if (msg.contains("min_throttle") && msg["min_throttle"].is_number()) {
        sc.vehicle.min_throttle = clamp(msg["min_throttle"].get<double>(), 0.12, 0.70);
    }

    // 6-DoF Initial Conditions customization
    if (msg.contains("init_x_m") && msg["init_x_m"].is_number()) {
        sc.initial_conditions.pos_l.x() = clamp(msg["init_x_m"].get<double>(), -600.0, 600.0);
    }
    if (msg.contains("init_y_m") && msg["init_y_m"].is_number()) {
        sc.initial_conditions.pos_l.y() = clamp(msg["init_y_m"].get<double>(), -600.0, 600.0);
    }
    if (msg.contains("init_alt_m") && msg["init_alt_m"].is_number()) {
        sc.initial_conditions.pos_l.z() = clamp(msg["init_alt_m"].get<double>(), 450.0, 4000.0);
    }
    if (msg.contains("init_vx_m_s") && msg["init_vx_m_s"].is_number()) {
        sc.initial_conditions.vel_l.x() = clamp(msg["init_vx_m_s"].get<double>(), -50.0, 50.0);
    }
    if (msg.contains("init_vy_m_s") && msg["init_vy_m_s"].is_number()) {
        sc.initial_conditions.vel_l.y() = clamp(msg["init_vy_m_s"].get<double>(), -50.0, 50.0);
    }
    if (msg.contains("init_vz_m_s") && msg["init_vz_m_s"].is_number()) {
        sc.initial_conditions.vel_l.z() = clamp(msg["init_vz_m_s"].get<double>(), -145.0, -10.0);
    }
    if (msg.contains("init_tilt_deg") && msg["init_tilt_deg"].is_number()) {
        const double td = clamp(msg["init_tilt_deg"].get<double>(), -25.0, 25.0);
        sc.initial_conditions.rpy_deg.y() = td;
    }

    // Hop mission customization
    if (msg.contains("hop_apogee_m") && msg["hop_apogee_m"].is_number()) {
        sc.initial_conditions.hop_apogee_m = clamp(msg["hop_apogee_m"].get<double>(), 150.0, 1800.0);
    }
    if (msg.contains("hop_target_x_m") && msg["hop_target_x_m"].is_number()) {
        sc.initial_conditions.hop_target_pad_l.x() = clamp(msg["hop_target_x_m"].get<double>(), -300.0, 300.0);
    }
    if (msg.contains("hop_target_y_m") && msg["hop_target_y_m"].is_number()) {
        sc.initial_conditions.hop_target_pad_l.y() = clamp(msg["hop_target_y_m"].get<double>(), -300.0, 300.0);
    }

    // Atmosphere & Wind customization
    if (msg.contains("wind_speed") && msg["wind_speed"].is_number()) {
        const double ws = clamp(msg["wind_speed"].get<double>(), 0.0, 30.0);
        const double dir_deg = msg.value("wind_dir_deg", -26.5);
        const double rad = dir_deg * 3.14159265358979323846 / 180.0;
        sc.wind.mean_wind_ground_l = Vec3(ws * std::cos(rad), ws * std::sin(rad), 0.0);
    }
    if (msg.contains("wind_shear_per_km") && msg["wind_shear_per_km"].is_number()) {
        sc.wind.wind_shear_per_km = clamp(msg["wind_shear_per_km"].get<double>(), 0.0, 25.0);
    }
    if (msg.contains("turbulence_intensity") && msg["turbulence_intensity"].is_number()) {
        sc.wind.turbulence_intensity = clamp(msg["turbulence_intensity"].get<double>(), 0.0, 6.0);
    }

    // Scheduled faults
    if (msg.contains("sched_gust_start_s") && msg["sched_gust_start_s"].is_number()) {
        const double gs = msg["sched_gust_start_s"].get<double>();
        if (gs >= 0.0) {
            const double amp = msg.value("sched_gust_amp", 14.0);
            const double dir_deg = msg.value("wind_dir_deg", -26.5);
            const double rad = dir_deg * 3.14159265358979323846 / 180.0;
            sc.wind.gust_start_s = gs;
            sc.wind.gust_duration_s = clamp(msg.value("sched_gust_dur_s", 3.5), 0.5, 10.0);
            sc.wind.gust_peak_l = Vec3(amp * std::cos(rad), amp * std::sin(rad), 0.0);
        }
    }
    if (msg.contains("sched_gnss_start_s") && msg["sched_gnss_start_s"].is_number()) {
        const double ds = msg["sched_gnss_start_s"].get<double>();
        if (ds >= 0.0) {
            sc.sensors.gnss_dropout_start_s = ds;
            sc.sensors.gnss_dropout_duration_s = clamp(msg.value("sched_gnss_dur_s", 6.0), 0.5, 20.0);
        }
    }
}

int run_live_stdio_server() {
    std::unique_ptr<sil::SilRunner> runner;
    sil::ScenarioConfig current_cfg = sil::make_default_orbital_scenario();
    current_cfg.guidance = icd::GuidanceAlgorithm::LCVX;

    std::string line;
    while (std::getline(std::cin, line)) {
        if (line.empty()) continue;
        try {
            const auto msg = nlohmann::json::parse(line);
            const std::string cmd = msg.value("cmd", "");

            if (cmd == "init") {
                const std::string profile = msg.value("profile", "orbital");
                const std::string guidance = msg.value("guidance", "lcvx");
                const bool perfect = msg.value("perfect_sensors", false);
                const bool hop = msg.value("hop", false);
                const uint64_t seed = msg.value("seed", 42ULL);

                current_cfg = build_scenario(profile, "", guidance, perfect, hop, seed);
                apply_mission_overrides(current_cfg, msg);
                runner = std::make_unique<sil::SilRunner>(current_cfg);
                nlohmann::json ack = {
                    {"type", "init_ack"},
                    {"vehicle", sil::vehicle_params_to_json(runner->vehicle_params())},
                    {"target_pad", {runner->target_pad_l().x(), runner->target_pad_l().y(), runner->target_pad_l().z()}},
                    {"guidance", icd::guidance_name(current_cfg.guidance)}
                };
                std::cout << ack.dump() << "\n" << std::flush;
            } else if (cmd == "step") {
                if (!runner) {
                    runner = std::make_unique<sil::SilRunner>(current_cfg);
                }
                const int n_ticks = std::max(1, msg.value("ticks", 2));
                icd::TelemetryFrame frame;
                bool active = true;
                for (int i = 0; i < n_ticks; ++i) {
                    active = runner->step_fsw_tick(&frame);
                    if (!active) break;
                }
                nlohmann::json resp = {
                    {"type", "frame"},
                    {"active", active},
                    {"frame", sil::telemetry_frame_to_json(frame, true)}
                };
                if (!active) {
                    resp["outcome"] = sil::flight_outcome_to_json(runner->evaluate_outcome());
                }
                std::cout << resp.dump() << "\n" << std::flush;
            } else if (cmd == "inject_gust" && runner) {
                const double dur = msg.value("duration_s", 3.5);
                const double gx = msg.value("vx", 14.0);
                const double gy = msg.value("vy", -8.0);
                runner->inject_gust(dur, Vec3(gx, gy, 0.0));
                std::cout << nlohmann::json({{"type", "event"}, {"msg", "gust_injected"}}).dump() << "\n" << std::flush;
            } else if (cmd == "inject_gnss_dropout" && runner) {
                const double dur = msg.value("duration_s", 5.0);
                runner->inject_gnss_dropout(dur);
                std::cout << nlohmann::json({{"type", "event"}, {"msg", "gnss_dropout_injected"}}).dump() << "\n" << std::flush;
            } else if (cmd == "inject_radar_dropout" && runner) {
                const double dur = msg.value("duration_s", 6.0);
                runner->inject_radar_dropout(dur);
                std::cout << nlohmann::json({{"type", "event"}, {"msg", "radar_dropout_injected"}}).dump() << "\n" << std::flush;
            } else if (cmd == "inject_tvc_bias" && runner) {
                const double by = msg.value("bias_y_deg", 1.2);
                const double bz = msg.value("bias_z_deg", -0.8);
                runner->inject_tvc_bias(by, bz);
                std::cout << nlohmann::json({{"type", "event"}, {"msg", "tvc_bias_injected"}}).dump() << "\n" << std::flush;
            } else if (cmd == "inject_thrust_loss" && runner) {
                const double loss = clamp(msg.value("loss_fraction", 0.15), 0.0, 0.45);
                runner->inject_thrust_loss(loss);
                std::cout << nlohmann::json({{"type", "event"}, {"msg", "thrust_loss_injected"}, {"loss_pct", loss * 100.0}}).dump() << "\n" << std::flush;
            } else if (cmd == "set_target_pad" && runner) {
                const double tx = clamp(msg.value("x", 0.0), -120.0, 120.0);
                const double ty = clamp(msg.value("y", 0.0), -120.0, 120.0);
                runner->set_target_pad(Vec3(tx, ty, 0.0));
                std::cout << nlohmann::json({
                    {"type", "event"},
                    {"msg", "target_pad_diverted"},
                    {"target_pad", {tx, ty, 0.0}}
                }).dump() << "\n" << std::flush;
            } else if (cmd == "set_guidance" && runner) {
                const std::string g = msg.value("guidance", "lcvx");
                runner->set_guidance(g == "lcvx" ? icd::GuidanceAlgorithm::LCVX : icd::GuidanceAlgorithm::ZEM_ZEV);
                std::cout << nlohmann::json({{"type", "event"}, {"msg", "guidance_switched"}, {"guidance", g}}).dump() << "\n" << std::flush;
            } else if (cmd == "run_mc") {
                const std::string profile = msg.value("profile", "orbital");
                const std::string guidance = msg.value("guidance", "lcvx");
                const int runs = std::clamp(msg.value("runs", 100), 10, 500);
                const uint64_t seed = msg.value("seed", 20261221ULL);
                auto sc = build_scenario(profile, "", guidance, false, false, seed);
                sil::MonteCarloConfig mcc;
                mcc.num_runs = runs;
                mcc.master_seed = seed;
                const auto sum = sil::MonteCarloEngine::run(sc, mcc);
                nlohmann::json resp = {
                    {"type", "mc_result"},
                    {"data", sil::MonteCarloEngine::summary_to_json(sum, sc)}
                };
                std::cout << resp.dump() << "\n" << std::flush;
            } else if (cmd == "compare") {
                const std::string profile = msg.value("profile", "orbital");
                const bool perfect = msg.value("perfect_sensors", false);
                const bool hop = msg.value("hop", false);
                const uint64_t seed = msg.value("seed", 42ULL);
                const double ws = msg.value("wind_speed", 4.5);
                const double dir_deg = msg.value("wind_dir_deg", -26.5);

                auto run_one = [&](const std::string& g) {
                    auto sc = build_scenario(profile, "", g, perfect, hop, seed);
                    apply_mission_overrides(sc, msg);
                    sil::SilRunner r(sc);
                    const auto res = r.run_full(true, 4); // 25 Hz
                    nlohmann::json frames = nlohmann::json::array();
                    for (size_t i = 0; i < res.frames.size(); ++i) {
                        frames.push_back(sil::telemetry_frame_to_json(res.frames[i], (i % 4 == 0)));
                    }
                    return std::make_pair(res, nlohmann::json{
                        {"guidance", icd::guidance_name(sc.guidance)},
                        {"outcome", sil::flight_outcome_to_json(res.outcome)},
                        {"frames", std::move(frames)}
                    });
                };

                auto [res_lcvx, j_lcvx] = run_one("lcvx");
                auto [res_zem, j_zem] = run_one("zemzev");

                nlohmann::json resp = {
                    {"type", "compare_result"},
                    {"vehicle", sil::vehicle_params_to_json(res_lcvx.vehicle_params)},
                    {"target_pad", {res_lcvx.target_pad_l.x(), res_lcvx.target_pad_l.y(), res_lcvx.target_pad_l.z()}},
                    {"seed", seed},
                    {"wind_speed", ws},
                    {"wind_dir_deg", dir_deg},
                    {"lcvx", std::move(j_lcvx)},
                    {"zemzev", std::move(j_zem)}
                };
                std::cout << resp.dump() << "\n" << std::flush;
            } else if (cmd == "quit") {
                break;
            }
        } catch (const std::exception& e) {
            std::cout << nlohmann::json({{"type", "error"}, {"error", e.what()}}).dump() << "\n" << std::flush;
        }
    }
    return 0;
}

} // namespace

int main(int argc, char** argv) {
    if (argc < 2) {
        std::cout << "Usage:\n"
                  << "  rocket_cli sim [--profile orbital|hopper] [--config file.json] [--guidance zemzev|lcvx] [--perfect-sensors] [--hop] [--seed N] [--out flight.json]\n"
                  << "  rocket_cli mc  [--profile orbital|hopper] [--config file.json] [--mc-config mc.json] [--guidance zemzev|lcvx] [--runs 100] [--threads 0] [--seed N] [--out mc.json]\n"
                  << "  rocket_cli live  (Interactive JSON-lines stdio SIL engine)\n";
        return 0;
    }

    const std::string mode = argv[1];
    if (mode == "live") {
        return run_live_stdio_server();
    }

    std::string profile = "orbital";
    std::string config_path;
    std::string mc_config_path;
    std::string guidance = "lcvx";
    std::string out_path;
    bool perfect_sensors = false;
    bool hop_mode = false;
    int num_runs = 100;
    int num_threads = 0;
    uint64_t seed = 42;

    for (int i = 2; i < argc; ++i) {
        const std::string arg = argv[i];
        auto next_val = [&]() -> std::string {
            return (i + 1 < argc) ? argv[++i] : "";
        };
        if (arg == "--profile") profile = next_val();
        else if (arg == "--config") config_path = next_val();
        else if (arg == "--mc-config") mc_config_path = next_val();
        else if (arg == "--guidance") guidance = next_val();
        else if (arg == "--out") out_path = next_val();
        else if (arg == "--perfect-sensors") perfect_sensors = true;
        else if (arg == "--hop") hop_mode = true;
        else if (arg == "--runs") num_runs = std::stoi(next_val());
        else if (arg == "--threads") num_threads = std::stoi(next_val());
        else if (arg == "--seed") seed = std::stoull(next_val());
    }

    auto sc = build_scenario(profile, config_path, guidance, perfect_sensors, hop_mode, seed);

    if (mode == "sim") {
        sil::SilRunner runner(sc);
        const auto res = runner.run_full(true, 4); // 25 Hz recorded frames
        const auto& o = res.outcome;

        std::cout << std::fixed << std::setprecision(2)
                  << "=== SIL FLIGHT RESULT (" << sc.vehicle.name << " | " << icd::guidance_name(sc.guidance) << ") ===\n"
                  << "  Status       : " << (o.success ? "PASS (SUCCESSFUL LANDING)" : ("FAIL (" + o.failure_reason + ")")) << "\n"
                  << "  Duration     : " << o.flight_duration_s << " s (Touchdown at " << o.touchdown_time_s << " s)\n"
                  << "  Pad Error    : " << o.pos_error_m << " m  [x=" << o.landing_xy_m.x() << ", y=" << o.landing_xy_m.y() << "]\n"
                  << "  TD Velocity  : vz=" << o.vz_touchdown_m_s << " m/s | vxy=" << o.vxy_touchdown_m_s << " m/s\n"
                  << "  TD Attitude  : tilt=" << o.tilt_touchdown_deg << " deg | omega=" << o.omega_touchdown_deg_s << " deg/s\n"
                  << "  Propellant   : used=" << o.propellant_used_kg << " kg | remaining=" << o.propellant_remaining_kg << " kg\n"
                  << "  ESKF RMS Err : pos=" << o.eskf_rms_pos_err_m << " m | vel=" << o.eskf_rms_vel_err_m_s
                  << " m/s | att=" << o.eskf_rms_att_err_deg << " deg | mean NEES=" << o.mean_nees_pos << "\n";

        if (!out_path.empty()) {
            nlohmann::json j;
            j["vehicle"] = sil::vehicle_params_to_json(res.vehicle_params);
            j["target_pad"] = {res.target_pad_l.x(), res.target_pad_l.y(), res.target_pad_l.z()};
            j["guidance"] = icd::guidance_name(sc.guidance);
            j["outcome"] = sil::flight_outcome_to_json(o);
            nlohmann::json frames = nlohmann::json::array();
            for (size_t i = 0; i < res.frames.size(); ++i) {
                frames.push_back(sil::telemetry_frame_to_json(res.frames[i], (i % 4 == 0)));
            }
            j["frames"] = std::move(frames);
            std::ofstream ofs(out_path);
            ofs << j.dump();
            std::cout << "  Telemetry saved -> " << out_path << " (" << res.frames.size() << " frames)\n";
        }
        return o.success ? 0 : 1;
    }

    if (mode == "mc") {
        sil::MonteCarloConfig mcc;
        if (!mc_config_path.empty()) {
            mcc = sil::load_mc_config_from_file(mc_config_path);
        }
        mcc.num_runs = num_runs;
        if (seed != 42) mcc.master_seed = seed;

        const auto sum = sil::MonteCarloEngine::run(sc, mcc, num_threads);
        std::cout << std::fixed << std::setprecision(2)
                  << "=== MONTE-CARLO CAMPAIGN (" << sum.total_runs << " runs | "
                  << sc.vehicle.name << " | " << icd::guidance_name(sc.guidance) << ") ===\n"
                  << "  Wall Time    : " << sum.wall_time_s << " s\n"
                  << "  Success Rate : " << sum.successes << "/" << sum.total_runs
                  << " (" << sum.success_rate_pct << "%)\n"
                  << "  Dispersion   : CEP50=" << sum.cep50_m << " m | CEP95=" << sum.cep95_m
                  << " m | Max=" << sum.max_pos_error_m << " m\n"
                  << "  1-sigma Ell. : a=" << sum.ellipse_1sigma_a_m << " m, b=" << sum.ellipse_1sigma_b_m
                  << " m (angle=" << sum.ellipse_angle_deg << " deg)\n"
                  << "  Touchdown    : mean vz=" << sum.mean_vz_td_m_s << " m/s (P95=" << sum.p95_vz_td_m_s
                  << " m/s) | mean tilt=" << sum.mean_tilt_td_deg << " deg (P95=" << sum.p95_tilt_td_deg << " deg)\n"
                  << "  Propellant   : mean used=" << sum.mean_prop_used_kg << " kg | min rem=" << sum.min_prop_remaining_kg << " kg\n"
                  << "  ESKF Pos RMS : mean=" << sum.mean_eskf_pos_rms_m << " m\n"
                  << "  Top Sensitivity (Spearman vs Pad Error):\n";
        for (size_t i = 0; i < std::min<size_t>(4, sum.sensitivity.size()); ++i) {
            std::cout << "    - " << std::setw(18) << std::left << sum.sensitivity[i].parameter
                      << " rho=" << std::right << sum.sensitivity[i].spearman_pos_error << "\n";
        }

        if (!out_path.empty()) {
            std::ofstream ofs(out_path);
            ofs << sil::MonteCarloEngine::summary_to_json(sum, sc).dump();
            std::cout << "  Monte-Carlo report saved -> " << out_path << "\n";
        }
        return 0;
    }

    std::cerr << "Unknown mode: " << mode << "\n";
    return 2;
}
