#include "config_loader.hpp"
#include "monte_carlo_engine.hpp"
#include "sil_runner.hpp"
#include "trade_study_engine.hpp"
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
    // Vehicle & Propellant customization (supports full 70 km MECO RTLS loads up to 65 t!)
    if (msg.contains("initial_propellant_kg") && msg["initial_propellant_kg"].is_number()) {
        const double prop = clamp(msg["initial_propellant_kg"].get<double>(), 400.0, 65000.0);
        sc.vehicle.initial_propellant_kg = prop;
        sc.vehicle.propellant_capacity_kg = std::max(sc.vehicle.propellant_capacity_kg, prop);
    }
    if (msg.contains("dry_mass_kg") && msg["dry_mass_kg"].is_number()) {
        sc.vehicle.dry_mass_kg = clamp(msg["dry_mass_kg"].get<double>(), 1500.0, 45000.0);
    }
    if (msg.contains("min_throttle") && msg["min_throttle"].is_number()) {
        sc.vehicle.min_throttle = clamp(msg["min_throttle"].get<double>(), 0.12, 0.70);
    }
    if (msg.contains("enable_slosh") && msg["enable_slosh"].is_boolean()) {
        sc.vehicle.enable_slosh = msg["enable_slosh"].get<bool>();
    }
    if (msg.contains("has_grid_fins") && msg["has_grid_fins"].is_boolean()) {
        sc.vehicle.has_grid_fins = msg["has_grid_fins"].get<bool>();
    }
    if (msg.contains("enable_flex_mode") && msg["enable_flex_mode"].is_boolean()) {
        sc.vehicle.enable_flex_mode = msg["enable_flex_mode"].get<bool>();
    }
    if (msg.contains("enable_notch_filter") && msg["enable_notch_filter"].is_boolean()) {
        sc.vehicle.enable_notch_filter = msg["enable_notch_filter"].get<bool>();
    }
    if (msg.contains("enable_entry_burn") && msg["enable_entry_burn"].is_boolean()) {
        sc.vehicle.enable_entry_burn = msg["enable_entry_burn"].get<bool>();
    }
    if (msg.contains("entry_burn_start_alt_m") && msg["entry_burn_start_alt_m"].is_number()) {
        sc.vehicle.entry_burn_start_alt_m = clamp(msg["entry_burn_start_alt_m"].get<double>(), 7000.0, 38000.0);
    }
    if (msg.contains("entry_burn_stop_mach") && msg["entry_burn_stop_mach"].is_number()) {
        sc.vehicle.entry_burn_stop_mach = clamp(msg["entry_burn_stop_mach"].get<double>(), 0.95, 2.2);
    }
    if (msg.contains("enable_trn") && msg["enable_trn"].is_boolean()) {
        sc.sensors.enable_trn = msg["enable_trn"].get<bool>();
    }
    if (msg.contains("enable_air_data") && msg["enable_air_data"].is_boolean()) {
        sc.sensors.enable_air_data = msg["enable_air_data"].get<bool>();
    }
    // Phase 3A High-Fidelity Plant & Sensor overrides
    if (msg.contains("enable_ground_effect") && msg["enable_ground_effect"].is_boolean()) {
        sc.vehicle.enable_ground_effect = msg["enable_ground_effect"].get<bool>();
    }
    if (msg.contains("enable_fin_wake_shadow") && msg["enable_fin_wake_shadow"].is_boolean()) {
        sc.vehicle.enable_fin_wake_shadow = msg["enable_fin_wake_shadow"].get<bool>();
    }
    if (msg.contains("enable_turbopump_pogo") && msg["enable_turbopump_pogo"].is_boolean()) {
        sc.vehicle.enable_turbopump_pogo = msg["enable_turbopump_pogo"].get<bool>();
    }
    if (msg.contains("enable_spherical_earth") && msg["enable_spherical_earth"].is_boolean()) {
        sc.vehicle.enable_spherical_earth = msg["enable_spherical_earth"].get<bool>();
    }
    if (msg.contains("launch_latitude_deg") && msg["launch_latitude_deg"].is_number()) {
        sc.vehicle.launch_latitude_deg = clamp(msg["launch_latitude_deg"].get<double>(), -90.0, 90.0);
    }
    if (msg.contains("enable_high_fidelity_sensors") && msg["enable_high_fidelity_sensors"].is_boolean()) {
        sc.sensors.enable_high_fidelity_sensors = msg["enable_high_fidelity_sensors"].get<bool>();
    }
    if (msg.contains("enable_radar_plume_interference") && msg["enable_radar_plume_interference"].is_boolean()) {
        sc.sensors.enable_radar_plume_interference = msg["enable_radar_plume_interference"].get<bool>();
    }
    if (msg.contains("enable_plasma_blackout") && msg["enable_plasma_blackout"].is_boolean()) {
        sc.sensors.enable_plasma_blackout = msg["enable_plasma_blackout"].get<bool>();
    }
    if (msg.contains("bus_packet_drop_prob") && msg["bus_packet_drop_prob"].is_number()) {
        sc.sensors.bus_packet_drop_prob = clamp(msg["bus_packet_drop_prob"].get<double>(), 0.0, 0.25);
    }
    if (msg.contains("bus_extra_delay_ticks") && msg["bus_extra_delay_ticks"].is_number()) {
        sc.sensors.bus_extra_delay_ticks = std::clamp(msg["bus_extra_delay_ticks"].get<int>(), 0, 4);
    }

    // Burn Profile (SINGLE_ENGINE vs 1-3-1) & FDIR Offshore Abort
    if (msg.contains("burn_profile") && msg["burn_profile"].is_string()) {
        const std::string bp = msg["burn_profile"].get<std::string>();
        sc.burn_profile = (bp == "1-3-1" || bp == "burn_1_3_1")
            ? icd::BurnProfile::BURN_1_3_1
            : icd::BurnProfile::SINGLE_ENGINE;
    }
    if (msg.contains("offshore_abort_enabled") && msg["offshore_abort_enabled"].is_boolean()) {
        sc.offshore_abort_enabled = msg["offshore_abort_enabled"].get<bool>();
    }

    // Sea State / Dynamic ASDS Offshore Drone Ship
    if (msg.contains("sea_state") && msg["sea_state"].is_number()) {
        const int ss = std::clamp(msg["sea_state"].get<int>(), 0, 5);
        sc.sea_state.sea_state = ss;
        if (ss > 0) sc.sea_state.enable_asds = true;
    }
    if (msg.contains("enable_asds") && msg["enable_asds"].is_boolean()) {
        sc.sea_state.enable_asds = msg["enable_asds"].get<bool>();
    }
    if (msg.contains("enforce_deck_bounds") && msg["enforce_deck_bounds"].is_boolean()) {
        sc.sea_state.enforce_deck_bounds = msg["enforce_deck_bounds"].get<bool>();
    }
    if (msg.contains("deck_motion_feedforward") && msg["deck_motion_feedforward"].is_boolean()) {
        sc.sea_state.deck_motion_feedforward = msg["deck_motion_feedforward"].get<bool>();
    }

    // 6-DoF Initial Conditions customization (supports subsonic, 18 km entry burn & 70-120 km MECO RTLS!)
    if (msg.contains("start_from_meco") && msg["start_from_meco"].is_boolean()) {
        sc.initial_conditions.start_from_meco = msg["start_from_meco"].get<bool>();
        if (sc.initial_conditions.start_from_meco) {
            sc.max_sim_time_s = std::max(sc.max_sim_time_s, 360.0);
        }
    }
    if (msg.contains("init_x_m") && msg["init_x_m"].is_number()) {
        sc.initial_conditions.pos_l.x() = clamp(msg["init_x_m"].get<double>(), -60000.0, 60000.0);
    }
    if (msg.contains("init_y_m") && msg["init_y_m"].is_number()) {
        sc.initial_conditions.pos_l.y() = clamp(msg["init_y_m"].get<double>(), -60000.0, 60000.0);
    }
    if (msg.contains("init_alt_m") && msg["init_alt_m"].is_number()) {
        sc.initial_conditions.pos_l.z() = clamp(msg["init_alt_m"].get<double>(), 450.0, 120000.0);
        if (sc.initial_conditions.pos_l.z() > 28000.0) {
            sc.max_sim_time_s = std::max(sc.max_sim_time_s, 360.0);
        } else if (sc.initial_conditions.pos_l.z() > 5000.0) {
            sc.max_sim_time_s = std::max(sc.max_sim_time_s, 220.0);
        }
    }
    if (msg.contains("init_vx_m_s") && msg["init_vx_m_s"].is_number()) {
        sc.initial_conditions.vel_l.x() = clamp(msg["init_vx_m_s"].get<double>(), -2200.0, 2200.0);
    }
    if (msg.contains("init_vy_m_s") && msg["init_vy_m_s"].is_number()) {
        sc.initial_conditions.vel_l.y() = clamp(msg["init_vy_m_s"].get<double>(), -2200.0, 2200.0);
    }
    if (msg.contains("init_vz_m_s") && msg["init_vz_m_s"].is_number()) {
        sc.initial_conditions.vel_l.z() = clamp(msg["init_vz_m_s"].get<double>(), -2200.0, 1200.0);
    }
    if (msg.contains("init_tilt_deg") && msg["init_tilt_deg"].is_number()) {
        const double td = clamp(msg["init_tilt_deg"].get<double>(), -120.0, 120.0);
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
    if (msg.contains("sched_engine_out_s") && msg["sched_engine_out_s"].is_number()) {
        const double eos = msg["sched_engine_out_s"].get<double>();
        if (eos >= 0.0) {
            sc.sched_engine_out_s = eos;
            sc.sched_engine_out_idx = msg.value("sched_engine_out_idx", 1);
        }
    }
    if (msg.contains("sched_fin_jam_s") && msg["sched_fin_jam_s"].is_number()) {
        const double fjs = msg["sched_fin_jam_s"].get<double>();
        if (fjs >= 0.0) {
            sc.sched_fin_jam_s = fjs;
            sc.sched_fin_jam_idx = std::clamp(msg.value("sched_fin_jam_idx", 0), 0, 3);
            sc.sched_fin_jam_deg = clamp(msg.value("sched_fin_jam_deg", 16.0), -20.0, 20.0);
        }
    }
    if (msg.contains("sched_hyd_leak_s") && msg["sched_hyd_leak_s"].is_number()) {
        const double hls = msg["sched_hyd_leak_s"].get<double>();
        if (hls >= 0.0) {
            sc.sched_hyd_leak_s = hls;
            sc.sched_hyd_leak_rate = clamp(msg.value("sched_hyd_leak_rate", 14.0), 0.5, 60.0);
        }
    }
    if (msg.contains("sched_pogo_fault_s") && msg["sched_pogo_fault_s"].is_number()) {
        const double pfs = msg["sched_pogo_fault_s"].get<double>();
        if (pfs >= 0.0) {
            sc.sched_pogo_fault_s = pfs;
        }
    }
    if (msg.contains("sched_imu_fault_s") && msg["sched_imu_fault_s"].is_number()) {
        const double ifs = msg["sched_imu_fault_s"].get<double>();
        if (ifs >= 0.0) {
            sc.sched_imu_fault_s = ifs;
            sc.sched_imu_fault_ch = std::clamp(msg.value("sched_imu_fault_ch", 1), 0, 2);
            sc.sched_imu_fault_type = std::clamp(msg.value("sched_imu_fault_type", 1), 1, 2);
        }
    }
}

