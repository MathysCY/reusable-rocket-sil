#include "aerodynamics.hpp"
#include <cmath>

namespace rocket::plant {

Aerodynamics::Aerodynamics(const icd::VehicleParams& params) : params_(params) {}

AeroOutput Aerodynamics::compute(const Vec3& vel_l,
                                 const Vec3& wind_l,
                                 const Quat& quat_lb,
                                 const Vec3& omega_b,
                                 double mass_kg,
                                 const AtmoState& atmo,
                                 const std::array<double, 4>& grid_fins_rad,
                                 double grid_fin_deploy,
                                 double thrust_mag_n,
                                 double leg_deploy,
                                 double altitude_nozzle_agl_m,
                                 int active_engine_count) const {
    AeroOutput out;
    const Vec3 v_rel_l = vel_l - wind_l;
    const double speed = v_rel_l.norm();
    out.dynamic_pressure_pa = 0.5 * atmo.density_kg_m3 * speed * speed;
    out.mach = speed / std::max(atmo.speed_of_sound_m_s, 1.0);

    const double z_cg = params_.cg_z_from_nozzle(mass_kg, leg_deploy);
    // Mach-dependent Center-of-Pressure travel (shifts ~1.4 m aft toward octaweb in supersonic flow)
    const double mach_cp_shift = 1.4 * clamp((out.mach - 0.85) / 1.2, 0.0, 1.0);
    const double cp_z_eff = params_.cp_z_m - mach_cp_shift;
    out.static_margin_m = cp_z_eff - z_cg;

    const Mat3 R_lb = quat_lb.toRotationMatrix();

    // =========================================================================
    // Phase 3A-1: Ground Effect & Exhaust Plume Recirculation (< 30 m AGL)
    //   Runs even at very low airspeed right at touchdown!
    // =========================================================================
    if (params_.enable_ground_effect && thrust_mag_n > 15000.0 &&
        altitude_nozzle_agl_m >= -1.0 && altitude_nozzle_agl_m < 30.0) {
        const double d_eff = std::max(params_.diameter_m, 1.5);
        const double h_noz = std::max(0.25, altitude_nozzle_agl_m);
        const double th_scale = clamp(thrust_mag_n / std::max(0.25 * params_.max_thrust_vac_n, 1.0), 0.0, 1.0);
        // Classic VTOL jet impingement decay scale ~1.45 * D (strongest below ~10 m AGL)
        const double g_ge = std::exp(-h_noz / (1.45 * d_eff)) * th_scale;

        const Vec3 zb_l = R_lb.col(2);
        const double cos_tilt = clamp(zb_l.z(), 0.2, 1.0);
        // Single-engine: mild wall-jet pressure cushion (+2.2% thrust);
        // Multi-engine (1-3-1): inter-jet fountain suckdown (-2.2% thrust) + tilt-coupled disturbance
        const double f_ge_z = (active_engine_count >= 3)
            ? (-0.022 * g_ge * thrust_mag_n * cos_tilt)
            : ( 0.022 * g_ge * thrust_mag_n * cos_tilt);
        out.ground_effect_force_n = f_ge_z;
        out.force_b.z() += f_ge_z;

        // Asymmetric impingement pressure under tilted Octaweb produces realistic subtle pitch/yaw disturbance
        const Vec3 g_dir_b = R_lb.transpose() * Vec3(0.0, 0.0, -1.0);
        const double ge_lat = 0.012 * g_ge * thrust_mag_n;
        const Vec3 f_ge_lat_b(ge_lat * g_dir_b.x(), ge_lat * g_dir_b.y(), 0.0);
        const Vec3 r_base_b(0.0, 0.0, -z_cg);
        out.torque_b += r_base_b.cross(f_ge_lat_b);

        // Reflected radiative + convective deck flame heat flux on Octaweb TPS [kW/m^2]
        // Radiative plume view-factor decays slower (~2.2*D) than wall-jet static pressure (~1.45*D)
        const double g_rad = std::exp(-h_noz / (2.2 * d_eff)) * th_scale;
        const double power_ratio = clamp(thrust_mag_n / std::max(params_.max_thrust_vac_n, 1.0), 0.0, 2.5);
        out.recirc_heat_flux_kw_m2 = 220.0 * g_rad * power_ratio;
    }

    if (speed < 1e-4 || atmo.density_kg_m3 < 1e-9) {
        return out;
    }

    const Vec3 v_b = R_lb.transpose() * v_rel_l;

    // Angle of attack & signed pitch/yaw incidence relative to axial flight direction
    const double v_perp_mag = std::hypot(v_b.x(), v_b.y());
    const double v_ax = std::max(std::abs(v_b.z()), 0.5);
    out.aoa_rad = std::atan2(v_perp_mag, std::abs(v_b.z()));
    out.alpha_deg = std::atan2(v_b.x(), v_ax) * kRad2Deg;
    out.beta_deg = std::atan2(v_b.y(), v_ax) * kRad2Deg;
    out.q_alpha_pa_deg = out.dynamic_pressure_pa * (out.aoa_rad * kRad2Deg);

    // Sutton-Graves convective stagnation heating [kW/m^2]
    //  1) Blunt octaweb base (R_eff ~ 0.5*D)
    //  2) Thin titanium grid-fin lattice leading edge (R_le ~ 0.028 m -> ~6.5x higher local flux!)
    const double r_eff = std::max(0.5 * params_.diameter_m, 0.5);
    constexpr double kSuttonGravesEarth = 1.7415e-4; // W / (m^2 * sqrt(kg/m^3 / m) * (m/s)^3)
    const double rho_v3 = std::sqrt(atmo.density_kg_m3) * speed * speed * speed;
    out.heat_flux_kw_m2 = 1e-3 * kSuttonGravesEarth * (rho_v3 / std::sqrt(r_eff));
    // Thin ~4.5 mm titanium waffle leading-edge radius produces intense localized re-entry heating
    constexpr double kFinEdgeRadiusM = 0.0045;
    out.fin_heat_flux_kw_m2 = 1e-3 * kSuttonGravesEarth * (rho_v3 / std::sqrt(kFinEdgeRadiusM));

    // Mach-dependent axial drag: subsonic baseline + transonic Mach 1.05 peak + supersonic wave-drag plateau
    const double transonic_bump = 0.55 * std::exp(-std::pow((out.mach - 1.05) / 0.25, 2));
    const double supersonic_plateau = (out.mach > 1.05)
        ? (0.42 * std::tanh((out.mach - 1.05) * 1.6) / (1.0 + 0.10 * (out.mach - 1.05)))
        : 0.0;
    double cd_axial = params_.cd_axial_base * (1.0 + transonic_bump + supersonic_plateau);
    // Deployed wide Falcon 9 A-frame landing legs act as aerodynamic drag brakes during terminal descent
    const double lp_drag = clamp(leg_deploy, 0.0, 1.0);
    cd_axial += 0.32 * lp_drag * lp_drag;

    // Supersonic Retropropulsion (SRP) aerodynamic shielding during Entry Burn:
    // Opposing exhaust plume pushes bow shock forward, reducing base pressure drag by up to ~65%!
    out.srp_drag_factor = 1.0;
    if (out.mach > 0.92 && thrust_mag_n > 50000.0 && out.dynamic_pressure_pa > 50.0 && v_b.z() < -20.0) {
        const double ct = thrust_mag_n / std::max(out.dynamic_pressure_pa * params_.ref_area_m2, 1.0);
        const double mach_blend = clamp((out.mach - 0.92) / 0.35, 0.0, 1.0);
        out.srp_drag_factor = 1.0 - mach_blend * clamp(0.62 * ct / (1.2 + ct), 0.0, 0.65);
        cd_axial *= out.srp_drag_factor;
    }

    // Smooth axial drag (opposes axial airspeed component)
    const double fz = -0.5 * atmo.density_kg_m3 * params_.ref_area_m2 * cd_axial * std::abs(v_b.z()) * v_b.z();

    // Lateral/normal force: slender-body normal force + crossflow cylinder drag
    const double side_area = params_.height_m * params_.diameter_m;
    const double cn_mach = params_.cn_alpha * (1.0 + 0.22 * std::exp(-std::pow((out.mach - 1.1) / 0.35, 2)));
    const double lat_coeff = cn_mach * params_.ref_area_m2 * std::abs(v_b.z())
                           + params_.cd_lateral * side_area * v_perp_mag;
    const double fx = -0.5 * atmo.density_kg_m3 * lat_coeff * v_b.x();
    const double fy = -0.5 * atmo.density_kg_m3 * lat_coeff * v_b.y();

    out.force_b += Vec3(fx, fy, fz);

    // Torque due to Mach-dependent center-of-pressure offset from instantaneous CG
    const Vec3 r_cp_b(0.0, 0.0, cp_z_eff - z_cg);
    out.torque_b += r_cp_b.cross(Vec3(fx, fy, fz));

    // =========================================================================
    // 4 Active Titanium Grid Fins (located near interstage at z = grid_fin_z_m)
    //   Models transonic cell-choking dip (M~1.05), supersonic Ackeret roll-off,
    //   and Phase 3A-2 leeward fuselage wake shadowing & induced roll coupling!
    // =========================================================================
    if (params_.has_grid_fins && grid_fin_deploy > 0.1 && out.dynamic_pressure_pa > 5.0) {
        const double flow_sign = (v_b.z() <= 0.0) ? 1.0 : -0.35; // Tail-first primary flow
        const double transonic_choke = 1.0 - 0.18 * std::exp(-std::pow((out.mach - 1.04) / 0.16, 2));
        const double supersonic_scale = (out.mach > 1.35)
            ? std::max(0.55, 1.0 / std::sqrt(1.0 + 0.45 * (out.mach * out.mach - 1.35 * 1.35)))
            : 1.0;
        const double q_fin = out.dynamic_pressure_pa * grid_fin_deploy * transonic_choke * supersonic_scale;
        const double fin_r = 0.5 * params_.diameter_m + 0.85; // Radial centroid of each fin
        const double z_fin = params_.grid_fin_z_m - z_cg;

        const std::array<Vec3, 4> fin_pos = {
            Vec3( fin_r,  0.0,   z_fin),
            Vec3(-fin_r,  0.0,   z_fin),
            Vec3( 0.0,    fin_r, z_fin),
            Vec3( 0.0,   -fin_r, z_fin)
        };
        const std::array<Vec2, 4> fin_dir = {
            Vec2( 1.0,  0.0),
            Vec2(-1.0,  0.0),
            Vec2( 0.0,  1.0),
            Vec2( 0.0, -1.0)
        };

        const Vec2 v_perp_hat = (v_perp_mag > 0.5)
            ? Vec2(v_b.x() / v_perp_mag, v_b.y() / v_perp_mag)
            : Vec2::Zero();
        const double sin_aoa = std::sin(out.aoa_rad);
        const double mach_wake_boost = (out.mach > 1.1) ? 1.25 : 1.0;

        double tau_roll_actual = 0.0;
        double tau_roll_sym = 0.0;
        double max_windward_heat_mult = 1.0;

        for (int i = 0; i < 4; ++i) {
            double eta_wake = 1.0;
            if (params_.enable_fin_wake_shadow && v_perp_mag > 0.5 && v_b.z() < -5.0) {
                // v_b is vehicle velocity relative to air -> +v_perp_hat is windward, -v_perp_hat is leeward shadow
                const double s_wind = fin_dir[i].x() * v_perp_hat.x() + fin_dir[i].y() * v_perp_hat.y();
                if (s_wind < 0.0) {
                    eta_wake = clamp(1.0 - 0.34 * sin_aoa * (-s_wind) * mach_wake_boost, 0.55, 1.0);
                } else {
                    eta_wake = clamp(1.0 + 0.14 * sin_aoa * s_wind, 1.0, 1.18);
                }
            }
            out.fin_wake_eff[i] = eta_wake;
            max_windward_heat_mult = std::max(max_windward_heat_mult, eta_wake);

            const double delta = clamp(grid_fins_rad[i], -params_.grid_fin_max_deflect_rad, params_.grid_fin_max_deflect_rad);
            const double f_norm_sym = flow_sign * q_fin * params_.grid_fin_area_m2 * params_.grid_fin_cl_alpha * std::sin(delta);
            const double f_norm = f_norm_sym * eta_wake;
            const double f_drag = q_fin * params_.grid_fin_area_m2 * (0.22 + 0.65 * std::sin(delta) * std::sin(delta)) * eta_wake;
            const double drag_z = (v_b.z() <= 0.0) ? f_drag : -f_drag;

            Vec3 f_fin_b = Vec3::Zero();
            Vec3 f_fin_sym_b = Vec3::Zero();
            if (i < 2) {
                // Fins on +X / -X produce lateral force along +Y
                f_fin_b = Vec3(0.0, f_norm, drag_z);
                f_fin_sym_b = Vec3(0.0, f_norm_sym, drag_z);
            } else {
                // Fins on +Y / -Y produce lateral force along +X
                f_fin_b = Vec3(f_norm, 0.0, drag_z);
                f_fin_sym_b = Vec3(f_norm_sym, 0.0, drag_z);
            }
            out.force_b += f_fin_b;
            const Vec3 tau_fin = fin_pos[i].cross(f_fin_b);
            out.torque_b += tau_fin;
            tau_roll_actual += tau_fin.z();
            tau_roll_sym += fin_pos[i].cross(f_fin_sym_b).z();
        }
        out.aero_induced_roll_nm = tau_roll_actual - tau_roll_sym;
        // Peak windward fin experiences slightly higher convective stagnation heating
        out.fin_heat_flux_kw_m2 *= max_windward_heat_mult;
    }

    // Aerodynamic rotational damping (pitch/yaw rates damped by cylinder length)
    const double damp_factor = 0.06 * out.dynamic_pressure_pa * side_area * params_.height_m
                             / std::max(speed, 10.0);
    out.torque_b.x() -= damp_factor * omega_b.x();
    out.torque_b.y() -= damp_factor * omega_b.y();
    out.torque_b.z() -= 0.02 * damp_factor * omega_b.z();

    return out;
}

} // namespace rocket::plant
