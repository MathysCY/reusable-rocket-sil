#include "config_loader.hpp"
#include <fstream>
#include <stdexcept>

namespace rocket::sil {

namespace {
Vec3 parse_vec3(const nlohmann::json& j, const Vec3& def) {
    if (!j.is_array() || j.size() != 3) return def;
    return Vec3(j[0].get<double>(), j[1].get<double>(), j[2].get<double>());
}

nlohmann::json vec3_json(const Vec3& v) {
    return nlohmann::json::array({v.x(), v.y(), v.z()});
}

nlohmann::json quat_json(const Quat& q) {
    return nlohmann::json::array({q.w(), q.x(), q.y(), q.z()});
}
} // namespace

ScenarioConfig make_default_orbital_scenario() {
    ScenarioConfig sc;
    sc.vehicle = icd::VehicleParams{};
    sc.vehicle.initial_propellant_kg = 7500.0;
    sc.vehicle.min_throttle = 0.45;
    sc.initial_conditions = icd::InitialConditions{};
    sc.wind = icd::WindConfig{};
    sc.sensors = icd::SensorConfig{};
    return sc;
}

ScenarioConfig make_default_hopper_scenario() {
    ScenarioConfig sc;
    auto& v = sc.vehicle;
    v.name = "hopper_vtvl";
    v.dry_mass_kg = 4500.0;
    v.initial_propellant_kg = 3200.0;
    v.height_m = 18.0;
    v.diameter_m = 2.0;
    v.cg_dry_z_m = 7.2;
    v.cg_prop_full_z_m = 5.0;
    v.cg_prop_empty_z_m = 1.8;
    v.cp_z_m = 8.0;
    v.imu_z_m = 13.5;
    v.nozzle_exit_area_m2 = 0.14;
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
    v.leg_span_radius_m = 3.2;
    v.leg_touchdown_z_m = -0.8;
    v.leg_stiffness_n_m = 420000.0;
    v.leg_damping_n_s_m = 65000.0;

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

    if (j.contains("vehicle")) {
        const auto& v = j["vehicle"];
        auto& p = sc.vehicle;
        p.name = v.value("name", p.name);
        p.dry_mass_kg = v.value("dry_mass_kg", p.dry_mass_kg);
        p.initial_propellant_kg = v.value("initial_propellant_kg", p.initial_propellant_kg);
        p.height_m = v.value("height_m", p.height_m);
        p.diameter_m = v.value("diameter_m", p.diameter_m);
        p.cg_dry_z_m = v.value("cg_dry_z_m", p.cg_dry_z_m);
        p.cg_prop_full_z_m = v.value("cg_prop_full_z_m", p.cg_prop_full_z_m);
        p.cg_prop_empty_z_m = v.value("cg_prop_empty_z_m", p.cg_prop_empty_z_m);
        p.cp_z_m = v.value("cp_z_m", p.cp_z_m);
        p.imu_z_m = v.value("imu_z_m", p.imu_z_m);
        p.nozzle_exit_area_m2 = v.value("nozzle_exit_area_m2", p.nozzle_exit_area_m2);
        p.max_thrust_vac_n = v.value("max_thrust_vac_n", p.max_thrust_vac_n);
        p.min_throttle = v.value("min_throttle", p.min_throttle);
        p.isp_vac_s = v.value("isp_vac_s", p.isp_vac_s);
        p.isp_sl_s = v.value("isp_sl_s", p.isp_sl_s);
        p.engine_tau_s = v.value("engine_tau_s", p.engine_tau_s);
        if (v.contains("tvc_max_angle_deg")) p.tvc_max_angle_rad = v["tvc_max_angle_deg"].get<double>() * kDeg2Rad;
        if (v.contains("tvc_max_rate_deg_s")) p.tvc_max_rate_rad_s = v["tvc_max_rate_deg_s"].get<double>() * kDeg2Rad;
        p.tvc_omega_n_rad_s = v.value("tvc_omega_n_rad_s", p.tvc_omega_n_rad_s);
        p.tvc_zeta = v.value("tvc_zeta", p.tvc_zeta);
        p.rcs_max_torque_nm = v.value("rcs_max_torque_nm", p.rcs_max_torque_nm);
        p.rcs_tau_s = v.value("rcs_tau_s", p.rcs_tau_s);
        p.ref_area_m2 = v.value("ref_area_m2", p.ref_area_m2);
        p.cd_axial_base = v.value("cd_axial_base", p.cd_axial_base);
        p.cn_alpha = v.value("cn_alpha", p.cn_alpha);
        p.cd_lateral = v.value("cd_lateral", p.cd_lateral);
        p.leg_span_radius_m = v.value("leg_span_radius_m", p.leg_span_radius_m);
        p.leg_touchdown_z_m = v.value("leg_touchdown_z_m", p.leg_touchdown_z_m);
        p.leg_stiffness_n_m = v.value("leg_stiffness_n_m", p.leg_stiffness_n_m);
        p.leg_damping_n_s_m = v.value("leg_damping_n_s_m", p.leg_damping_n_s_m);
        p.ground_friction_mu = v.value("ground_friction_mu", p.ground_friction_mu);
    }

    if (j.contains("initial_conditions")) {
        const auto& c = j["initial_conditions"];
        auto& ic = sc.initial_conditions;
        if (c.contains("pos_l")) ic.pos_l = parse_vec3(c["pos_l"], ic.pos_l);
        if (c.contains("vel_l")) ic.vel_l = parse_vec3(c["vel_l"], ic.vel_l);
        if (c.contains("rpy_deg")) ic.rpy_deg = parse_vec3(c["rpy_deg"], ic.rpy_deg);
        if (c.contains("omega_deg_s")) ic.omega_deg_s = parse_vec3(c["omega_deg_s"], ic.omega_deg_s);
        ic.start_as_hop = c.value("start_as_hop", ic.start_as_hop);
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
        cfg.mag_rate_hz = s.value("mag_rate_hz", cfg.mag_rate_hz);
        cfg.mag_noise_std = s.value("mag_noise_std", cfg.mag_noise_std);
    }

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
        {"height_m", v.height_m},
        {"diameter_m", v.diameter_m},
        {"leg_span_radius_m", v.leg_span_radius_m},
        {"leg_touchdown_z_m", v.leg_touchdown_z_m},
        {"max_thrust_vac_n", v.max_thrust_vac_n},
        {"min_throttle", v.min_throttle},
        {"isp_vac_s", v.isp_vac_s},
        {"isp_sl_s", v.isp_sl_s}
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
            {"thrust_n", f.truth.actual_thrust_n},
            {"throttle", f.truth.actual_throttle},
            {"gimbal_y_deg", f.truth.actual_gimbal_y_rad * kRad2Deg},
            {"gimbal_z_deg", f.truth.actual_gimbal_z_rad * kRad2Deg},
            {"rcs_nm", f.truth.actual_rcs_torque_nm},
            {"legs", f.truth.leg_deploy_progress},
            {"wind", vec3_json(f.truth.wind_l)},
            {"f_thrust", vec3_json(f.truth.force_thrust_l)},
            {"f_aero", vec3_json(f.truth.force_aero_l)},
            {"f_contact_n", f.truth.force_contact_l.norm()},
            {"q_pa", f.truth.dynamic_pressure_pa},
            {"mach", f.truth.mach},
            {"aoa_deg", f.truth.aoa_rad * kRad2Deg},
            {"g_load", f.truth.g_load},
            {"tilt_deg", tilt_angle_rad(f.truth.quat_lb) * kRad2Deg},
            {"agl", f.truth.altitude_agl_m},
            {"legs_contact", f.truth.legs_in_contact}
        }},
        {"fsw", {
            {"mode", icd::flight_mode_name(f.fsw.mode)},
            {"guidance", icd::guidance_name(f.fsw.guidance_algo)},
            {"pos", vec3_json(f.fsw.pos_est_l)},
            {"vel", vec3_json(f.fsw.vel_est_l)},
            {"quat", quat_json(f.fsw.quat_est_lb)},
            {"mass", f.fsw.mass_est_kg},
            {"pos_std", vec3_json(f.fsw.pos_std_l)},
            {"vel_std", vec3_json(f.fsw.vel_std_l)},
            {"att_std_deg", vec3_json(f.fsw.att_std_rad * kRad2Deg)},
            {"nis_gnss", f.fsw.nis_gnss},
            {"nis_radar", f.fsw.nis_radar},
            {"gnss_ok", f.fsw.gnss_healthy},
            {"gnss_valid", f.gnss_valid},
            {"radar_valid", f.radar_valid},
            {"ba_est", vec3_json(f.fsw.ba_est_b)},
            {"bg_est_deg_s", vec3_json(f.fsw.bg_est_b * kRad2Deg)},
            {"fdir", f.fsw.fdir_flags},
            {"t_go", f.fsw.t_go_s},
            {"solver_ms", f.fsw.solver_time_ms},
            {"lcvx_ok", f.fsw.lcvx_feasible}
        }},
        {"cmd", {
            {"ignition", f.cmd.engine_ignition},
            {"throttle", f.cmd.throttle},
            {"gimbal_y_deg", f.cmd.gimbal_y_rad * kRad2Deg},
            {"gimbal_z_deg", f.cmd.gimbal_z_rad * kRad2Deg},
            {"rcs", f.cmd.rcs_roll_cmd},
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
        {"max_q_pa", o.max_q_pa},
        {"max_g_load", o.max_g_load},
        {"eskf_rms_pos_err_m", o.eskf_rms_pos_err_m},
        {"eskf_rms_vel_err_m_s", o.eskf_rms_vel_err_m_s},
        {"eskf_rms_att_err_deg", o.eskf_rms_att_err_deg},
        {"mean_nees_pos", o.mean_nees_pos},
        {"tipped_over", o.tipped_over}
    };
}

} // namespace rocket::sil