int run_live_stdio_server() {
    std::unique_ptr<sil::SilRunner> runner;
    sil::ScenarioConfig current_cfg = sil::make_default_orbital_scenario();
    current_cfg.guidance = icd::GuidanceAlgorithm::LCVX;

    // Remember last Monte-Carlo & Trade Study configs for instant <25 ms 3D replay!
    sil::ScenarioConfig last_mc_sc = current_cfg;
    sil::MonteCarloConfig last_mc_cfg;
    sil::ScenarioConfig last_trade_sc = current_cfg;
    sil::TradeStudyConfig last_trade_cfg;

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
                    {"guidance", icd::guidance_name(current_cfg.guidance)},
                    {"burn_profile", icd::burn_profile_name(current_cfg.burn_profile)},
                    {"sea_state", current_cfg.sea_state.enable_asds ? current_cfg.sea_state.sea_state : 0}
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
                const double loss = clamp(msg.value("loss_fraction", 0.15), 0.0, 0.65);
                runner->inject_thrust_loss(loss);
                std::cout << nlohmann::json({{"type", "event"}, {"msg", "thrust_loss_injected"}, {"loss_pct", loss * 100.0}}).dump() << "\n" << std::flush;
            } else if (cmd == "inject_engine_out" && runner) {
                const int idx = msg.value("engine_index", -1);
                runner->inject_engine_out(idx);
                std::cout << nlohmann::json({{"type", "event"}, {"msg", "engine_out_injected"}, {"engine_index", idx}}).dump() << "\n" << std::flush;
            } else if (cmd == "inject_grid_fin_jam" && runner) {
                const int idx = std::clamp(msg.value("fin_index", 0), 0, 3);
                const double ang = clamp(msg.value("jam_angle_deg", 16.0), -20.0, 20.0);
                const bool use_cur = msg.value("use_current", false);
                runner->inject_grid_fin_jam(idx, ang, use_cur);
                std::cout << nlohmann::json({{"type", "event"}, {"msg", "grid_fin_jam_injected"}, {"fin_index", idx}, {"jam_angle_deg", ang}}).dump() << "\n" << std::flush;
            } else if (cmd == "inject_hydraulic_leak" && runner) {
                const double rate = clamp(msg.value("leak_rate_bar_s", 14.0), 0.5, 60.0);
                runner->inject_hydraulic_leak(rate);
                std::cout << nlohmann::json({{"type", "event"}, {"msg", "hydraulic_leak_injected"}, {"leak_rate_bar_s", rate}}).dump() << "\n" << std::flush;
            } else if (cmd == "inject_tank_pressure_leak" && runner) {
                const double rate = clamp(msg.value("leak_rate_bar_s", 0.25), 0.02, 2.0);
                runner->inject_tank_pressure_leak(rate);
                std::cout << nlohmann::json({{"type", "event"}, {"msg", "tank_leak_injected"}, {"leak_rate_bar_s", rate}}).dump() << "\n" << std::flush;
            } else if (cmd == "inject_pogo_fault" && runner) {
                const bool enabled = msg.value("enabled", true);
                runner->inject_pogo_fault(enabled);
                std::cout << nlohmann::json({{"type", "event"}, {"msg", "pogo_fault_injected"}, {"enabled", enabled}}).dump() << "\n" << std::flush;
            } else if (cmd == "inject_imu_fault" && runner) {
                const int ch = std::clamp(msg.value("channel", 1), 0, 2);
                const int ftype = std::clamp(msg.value("fault_type", 1), 0, 2);
                runner->inject_imu_fault(ch, ftype);
                std::cout << nlohmann::json({{"type", "event"}, {"msg", "imu_fault_injected"}, {"channel", ch}, {"fault_type", ftype}}).dump() << "\n" << std::flush;
            } else if (cmd == "set_bus_drop" && runner) {
                const double prob = clamp(msg.value("prob", 0.05), 0.0, 0.25);
                runner->set_bus_packet_drop_prob(prob);
                std::cout << nlohmann::json({{"type", "event"}, {"msg", "bus_drop_updated"}, {"prob", prob}}).dump() << "\n" << std::flush;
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
            } else if (cmd == "set_burn_profile" && runner) {
                const std::string bp = msg.value("burn_profile", "1-eng");
                runner->set_burn_profile(bp == "1-3-1" ? icd::BurnProfile::BURN_1_3_1 : icd::BurnProfile::SINGLE_ENGINE);
                std::cout << nlohmann::json({{"type", "event"}, {"msg", "burn_profile_switched"}, {"burn_profile", bp}}).dump() << "\n" << std::flush;
            } else if (cmd == "set_notch_filter" && runner) {
                const bool enabled = msg.value("enabled", true);
                runner->set_notch_filter(enabled);
                std::cout << nlohmann::json({{"type", "event"}, {"msg", "notch_filter_switched"}, {"enabled", enabled}}).dump() << "\n" << std::flush;
            } else if (cmd == "run_trade_study") {
                const std::string profile = msg.value("profile", "orbital");
                const std::string guidance = msg.value("guidance", "lcvx");
                const uint64_t seed = msg.value("seed", 42ULL);
                auto sc = build_scenario(profile, "", guidance, false, false, seed);
                apply_mission_overrides(sc, msg);

                sil::TradeStudyConfig tc;
                tc.x_param = msg.value("x_param", "wind_speed");
                tc.y_param = msg.value("y_param", "propellant_kg");
                if (msg.contains("x_values") && msg["x_values"].is_array() && !msg["x_values"].empty()) {
                    tc.x_values.clear();
                    for (const auto& v : msg["x_values"]) tc.x_values.push_back(v.get<double>());
                }
                if (msg.contains("y_values") && msg["y_values"].is_array() && !msg["y_values"].empty()) {
                    tc.y_values.clear();
                    for (const auto& v : msg["y_values"]) tc.y_values.push_back(v.get<double>());
                }
                last_trade_sc = sc;
                last_trade_cfg = tc;
                const auto res = sil::TradeStudyEngine::run(sc, tc);
                nlohmann::json resp = {
                    {"type", "trade_study_result"},
                    {"data", sil::TradeStudyEngine::result_to_json(res)}
                };
                std::cout << resp.dump() << "\n" << std::flush;
            } else if (cmd == "replay_trade_cell") {
                const int row = msg.value("row", 0);
                const int col = msg.value("col", 0);
                const auto res = sil::TradeStudyEngine::replay_cell(last_trade_sc, last_trade_cfg, row, col);
                nlohmann::json frames = nlohmann::json::array();
                for (size_t i = 0; i < res.frames.size(); ++i) {
                    frames.push_back(sil::telemetry_frame_to_json(res.frames[i], (i % 4 == 0)));
                }
                nlohmann::json resp = {
                    {"type", "trade_cell_replay"},
                    {"row", row},
                    {"col", col},
                    {"bundle", {
                        {"vehicle", sil::vehicle_params_to_json(res.vehicle_params)},
                        {"target_pad", {res.target_pad_l.x(), res.target_pad_l.y(), res.target_pad_l.z()}},
                        {"guidance", icd::guidance_name(last_trade_sc.guidance)},
                        {"outcome", sil::flight_outcome_to_json(res.outcome)},
                        {"frames", std::move(frames)}
                    }}
                };
                std::cout << resp.dump() << "\n" << std::flush;
            } else if (cmd == "run_mc") {
                const std::string profile = msg.value("profile", "orbital");
                const std::string guidance = msg.value("guidance", "lcvx");
                const int runs = std::clamp(msg.value("runs", 100), 10, 500);
                const uint64_t seed = msg.value("seed", 20261221ULL);
                auto sc = build_scenario(profile, "", guidance, false, false, seed);
                apply_mission_overrides(sc, msg); // Now respects Mission Studio vehicle/wind/sea/burn overrides!
                sil::MonteCarloConfig mcc;
                mcc.num_runs = runs;
                mcc.master_seed = seed;
                last_mc_sc = sc;
                last_mc_cfg = mcc;
                const auto sum = sil::MonteCarloEngine::run(sc, mcc);
                nlohmann::json resp = {
                    {"type", "mc_result"},
                    {"data", sil::MonteCarloEngine::summary_to_json(sum, sc)}
                };
                std::cout << resp.dump() << "\n" << std::flush;
            } else if (cmd == "replay_mc_run") {
                const int run_id = std::max(0, msg.value("run_id", 0));
                const uint64_t master_seed = msg.value("master_seed", last_mc_cfg.master_seed);
                const std::string profile = msg.value("profile", "");
                const std::string guidance = msg.value("guidance", "");
                sil::ScenarioConfig sc = last_mc_sc;
                if (!profile.empty() || !guidance.empty()) {
                    sc = build_scenario(profile.empty() ? "orbital" : profile, "",
                                        guidance.empty() ? "zemzev" : guidance, false, false, master_seed);
                    apply_mission_overrides(sc, msg);
                }
                sil::MonteCarloConfig mcc = last_mc_cfg;
                mcc.master_seed = master_seed;
                const auto res = sil::MonteCarloEngine::replay_single_run(sc, mcc, run_id);
                nlohmann::json frames = nlohmann::json::array();
                for (size_t i = 0; i < res.frames.size(); ++i) {
                    frames.push_back(sil::telemetry_frame_to_json(res.frames[i], (i % 4 == 0)));
                }
                nlohmann::json resp = {
                    {"type", "mc_run_replay"},
                    {"run_id", run_id},
                    {"bundle", {
                        {"vehicle", sil::vehicle_params_to_json(res.vehicle_params)},
                        {"target_pad", {res.target_pad_l.x(), res.target_pad_l.y(), res.target_pad_l.z()}},
                        {"guidance", icd::guidance_name(sc.guidance)},
                        {"outcome", sil::flight_outcome_to_json(res.outcome)},
                        {"frames", std::move(frames)}
                    }}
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
                  << "  rocket_cli sim [--profile orbital|hopper] [--config file.json] [--guidance zemzev|lcvx] [--burn 1-eng|1-3-1] [--sea-state 0..5] [--perfect-sensors] [--hop] [--seed N] [--out flight.json]\n"
                  << "  rocket_cli mc  [--profile orbital|hopper] [--config file.json] [--mc-config mc.json] [--guidance zemzev|lcvx] [--burn 1-eng|1-3-1] [--sea-state 0..5] [--runs 100] [--threads 0] [--seed N] [--out mc.json]\n"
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
    std::string burn = "1-eng";
    std::string out_path;
    bool perfect_sensors = false;
    bool hop_mode = false;
    int sea_state = 0;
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
        else if (arg == "--burn") burn = next_val();
        else if (arg == "--sea-state") sea_state = std::clamp(std::stoi(next_val()), 0, 5);
        else if (arg == "--out") out_path = next_val();
        else if (arg == "--perfect-sensors") perfect_sensors = true;
        else if (arg == "--hop") hop_mode = true;
        else if (arg == "--runs") num_runs = std::stoi(next_val());
        else if (arg == "--threads") num_threads = std::stoi(next_val());
        else if (arg == "--seed") seed = std::stoull(next_val());
    }

    auto sc = build_scenario(profile, config_path, guidance, perfect_sensors, hop_mode, seed);
    if (burn == "1-3-1") sc.burn_profile = icd::BurnProfile::BURN_1_3_1;
    if (sea_state > 0) {
        sc.sea_state.enable_asds = true;
        sc.sea_state.sea_state = sea_state;
        sc.sea_state.enforce_deck_bounds = true;
    }

    if (mode == "sim") {
        sil::SilRunner runner(sc);
        const auto res = runner.run_full(true, 4); // 25 Hz recorded frames
        const auto& o = res.outcome;

        std::cout << std::fixed << std::setprecision(2)
                  << "=== SIL FLIGHT RESULT (" << sc.vehicle.name << " | " << icd::guidance_name(sc.guidance)
                  << " | " << icd::burn_profile_name(sc.burn_profile) << ") ===\n"
                  << "  Status       : " << (o.success ? "PASS (SUCCESSFUL LANDING)" : ("FAIL (" + o.failure_reason + ")")) << "\n"
                  << "  Duration     : " << o.flight_duration_s << " s (Touchdown at " << o.touchdown_time_s << " s)\n"
                  << "  Pad Error    : " << o.pos_error_m << " m  [x=" << o.landing_xy_m.x() << ", y=" << o.landing_xy_m.y() << "]\n"
                  << "  TD Velocity  : vz=" << o.vz_touchdown_m_s << " m/s | vxy=" << o.vxy_touchdown_m_s << " m/s\n"
                  << "  TD Attitude  : tilt=" << o.tilt_touchdown_deg << " deg | omega=" << o.omega_touchdown_deg_s << " deg/s\n"
                  << "  Propellant   : used=" << o.propellant_used_kg << " kg | remaining=" << o.propellant_remaining_kg
                  << " kg | RCS N2=" << o.rcs_prop_used_kg << " kg\n"
                  << "  Delta-V      : ideal=" << o.dv_ideal_m_s << " m/s | grav=" << o.dv_gravity_loss_m_s
                  << " | drag=" << o.dv_drag_loss_m_s << " | steer=" << o.dv_steering_loss_m_s << "\n"
                  << "  Loads        : max_g=" << o.max_g_load << " g | peak_leg=" << (o.peak_leg_force_n * 1e-3)
                  << " kN | crush=" << o.max_leg_crush_pct << "%\n"
                  << "  ESKF RMS Err : pos=" << o.eskf_rms_pos_err_m << " m | vel=" << o.eskf_rms_vel_err_m_s
                  << " m/s | att=" << o.eskf_rms_att_err_deg << " deg | mean NEES=" << o.mean_nees_pos << "\n";

        if (!out_path.empty()) {
            nlohmann::json j;
            j["vehicle"] = sil::vehicle_params_to_json(res.vehicle_params);
            j["target_pad"] = {res.target_pad_l.x(), res.target_pad_l.y(), res.target_pad_l.z()};
            j["guidance"] = icd::guidance_name(sc.guidance);
            j["burn_profile"] = icd::burn_profile_name(sc.burn_profile);
            j["sea_state"] = sc.sea_state.enable_asds ? sc.sea_state.sea_state : 0;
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
                  << " m | CEP99=" << sum.cep99_m << " m | Max=" << sum.max_pos_error_m << " m\n"
                  << "  1-sigma Ell. : a=" << sum.ellipse_1sigma_a_m << " m, b=" << sum.ellipse_1sigma_b_m
                  << " m (angle=" << sum.ellipse_angle_deg << " deg)\n"
                  << "  Touchdown    : mean vz=" << sum.mean_vz_td_m_s << " m/s (P95=" << sum.p95_vz_td_m_s
                  << " m/s) | mean tilt=" << sum.mean_tilt_td_deg << " deg (P95=" << sum.p95_tilt_td_deg << " deg)\n"
                  << "  Propellant   : mean used=" << sum.mean_prop_used_kg << " kg | min rem=" << sum.min_prop_remaining_kg << " kg\n"
                  << "  ESKF Pos RMS : mean=" << sum.mean_eskf_pos_rms_m << " m\n"
                  << "  Top Sensitivity (Spearman vs Pad Error):\n";
        for (size_t i = 0; i < std::min<size_t>(5, sum.sensitivity.size()); ++i) {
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
