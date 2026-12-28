#include "config_loader.hpp"
#include <fstream>
#include <stdexcept>

namespace rocket::sil {

namespace {
Vec3 parse_vec3(const nlohmann::json& j, const Vec3& def) {
    if (!j.is_array() || j.size() != 3) return def;
    return Vec3(j[0].get<double>(), j[1].get<double>(), j[2].get<double>());
}

nlohmann::json vec2_json(const Vec2& v) {
    return nlohmann::json::array({v.x(), v.y()});
}

nlohmann::json vec3_json(const Vec3& v) {
    return nlohmann::json::array({v.x(), v.y(), v.z()});
}

nlohmann::json quat_json(const Quat& q) {
    return nlohmann::json::array({q.w(), q.x(), q.y(), q.z()});
}

nlohmann::json arr4_json(const std::array<double, 4>& a, double scale = 1.0) {
    return nlohmann::json::array({a[0] * scale, a[1] * scale, a[2] * scale, a[3] * scale});
}
} // namespace

ScenarioConfig make_default_orbital_scenario() {
    ScenarioConfig sc;
    sc.vehicle = icd::VehicleParams{};
    sc.vehicle.initial_propellant_kg = 7500.0;
    sc.vehicle.propellant_capacity_kg = 12000.0;
    sc.vehicle.min_throttle = 0.45;
    sc.vehicle.num_engines = 9;
    sc.vehicle.has_grid_fins = true;
    sc.initial_conditions = icd::InitialConditions{};
    sc.wind = icd::WindConfig{};
    sc.sea_state = icd::SeaStateConfig{};
    sc.sensors = icd::SensorConfig{};
    return sc;
}

ScenarioConfig make_default_hopper_scenario() {
    ScenarioConfig sc;
    auto& v = sc.vehicle;
    v.name = "hopper_vtvl";
    v.dry_mass_kg = 4500.0;
    v.initial_propellant_kg = 3200.0;
    v.propellant_capacity_kg = 3200.0;
    v.height_m = 18.0;
    v.diameter_m = 2.0;
    v.cg_dry_z_m = 7.2;
    v.cg_prop_full_z_m = 5.0;
    v.cg_prop_empty_z_m = 1.8;
    v.cp_z_m = 8.0;
    v.imu_z_m = 13.5;
    v.nozzle_exit_area_m2 = 0.14;
    v.num_engines = 1;
    v.max_thrust_vac_n = 150000.0;
    v.min_throttle = 0.22;
    v.isp_vac_s = 305.0;
    v.isp_sl_s = 275.0;
    v.engine_tau_s = 0.10;
    v.tvc_max_angle_rad = 10.0 * kDeg2Rad;
    v.tvc_max_rate_rad_s = 65.0 * kDeg2Rad;
    v.tvc_omega_n_rad_s = 40.0;
    v.rcs_max_torque_nm = 6000.0;
    v.rcs_coast_pitch_torque_nm = 24000.0;
    v.rcs_tau_s = 0.025;
    v.ref_area_m2 = 3.14;
    v.has_grid_fins = false;
    v.leg_span_radius_m = 4.25;
    v.leg_touchdown_z_m = -1.65;
    v.leg_mass_total_kg = 360.0;
    v.leg_stiffness_n_m = 420000.0;
    v.leg_damping_n_s_m = 65000.0;
    v.leg_crush_force_n = 140000.0;
    v.leg_max_stroke_m = 0.75;

    sc.initial_conditions.pos_l = Vec3(160.0, -110.0, 1000.0);
    sc.initial_conditions.vel_l = Vec3(-14.0, 10.0, -55.0);
    sc.initial_conditions.rpy_deg = Vec3(2.0, -4.0, 6.0);
    sc.initial_conditions.omega_deg_s = Vec3(0.5, -0.8, 0.4);
    sc.initial_conditions.hop_apogee_m = 600.0;
    sc.initial_conditions.hop_target_pad_l = Vec3(100.0, 50.0, 0.0);
    return sc;
}

ScenarioConfig load_scenario_from_file(const std::string& path) {
    std::ifstream ifs(path);
    if (!ifs.is_open()) {
        throw std::runtime_error("Cannot open scenario config file: " + path);
    }
    nlohmann::json j;
    ifs >> j;

    ScenarioConfig sc = make_default_orbital_scenario();
    if (j.contains("vehicle") && j["vehicle"].value("name", "") == "hopper_vtvl") {
        sc = make_default_hopper_scenario();
    }

    if (j.contains("vehicle")) {
        const auto& v = j["vehicle"];
        auto& p = sc.vehicle;
        p.name = v.value("name", p.name);
        p.dry_mass_kg = v.value("dry_mass_kg", p.dry_mass_kg);
        p.initial_propellant_kg = v.value("initial_propellant_kg", p.initial_propellant_kg);
        p.propellant_capacity_kg = v.value("propellant_capacity_kg", std::max(p.propellant_capacity_kg, p.initial_propellant_kg));
        p.height_m = v.value("height_m", p.height_m);
        p.diameter_m = v.value("diameter_m", p.diameter_m);
        p.cg_dry_z_m = v.value("cg_dry_z_m", p.cg_dry_z_m);
        p.cg_prop_full_z_m = v.value("cg_prop_full_z_m", p.cg_prop_full_z_m);
        p.cg_prop_empty_z_m = v.value("cg_prop_empty_z_m", p.cg_prop_empty_z_m);
        p.cp_z_m = v.value("cp_z_m", p.cp_z_m);
        p.imu_z_m = v.value("imu_z_m", p.imu_z_m);
        p.nozzle_exit_area_m2 = v.value("nozzle_exit_area_m2", p.nozzle_exit_area_m2);
        p.num_engines = v.value("num_engines", p.num_engines);
        p.max_thrust_vac_n = v.value("max_thrust_vac_n", p.max_thrust_vac_n);
        p.min_throttle = v.value("min_throttle", p.min_throttle);
        p.isp_vac_s = v.value("isp_vac_s", p.isp_vac_s);
        p.isp_sl_s = v.value("isp_sl_s", p.isp_sl_s);
        p.engine_tau_s = v.value("engine_tau_s", p.engine_tau_s);
        if (v.contains("tvc_max_angle_deg")) p.tvc_max_angle_rad = v["tvc_max_angle_deg"].get<double>() * kDeg2Rad;
        if (v.contains("tvc_max_rate_deg_s")) p.tvc_max_rate_rad_s = v["tvc_max_rate_deg_s"].get<double>() * kDeg2Rad;
        if (v.contains("tvc_bias_y_deg")) p.tvc_bias_y_rad = v["tvc_bias_y_deg"].get<double>() * kDeg2Rad;
        if (v.contains("tvc_bias_z_deg")) p.tvc_bias_z_rad = v["tvc_bias_z_deg"].get<double>() * kDeg2Rad;
        p.tvc_omega_n_rad_s = v.value("tvc_omega_n_rad_s", p.tvc_omega_n_rad_s);
        p.tvc_zeta = v.value("tvc_zeta", p.tvc_zeta);
        p.rcs_max_torque_nm = v.value("rcs_max_torque_nm", p.rcs_max_torque_nm);
        p.rcs_coast_pitch_torque_nm = v.value("rcs_coast_pitch_torque_nm", p.rcs_coast_pitch_torque_nm);
        p.rcs_tau_s = v.value("rcs_tau_s", p.rcs_tau_s);
        p.ref_area_m2 = v.value("ref_area_m2", p.ref_area_m2);
        p.cd_axial_base = v.value("cd_axial_base", p.cd_axial_base);
        p.cn_alpha = v.value("cn_alpha", p.cn_alpha);
        p.cd_lateral = v.value("cd_lateral", p.cd_lateral);
        p.has_grid_fins = v.value("has_grid_fins", p.has_grid_fins);
        p.enable_slosh = v.value("enable_slosh", p.enable_slosh);
        p.leg_span_radius_m = v.value("leg_span_radius_m", p.leg_span_radius_m);
        p.leg_touchdown_z_m = v.value("leg_touchdown_z_m", p.leg_touchdown_z_m);
        p.leg_mass_total_kg = v.value("leg_mass_total_kg", p.leg_mass_total_kg);
        p.leg_stiffness_n_m = v.value("leg_stiffness_n_m", p.leg_stiffness_n_m);
        p.leg_damping_n_s_m = v.value("leg_damping_n_s_m", p.leg_damping_n_s_m);
        p.leg_crush_force_n = v.value("leg_crush_force_n", p.leg_crush_force_n);
        p.leg_max_stroke_m = v.value("leg_max_stroke_m", p.leg_max_stroke_m);
        p.ground_friction_mu = v.value("ground_friction_mu", p.ground_friction_mu);
        p.enable_ground_effect = v.value("enable_ground_effect", p.enable_ground_effect);
        p.enable_fin_wake_shadow = v.value("enable_fin_wake_shadow", p.enable_fin_wake_shadow);
        p.enable_turbopump_pogo = v.value("enable_turbopump_pogo", p.enable_turbopump_pogo);
        p.enable_spherical_earth = v.value("enable_spherical_earth", p.enable_spherical_earth);
        p.launch_latitude_deg = v.value("launch_latitude_deg", p.launch_latitude_deg);
    }

    if (j.contains("initial_conditions")) {
        const auto& c = j["initial_conditions"];
        auto& ic = sc.initial_conditions;
        if (c.contains("pos_l")) ic.pos_l = parse_vec3(c["pos_l"], ic.pos_l);
        if (c.contains("vel_l")) ic.vel_l = parse_vec3(c["vel_l"], ic.vel_l);
        if (c.contains("rpy_deg")) ic.rpy_deg = parse_vec3(c["rpy_deg"], ic.rpy_deg);
        if (c.contains("omega_deg_s")) ic.omega_deg_s = parse_vec3(c["omega_deg_s"], ic.omega_deg_s);
        ic.start_as_hop = c.value("start_as_hop", ic.start_as_hop);
        ic.start_from_meco = c.value("start_from_meco", ic.start_from_meco);
        ic.hop_apogee_m = c.value("hop_apogee_m", ic.hop_apogee_m);
        if (c.contains("hop_target_pad_l")) ic.hop_target_pad_l = parse_vec3(c["hop_target_pad_l"], ic.hop_target_pad_l);
    }

    if (j.contains("wind")) {
        const auto& w = j["wind"];
        auto& wc = sc.wind;
        if (w.contains("mean_wind_ground_l")) wc.mean_wind_ground_l = parse_vec3(w["mean_wind_ground_l"], wc.mean_wind_ground_l);
        wc.wind_shear_per_km = w.value("wind_shear_per_km", wc.wind_shear_per_km);
        wc.wind_direction_shear_deg_per_km = w.value("wind_direction_shear_deg_per_km", wc.wind_direction_shear_deg_per_km);
        wc.turbulence_intensity = w.value("turbulence_intensity", wc.turbulence_intensity);
        wc.gust_start_s = w.value("gust_start_s", wc.gust_start_s);
        wc.gust_duration_s = w.value("gust_duration_s", wc.gust_duration_s);
        if (w.contains("gust_peak_l")) wc.gust_peak_l = parse_vec3(w["gust_peak_l"], wc.gust_peak_l);
        wc.air_density_scale = w.value("air_density_scale", wc.air_density_scale);
    }

    if (j.contains("sea_state")) {
        const auto& ss = j["sea_state"];
        sc.sea_state.enable_asds = ss.value("enable_asds", sc.sea_state.enable_asds);
        sc.sea_state.sea_state = ss.value("sea_state", sc.sea_state.sea_state);
        sc.sea_state.enforce_deck_bounds = ss.value("enforce_deck_bounds", sc.sea_state.enforce_deck_bounds);
        sc.sea_state.deck_motion_feedforward = ss.value("deck_motion_feedforward", sc.sea_state.deck_motion_feedforward);
    }

    if (j.contains("sensors")) {
        const auto& s = j["sensors"];
        auto& cfg = sc.sensors;
        cfg.perfect_sensors = s.value("perfect_sensors", cfg.perfect_sensors);
        cfg.imu_rate_hz = s.value("imu_rate_hz", cfg.imu_rate_hz);
        cfg.accel_noise_std = s.value("accel_noise_std", cfg.accel_noise_std);
        cfg.accel_bias_init_std = s.value("accel_bias_init_std", cfg.accel_bias_init_std);
        cfg.accel_bias_rw = s.value("accel_bias_rw", cfg.accel_bias_rw);
        cfg.gyro_noise_std = s.value("gyro_noise_std", cfg.gyro_noise_std);
        cfg.gyro_bias_init_std = s.value("gyro_bias_init_std", cfg.gyro_bias_init_std);
        cfg.gyro_bias_rw = s.value("gyro_bias_rw", cfg.gyro_bias_rw);
        cfg.gnss_rate_hz = s.value("gnss_rate_hz", cfg.gnss_rate_hz);
        cfg.gnss_pos_noise_std = s.value("gnss_pos_noise_std", cfg.gnss_pos_noise_std);
        cfg.gnss_vel_noise_std = s.value("gnss_vel_noise_std", cfg.gnss_vel_noise_std);
        cfg.gnss_latency_s = s.value("gnss_latency_s", cfg.gnss_latency_s);
        cfg.gnss_dropout_start_s = s.value("gnss_dropout_start_s", cfg.gnss_dropout_start_s);
        cfg.gnss_dropout_duration_s = s.value("gnss_dropout_duration_s", cfg.gnss_dropout_duration_s);
        cfg.radar_rate_hz = s.value("radar_rate_hz", cfg.radar_rate_hz);
        cfg.radar_max_range_m = s.value("radar_max_range_m", cfg.radar_max_range_m);
        cfg.radar_noise_std = s.value("radar_noise_std", cfg.radar_noise_std);
        cfg.radar_bias_m = s.value("radar_bias_m", cfg.radar_bias_m);
        cfg.mag_rate_hz = s.value("mag_rate_hz", cfg.mag_rate_hz);
        cfg.mag_noise_std = s.value("mag_noise_std", cfg.mag_noise_std);
        cfg.enable_high_fidelity_sensors = s.value("enable_high_fidelity_sensors", cfg.enable_high_fidelity_sensors);
        cfg.imu_scale_factor_ppm = s.value("imu_scale_factor_ppm", cfg.imu_scale_factor_ppm);
        cfg.imu_misalign_deg = s.value("imu_misalign_deg", cfg.imu_misalign_deg);
        cfg.enable_radar_plume_interference = s.value("enable_radar_plume_interference", cfg.enable_radar_plume_interference);
        cfg.enable_plasma_blackout = s.value("enable_plasma_blackout", cfg.enable_plasma_blackout);
        cfg.bus_packet_drop_prob = s.value("bus_packet_drop_prob", cfg.bus_packet_drop_prob);
        cfg.bus_extra_delay_ticks = s.value("bus_extra_delay_ticks", cfg.bus_extra_delay_ticks);
    }

    if (j.contains("criteria")) {
        const auto& cr = j["criteria"];
        sc.criteria.max_pos_error_m = cr.value("max_pos_error_m", sc.criteria.max_pos_error_m);
        sc.criteria.max_vz_touchdown_m_s = cr.value("max_vz_touchdown_m_s", sc.criteria.max_vz_touchdown_m_s);
        sc.criteria.max_vxy_touchdown_m_s = cr.value("max_vxy_touchdown_m_s", sc.criteria.max_vxy_touchdown_m_s);
        sc.criteria.max_tilt_deg = cr.value("max_tilt_deg", sc.criteria.max_tilt_deg);
        sc.criteria.max_omega_deg_s = cr.value("max_omega_deg_s", sc.criteria.max_omega_deg_s);
        sc.criteria.max_g_load = cr.value("max_g_load", sc.criteria.max_g_load);
    }

    if (j.contains("burn_profile") && j["burn_profile"].is_string()) {
        sc.burn_profile = (j["burn_profile"].get<std::string>() == "1-3-1")
            ? icd::BurnProfile::BURN_1_3_1
            : icd::BurnProfile::SINGLE_ENGINE;
    }
    if (j.contains("guidance") && j["guidance"].is_string()) {
        sc.guidance = (j["guidance"].get<std::string>() == "lcvx")
            ? icd::GuidanceAlgorithm::LCVX
            : icd::GuidanceAlgorithm::ZEM_ZEV;
    }
    sc.seed = j.value("seed", sc.seed);
    sc.max_sim_time_s = j.value("max_sim_time_s", sc.max_sim_time_s);

    return sc;
}

MonteCarloConfig load_mc_config_from_file(const std::string& path) {
    std::ifstream ifs(path);
    if (!ifs.is_open()) {
        throw std::runtime_error("Cannot open Monte-Carlo config file: " + path);
    }
    nlohmann::json j;
    ifs >> j;

    MonteCarloConfig mc;
    mc.num_runs = j.value("num_runs", mc.num_runs);
    mc.master_seed = j.value("master_seed", mc.master_seed);
    if (j.contains("dispersions")) {
        const auto& d = j["dispersions"];
        auto& out = mc.dispersions;
        out.pos_xy_std_m = d.value("pos_xy_std_m", out.pos_xy_std_m);
        out.pos_z_std_m = d.value("pos_z_std_m", out.pos_z_std_m);
        out.vel_xy_std_m_s = d.value("vel_xy_std_m_s", out.vel_xy_std_m_s);
        out.vel_z_std_m_s = d.value("vel_z_std_m_s", out.vel_z_std_m_s);
        out.att_rp_std_deg = d.value("att_rp_std_deg", out.att_rp_std_deg);
        out.att_yaw_std_deg = d.value("att_yaw_std_deg", out.att_yaw_std_deg);
        out.omega_std_deg_s = d.value("omega_std_deg_s", out.omega_std_deg_s);
        out.wind_ground_max_m_s = d.value("wind_ground_max_m_s", out.wind_ground_max_m_s);
        out.wind_shear_max_m_s_km = d.value("wind_shear_max_m_s_km", out.wind_shear_max_m_s_km);
        out.gust_prob = d.value("gust_prob", out.gust_prob);
        out.gust_max_m_s = d.value("gust_max_m_s", out.gust_max_m_s);
        out.dry_mass_rel_std = d.value("dry_mass_rel_std", out.dry_mass_rel_std);
        out.prop_mass_rel_std = d.value("prop_mass_rel_std", out.prop_mass_rel_std);
        out.isp_rel_std = d.value("isp_rel_std", out.isp_rel_std);
        out.tvc_bias_std_deg = d.value("tvc_bias_std_deg", out.tvc_bias_std_deg);
        out.aero_cd_rel_std = d.value("aero_cd_rel_std", out.aero_cd_rel_std);
        out.cp_shift_std_m = d.value("cp_shift_std_m", out.cp_shift_std_m);
        out.density_rel_std = d.value("density_rel_std", out.density_rel_std);
    }
    return mc;
}

nlohmann::json vehicle_params_to_json(const icd::VehicleParams& v) {
    return {
        {"name", v.name},
        {"dry_mass_kg", v.dry_mass_kg},
        {"initial_propellant_kg", v.initial_propellant_kg},
        {"propellant_capacity_kg", v.propellant_capacity_kg},
        {"height_m", v.height_m},
        {"diameter_m", v.diameter_m},
        {"num_engines", v.num_engines},
        {"has_grid_fins", v.has_grid_fins},
        {"tvc_max_angle_deg", v.tvc_max_angle_rad * kRad2Deg},
        {"leg_span_radius_m", v.leg_span_radius_m},
        {"leg_touchdown_z_m", v.leg_touchdown_z_m},
        {"leg_crush_force_n", v.leg_crush_force_n},
        {"leg_max_stroke_m", v.leg_max_stroke_m},
        {"max_thrust_vac_n", v.max_thrust_vac_n},
        {"min_throttle", v.min_throttle},
        {"isp_vac_s", v.isp_vac_s},
        {"isp_sl_s", v.isp_sl_s},
        {"enable_entry_burn", v.enable_entry_burn},
        {"enable_flex_mode", v.enable_flex_mode},
        {"enable_notch_filter", v.enable_notch_filter},
        {"enable_ground_effect", v.enable_ground_effect},
        {"enable_fin_wake_shadow", v.enable_fin_wake_shadow},
        {"enable_turbopump_pogo", v.enable_turbopump_pogo},
        {"enable_spherical_earth", v.enable_spherical_earth},
        {"launch_latitude_deg", v.launch_latitude_deg}
    };
}

nlohmann::json telemetry_frame_to_json(const icd::TelemetryFrame& f, bool include_plan) {
    nlohmann::json j = {
        {"t", f.time_s},
        {"truth", {
            {"pos", vec3_json(f.truth.pos_l)},
            {"nozzle_pos", vec3_json(f.truth.nozzle_pos_l)},
            {"vel", vec3_json(f.truth.vel_l)},
            {"quat", quat_json(f.truth.quat_lb)},
            {"omega", vec3_json(f.truth.omega_b)},
            {"mass", f.truth.mass_kg},
            {"prop", f.truth.propellant_kg},
            {"cg_z", f.truth.cg_z_m},
            {"mdot", f.truth.mass_dot_kg_s},
            {"rcs_prop_kg", f.truth.rcs_prop_used_kg},
            {"thrust_n", f.truth.actual_thrust_n},
            {"throttle", f.truth.actual_throttle},
            {"eng_mask", f.truth.active_engines_mask},
            {"fail_mask", f.truth.failed_engines_mask},
            {"tea_teb", f.truth.tea_teb_flash},
            {"gimbal_y_deg", f.truth.actual_gimbal_y_rad * kRad2Deg},
            {"gimbal_z_deg", f.truth.actual_gimbal_z_rad * kRad2Deg},
            {"rcs_nm", f.truth.actual_rcs_torque_nm},
            {"rcs_xy_nm", vec2_json(f.truth.actual_rcs_coast_xy_nm)},
            {"grid_fins_deg", arr4_json(f.truth.actual_grid_fins_rad, kRad2Deg)},
            {"gf_deploy", f.truth.grid_fin_deploy},
            {"legs", f.truth.leg_deploy_progress},
            {"wind", vec3_json(f.truth.wind_l)},
            {"f_thrust", vec3_json(f.truth.force_thrust_l)},
            {"f_aero", vec3_json(f.truth.force_aero_l)},
            {"f_contact", vec3_json(f.truth.force_contact_l)},
            {"f_contact_n", f.truth.force_contact_l.norm()},
            {"q_pa", f.truth.dynamic_pressure_pa},
            {"mach", f.truth.mach},
            {"aoa_deg", f.truth.aoa_rad * kRad2Deg},
            {"alpha_deg", f.truth.alpha_deg},
            {"beta_deg", f.truth.beta_deg},
            {"q_alpha", f.truth.q_alpha_pa_deg},
            {"heat_kw", f.truth.heat_flux_kw_m2},
            {"t_tps_k", f.truth.temp_tps_k},
            {"t_fin_k", f.truth.temp_grid_fin_k},
            {"heat_load_mj", f.truth.heat_load_mj_m2},
            {"sonic_boom", f.truth.sonic_boom_active},
            {"boom_pa", f.truth.sonic_boom_overpressure_pa},
            {"flex_mm", f.truth.flex_deflection_mm},
            {"flex_v", f.truth.flex_vel_mm_s},
            {"lox_kg", f.truth.lox_mass_kg},
            {"rp1_kg", f.truth.rp1_mass_kg},
            {"static_margin", f.truth.static_margin_m},
            {"srp_drag", f.truth.srp_drag_factor},
            {"g_load", f.truth.g_load},
            {"g_ax", f.truth.g_axial},
            {"g_lat", f.truth.g_lateral},
            {"slosh_m", vec2_json(f.truth.slosh_disp_m)},
            {"tilt_deg", tilt_angle_rad(f.truth.quat_lb) * kRad2Deg},
            {"agl", f.truth.altitude_agl_m},
            {"legs_contact", f.truth.legs_in_contact},
            {"leg_forces_kn", arr4_json(f.truth.leg_forces_n, 1e-3)},
            {"leg_stroke_m", arr4_json(f.truth.leg_stroke_m, 1.0)},
            {"leg_crush_pct", arr4_json(f.truth.leg_crush_pct, 1.0)},
            {"body_strike", f.truth.body_struck_ground},
            {"splashdown", f.truth.off_deck_splashdown},
            {"deck_heave", f.truth.deck_heave_m},
            {"deck_pitch_deg", f.truth.deck_pitch_rad * kRad2Deg},
            {"deck_roll_deg", f.truth.deck_roll_rad * kRad2Deg},
            {"dv_ideal", f.truth.dv_ideal_m_s},
            {"dv_grav", f.truth.dv_gravity_loss_m_s},
            {"dv_drag", f.truth.dv_drag_loss_m_s},
            {"dv_steer", f.truth.dv_steering_loss_m_s},
            {"dv_bp", f.truth.dv_backpressure_loss_m_s},
            {"ge_n", f.truth.ground_effect_force_n},
            {"recirc_kw", f.truth.recirc_heat_flux_kw_m2},
            {"fin_wake", arr4_json(f.truth.fin_wake_eff, 1.0)},
            {"ind_roll_nm", f.truth.aero_induced_roll_nm},
            {"tp_rpm", f.truth.turbopump_rpm_pct},
            {"p_ch_bar", f.truth.chamber_pressure_bar},
            {"p_tank_bar", f.truth.tank_pressure_bar},
            {"pogo_g", f.truth.pogo_accel_g},
            {"cavit", f.truth.cavitation_active},
            {"p_hyd_bar", f.truth.hyd_pressure_bar},
            {"fin_jam_mask", f.truth.grid_fin_jam_mask},
            {"geo_alt", f.truth.geodetic_alt_m},
            {"cor_a", f.truth.coriolis_accel_m_s2},
            {"plasma", f.truth.plasma_blackout},
            {"rad_plume", f.truth.radar_plume_noise_m},
            {"bus_drops", f.truth.bus_packet_drops}
        }},
        {"fsw", {
            {"mode", icd::flight_mode_name(f.fsw.mode)},
            {"guidance", icd::guidance_name(f.fsw.guidance_algo)},
            {"burn_profile", icd::burn_profile_name(f.fsw.burn_profile)},
            {"pos", vec3_json(f.fsw.pos_est_l)},
            {"vel", vec3_json(f.fsw.vel_est_l)},
            {"quat", quat_json(f.fsw.quat_est_lb)},
            {"quat_cmd", quat_json(f.fsw.quat_cmd_lb)},
            {"omega", vec3_json(f.fsw.omega_est_b)},
            {"a_dist", vec3_json(f.fsw.a_dist_est_l)},
            {"mass", f.fsw.mass_est_kg},
            {"pos_std", vec3_json(f.fsw.pos_std_l)},
            {"vel_std", vec3_json(f.fsw.vel_std_l)},
            {"att_std_deg", vec3_json(f.fsw.att_std_rad * kRad2Deg)},
            {"nis_gnss", f.fsw.nis_gnss},
            {"nis_radar", f.fsw.nis_radar},
            {"nis_trn", f.fsw.nis_trn},
            {"gnss_ok", f.fsw.gnss_healthy},
            {"radar_ok", f.fsw.radar_healthy},
            {"trn_locked", f.fsw.trn_locked},
            {"air_data_ok", f.fsw.air_data_valid},
            {"notch_on", f.fsw.notch_filter_active},
            {"wind_est", vec3_json(f.fsw.wind_est_l)},
            {"accel_cmd", vec3_json(f.fsw.accel_cmd_l)},
            {"gnss_rej", f.fsw.gnss_reject_count},
            {"radar_rej", f.fsw.radar_reject_count},
            {"pos_nees", f.fsw.pos_nees},
            {"vel_nees", f.fsw.vel_nees},
            {"att_nees", f.fsw.att_nees},
            {"gnss_valid", f.gnss_valid},
            {"radar_valid", f.radar_valid},
            {"ba_est", vec3_json(f.fsw.ba_est_b)},
            {"bg_est_deg_s", vec3_json(f.fsw.bg_est_b * kRad2Deg)},
            {"fdir", f.fsw.fdir_flags},
            {"offshore_abort", f.fsw.offshore_abort_active},
            {"att_err_deg", f.fsw.att_err_deg},
            {"tvc_sat", f.fsw.tvc_saturated},
            {"th_sat", f.fsw.throttle_saturated},
            {"t_go", f.fsw.t_go_s},
            {"solver_ms", f.fsw.solver_time_ms},
            {"lcvx_ok", f.fsw.lcvx_feasible},
            {"ecos_iter", f.fsw.ecos_iter},
            {"ecos_flag", f.fsw.ecos_exitflag},
            {"ecos_pres", f.fsw.ecos_pres},
            {"ecos_dres", f.fsw.ecos_dres},
            {"relax_gap", f.fsw.lcvx_relax_gap},
            {"eng_cmd_cnt", f.fsw.active_engine_count_cmd},
            {"imu_mask", f.fsw.imu_health_mask},
            {"tmr_diff", f.fsw.tmr_disagreement},
            {"scp_iter", f.fsw.scp_iters},
            {"scp_step", f.fsw.scp_step_norm},
            {"scp_drag", f.fsw.scp_drag_credit_m_s},
            {"ftcs_on", f.fsw.ftcs_active},
            {"fsw_jam_mask", f.fsw.detected_fin_jam_mask},
            {"eta_t_est", f.fsw.thrust_eff_est},
            {"cg_off_est", f.fsw.cg_offset_est_m}
        }},
        {"cmd", {
            {"ignition", f.cmd.engine_ignition},
            {"eng_mask", f.cmd.engine_cmd_mask},
            {"throttle", f.cmd.throttle},
            {"gimbal_y_deg", f.cmd.gimbal_y_rad * kRad2Deg},
            {"gimbal_z_deg", f.cmd.gimbal_z_rad * kRad2Deg},
            {"rcs", f.cmd.rcs_roll_cmd},
            {"rcs_pitch", f.cmd.rcs_pitch_cmd},
            {"rcs_yaw", f.cmd.rcs_yaw_cmd},
            {"grid_fins_deg", arr4_json(f.cmd.grid_fin_cmd_rad, kRad2Deg)},
            {"fold_gf", f.cmd.fold_grid_fins},
            {"deploy_legs", f.cmd.deploy_legs}
        }}
    };

    if (include_plan && !f.fsw.planned_path_l.empty()) {
        nlohmann::json path = nlohmann::json::array();
        for (const auto& pt : f.fsw.planned_path_l) {
            path.push_back(vec3_json(pt));
        }
        j["fsw"]["plan"] = std::move(path);
    }

    return j;
}

nlohmann::json flight_outcome_to_json(const icd::FlightOutcome& o) {
    return {
        {"success", o.success},
        {"failure_reason", o.failure_reason},
        {"failure_reasons", o.failure_reasons},
        {"flight_duration_s", o.flight_duration_s},
        {"touchdown_time_s", o.touchdown_time_s},
        {"pos_error_m", o.pos_error_m},
        {"landing_xy_m", {o.landing_xy_m.x(), o.landing_xy_m.y()}},
        {"vz_touchdown_m_s", o.vz_touchdown_m_s},
        {"vxy_touchdown_m_s", o.vxy_touchdown_m_s},
        {"tilt_touchdown_deg", o.tilt_touchdown_deg},
        {"max_tilt_after_contact_deg", o.max_tilt_after_contact_deg},
        {"omega_touchdown_deg_s", o.omega_touchdown_deg_s},
        {"propellant_remaining_kg", o.propellant_remaining_kg},
        {"propellant_used_kg", o.propellant_used_kg},
        {"rcs_prop_used_kg", o.rcs_prop_used_kg},
        {"max_q_pa", o.max_q_pa},
        {"max_q_alpha_pa_deg", o.max_q_alpha_pa_deg},
        {"max_heat_flux_kw_m2", o.max_heat_flux_kw_m2},
        {"max_g_load", o.max_g_load},
        {"peak_leg_force_n", o.peak_leg_force_n},
        {"max_leg_crush_pct", o.max_leg_crush_pct},
        {"dv_ideal_m_s", o.dv_ideal_m_s},
        {"dv_gravity_loss_m_s", o.dv_gravity_loss_m_s},
        {"dv_drag_loss_m_s", o.dv_drag_loss_m_s},
        {"dv_steering_loss_m_s", o.dv_steering_loss_m_s},
        {"dv_backpressure_loss_m_s", o.dv_backpressure_loss_m_s},
        {"max_temp_tps_k", o.max_temp_tps_k},
        {"max_temp_grid_fin_k", o.max_temp_grid_fin_k},
        {"total_heat_load_mj_m2", o.total_heat_load_mj_m2},
        {"max_flex_deflection_mm", o.max_flex_deflection_mm},
        {"sonic_boom_occurred", o.sonic_boom_occurred},
        {"trn_lock_pct", o.trn_lock_pct},
        {"eskf_rms_pos_err_m", o.eskf_rms_pos_err_m},
        {"eskf_rms_vel_err_m_s", o.eskf_rms_vel_err_m_s},
        {"eskf_rms_att_err_deg", o.eskf_rms_att_err_deg},
        {"mean_nees_pos", o.mean_nees_pos},
        {"tipped_over", o.tipped_over},
        {"body_struck_ground", o.body_struck_ground},
        {"off_deck_splashdown", o.off_deck_splashdown},
        {"offshore_divert_triggered", o.offshore_divert_triggered}
    };
}

} // namespace rocket::sil
