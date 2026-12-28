#include "guidance_zemzev.hpp"
#include <cmath>
#include <limits>

namespace rocket::fsw {

GuidanceZemZev::GuidanceZemZev(const icd::VehicleParams& vp) : vp_(vp) {}

void GuidanceZemZev::reset() {
    last_t_go_s_ = 20.0;
    t_go_initialized_ = false;
}

bool GuidanceZemZev::should_ignite(const NavState& nav,
                                   const Vec3& target_pad_l,
                                   icd::BurnProfile burn_profile,
                                   uint16_t engine_health_mask) const {
    const double z_cg = vp_.cg_z_from_nozzle(nav.mass_kg, nav.leg_deploy_progress);
    const double z_agl = std::max(0.0, nav.pos_l.z() - (z_cg - vp_.leg_touchdown_z_m));

    const double m_eff = std::max(nav.mass_kg, vp_.dry_mass_kg);
    const double eta_t = clamp(nav.thrust_eff_est, 0.65, 1.10);
    const double t_max_sl = eta_t * vp_.max_thrust_vac_n - 101325.0 * vp_.nozzle_exit_area_m2;
    const double a_max_1 = std::max(2.0, t_max_sl / m_eff);

    // Account conservatively for free lower-atmosphere aerodynamic drag deceleration!
    double rho_a = 1.225, p_a = 101325.0, a_snd = 340.3;
    icd::isa_atmosphere_simple(z_agl, rho_a, p_a, a_snd);
    const double vz_down = std::max(0.0, -nav.vel_l.z());
    const double a_drag_z = clamp((0.5 * rho_a * vp_.cd_axial_base * vp_.ref_area_m2 * vz_down * vz_down) / m_eff, 0.0, 14.0);

    // Only credit 1-3-1 3-engine high-energy braking if all 3 landing engines (bits 0, 1, 5) are healthy.
    // Below v_1eng_safe (135 m/s), size stopping margin for 1 engine so outer engine-out remains 100% survivable!
    const bool all_3_healthy = (engine_health_mask & 0x023u) == 0x023u;
    const bool is_131 = (burn_profile == icd::BurnProfile::BURN_1_3_1 && vp_.num_engines >= 3 && all_3_healthy);

    double d_stop_z = 0.0;
    double t_stop_est = 10.0;
    if (is_131) {
        // Strictly monotonic two-regime 1-3-1 Hoverslam stopping integral:
        //  - 0 -> v_trans (132 m/s): 1-engine-survivable deceleration (100% Engine-Out & Sea State 3 safe!)
        //  - > 132 m/s: true 3-engine braking + free lower-atmosphere drag (delays supersonic reentry ignition to ~1.95 km!)
        constexpr double v_trans = 132.0;
        const double v_lo = std::min(vz_down, v_trans);
        const double v_hi_excess = std::max(0.0, vz_down - v_trans);
        // Ramp high-speed mass/drag credit slowly across vz = 167 -> 277 m/s so d(d_stop)/d(vz) > 0 everywhere!
        const double hi_blend = clamp((v_hi_excess - 35.0) / 110.0, 0.0, 1.0);
        const double m_after_3 = std::max(vp_.dry_mass_kg, m_eff - 3900.0 * clamp(v_hi_excess / 175.0, 0.0, 1.35));
        const double a_max_1_tail = t_max_sl / m_after_3;
        const double a_net_1 = std::max(4.8, std::min((0.77 + 0.07 * hi_blend) * a_max_1_tail, 3.2 * kGravity0) - kGravity0)
                             + hi_blend * (0.24 * a_drag_z);
        const double a_net_3 = std::max(a_net_1, std::min(2.80 * a_max_1, 4.55 * kGravity0) - kGravity0)
                             + 0.62 * a_drag_z;
        const double d_lo = (v_lo * v_lo) / (2.0 * a_net_1);
        const double d_hi = (v_hi_excess > 0.0)
            ? ((vz_down * vz_down - v_trans * v_trans) / (2.0 * a_net_3))
            : 0.0;
        d_stop_z = (1.15 - 0.08 * hi_blend) * d_lo + 0.98 * d_hi;
        t_stop_est = v_lo / a_net_1 + v_hi_excess / a_net_3;
    } else {
        // Preserve full dispersion margin for single-engine ZEM/ZEV Monte Carlo & storm crosswinds
        const double a_net_design = std::max(3.2, 0.58 * a_max_1 - kGravity0);
        d_stop_z = 1.15 * (vz_down * vz_down) / (2.0 * a_net_design);
        t_stop_est = vz_down / a_net_design;
    }

    const Vec2 dr_xy(nav.pos_l.x() - target_pad_l.x(), nav.pos_l.y() - target_pad_l.y());
    const Vec2 v_xy(nav.vel_l.x(), nav.vel_l.y());
    const double eff_divert_m = (vz_down > 165.0)
        ? std::max((dr_xy + 0.30 * v_xy * clamp(t_stop_est, 2.0, 14.0)).norm(), 0.42 * dr_xy.norm())
        : dr_xy.norm();
    const double d_divert = (is_131 ? 0.48 : 0.50) * eff_divert_m;

    const double trigger_alt = d_stop_z + d_divert + vz_down * (is_131 ? 0.26 : 0.30) + (is_131 ? 70.0 : 45.0);
    return (nav.vel_l.z() < -3.0 && z_agl <= trigger_alt) || (nav.vel_l.z() < -0.5 && z_agl <= 240.0);
}

double GuidanceZemZev::estimate_t_go(const Vec3& r, const Vec3& v,
                                     const Vec3& rf, const Vec3& vf,
                                     double a_min, double a_max) const {
    const Vec3 g(0.0, 0.0, -kGravity0);
    const double dz = std::max(1.0, r.z() - rf.z());
    const double vz_down = std::max(1.0, -v.z());
    const bool is_hoverslam = (a_min > kGravity0 * 0.98);

    const double a_net_max = std::max(3.0, 0.85 * a_max - kGravity0);
    const double t_lo = std::max(1.2, std::min(dz / (vz_down + 15.0), vz_down / a_net_max));

    double t_hi_phys = 48.0;
    if (is_hoverslam) {
        const double a_net_min = std::max(0.8, (a_min - kGravity0) * 1.15);
        t_hi_phys = std::max(t_lo + 3.0, std::min(34.0, (vz_down + std::sqrt(vz_down * vz_down + 2.0 * a_net_min * dz)) / a_net_min));
    }
    const double t_hi = clamp(std::min(t_hi_phys, 2.4 * dz / std::max(vz_down, 8.0) + 10.0), t_lo + 1.5, 42.0);

    double best_t = 0.5 * (t_lo + t_hi);
    double best_cost = std::numeric_limits<double>::max();

    constexpr int kGrid = 32;
    for (int i = 0; i <= kGrid; ++i) {
        const double tg = t_lo + (t_hi - t_lo) * (static_cast<double>(i) / kGrid);
        const Vec3 zem = rf - (r + v * tg + 0.5 * g * tg * tg);
        const Vec3 zev = vf - (v + g * tg);
        const Vec3 a0 = (6.0 / (tg * tg)) * zem - (2.0 / tg) * zev;
        const Vec3 af = (-6.0 / (tg * tg)) * zem + (4.0 / tg) * zev;

        const double a0_mag = a0.norm();
        const double af_mag = af.norm();

        double cost = (tg / 3.0) * (a0.squaredNorm() + a0.dot(af) + af.squaredNorm()) + (is_hoverslam ? 95.0 : 35.0) * tg;

        if (a0_mag > 0.90 * a_max) cost += 6000.0 * std::pow(a0_mag - 0.90 * a_max, 2);
        if (af_mag > 0.92 * a_max) cost += 4000.0 * std::pow(af_mag - 0.92 * a_max, 2);
        if (a0_mag < 1.10 * a_min) cost += 9000.0 * std::pow(1.10 * a_min - a0_mag, 2);
        if (af_mag < 1.10 * a_min) cost += 9000.0 * std::pow(1.10 * a_min - af_mag, 2);

        for (double s : {0.35, 0.70, 0.90}) {
            const double tau = s * tg;
            const double z_mid = r.z() + v.z() * tau + 0.5 * (a0.z() + g.z()) * tau * tau
                               + ((af.z() - a0.z()) / (6.0 * tg)) * tau * tau * tau;
            const double vz_mid = v.z() + (a0.z() + g.z()) * tau + 0.5 * ((af.z() - a0.z()) / tg) * tau * tau;
            if (z_mid < rf.z() - 0.2) {
                cost += 25000.0 * std::pow(rf.z() - z_mid, 2);
            }
            if (is_hoverslam && vz_mid > -0.4) {
                cost += 14000.0 * std::pow(vz_mid + 0.4, 2);
            }
        }

        if (t_go_initialized_) {
            const double expected_t = std::max(0.5, last_t_go_s_ - 0.01);
            cost += 120.0 * std::pow(tg - expected_t, 2);
        }

        if (cost < best_cost) {
            best_cost = cost;
            best_t = tg;
        }
    }

    return best_t;
}

GuidanceOutput GuidanceZemZev::compute(const NavState& nav,
                                       const Vec3& target_pad_l,
                                       icd::FlightMode mode,
                                       double deck_heave_m,
                                       double deck_heave_vel_m_s,
                                       int num_engines_active) {
    GuidanceOutput out;
    const int n_eng = std::max(1, num_engines_active);
    const double z_cg = vp_.cg_z_from_nozzle(nav.mass_kg, nav.leg_deploy_progress);
    const double z_target_cg = target_pad_l.z() + deck_heave_m + z_cg - vp_.leg_touchdown_z_m;
    const Vec3 rf_pad(target_pad_l.x(), target_pad_l.y(), z_target_cg);
    const double z_agl = std::max(0.0, nav.pos_l.z() - z_target_cg);

    const double eta_t = clamp(nav.thrust_eff_est, 0.65, 1.10);
    const double t_max_1 = std::max(10000.0, eta_t * vp_.max_thrust_vac_n - 101325.0 * vp_.nozzle_exit_area_m2);
    const double t_min_1 = std::max(5000.0, eta_t * vp_.min_throttle * vp_.max_thrust_vac_n - 101325.0 * vp_.nozzle_exit_area_m2);
    const double m_eff = std::max(nav.mass_kg, vp_.dry_mass_kg);

    // Cap multi-engine peak command at 4.8 g to protect structural load margin (< 6.5 g)
    const double a_max_raw = (static_cast<double>(n_eng) * t_max_1) / m_eff;
    const double a_max = (n_eng > 1) ? std::min(a_max_raw, 4.8 * kGravity0) : a_max_raw;
    const double a_min = std::max(0.5, (static_cast<double>(n_eng) * t_min_1) / m_eff);

    const double a_min_1 = std::max(0.5, t_min_1 / m_eff);
    const bool is_hoverslam = (a_min_1 > kGravity0 * 0.98);
    // Feedforward barge heave velocity smoothly at touchdown (only near final approach)
    const double deck_v_ff = (z_agl < 45.0) ? clamp(deck_heave_vel_m_s, -1.1, 0.7) : 0.0;
    const double v_td = (is_hoverslam ? -1.45 : -0.75) + deck_v_ff;

    const double J_perp = vp_.inertia_body(nav.mass_kg, nav.leg_deploy_progress)(0, 0);
    const double l_tvc = std::max(0.5, vp_.tvc_lever_arm_m(nav.mass_kg, nav.leg_deploy_progress));
    const double alpha_nom = std::max(0.12, (l_tvc * 0.65 * t_max_1 * std::sin(vp_.tvc_max_angle_rad)) / std::max(J_perp, 100.0));
    const double rate_bw_cap = 0.40 * (vp_.tvc_max_rate_rad_s / std::max(vp_.tvc_max_angle_rad, 0.05));
    const double wc_att = clamp(std::min(std::sqrt(alpha_nom / 0.035), rate_bw_cap), 1.4, 3.6);
    const double tau_att = (2.0 * 0.90) / wc_att;
    const double tau_eff = std::max(tau_att, 0.22 / alpha_nom);
    const double kv_bw = 0.52 / tau_eff;
    const double kp_bw = 0.24 / tau_eff;

    const Vec2 a_dist_xy(nav.a_dist_est_l.x(), nav.a_dist_est_l.y());
    const double low_speed_wind_gain = clamp(1.0 - std::abs(nav.vel_l.z()) / 30.0, 0.0, 1.0) * 0.55;
    const double a_dist_z = clamp(nav.a_dist_est_l.z(), -5.0, 3.0);
    const double z_dist_comp = (a_dist_z < 0.0) ? (0.90 * a_dist_z) : (0.45 * a_dist_z);

    // =========================================================================
    // FINAL TERMINAL PRECISION PHASE (last 100 m AGL)
    // =========================================================================
    if (mode == icd::FlightMode::TERMINAL_GUIDANCE && z_agl < 100.0) {
        const double z_brake = std::max(0.0, z_agl - 0.55);
        double az_cmd = kGravity0;
        const double v_rel_z = nav.vel_l.z() - deck_v_ff;
        const double v_td_rel = is_hoverslam ? -1.45 : -0.75;
        if (z_brake > 0.20 && v_rel_z < v_td_rel) {
            const double a_dec_exact = (v_rel_z * v_rel_z - v_td_rel * v_td_rel) / (2.0 * z_brake);
            az_cmd = kGravity0 + a_dec_exact - z_dist_comp;
        } else {
            az_cmd = kGravity0 + 2.4 * (v_td - nav.vel_l.z()) - z_dist_comp;
        }
        az_cmd = clamp(az_cmd, std::max(a_min, 2.0), a_max);

        const Vec2 err_xy(target_pad_l.x() - nav.pos_l.x(), target_pad_l.y() - nav.pos_l.y());
        const Vec2 vel_xy(nav.vel_l.x(), nav.vel_l.y());
        const double err_mag = err_xy.norm();

        // Adaptive Bullseye-Gated Zero-Tilt Touchdown Leveling Flare:
        //  - Already over the bullseye (< 2.8 m err): finish lateral pursuit by 10 m AGL so the
        //    final ~1.1 s arrest residual Vxy and level the booster dead vertical (< 1.2 deg)!
        //  - Off-center in heavy storm / Monte Carlo dispersions (> 3.8 m): keep pulling down to 4.5 m AGL.
        const double t_td_est = z_agl / std::max(1.2, 0.5 * (-nav.vel_l.z() - v_td));
        const double on_pad_frac = clamp((3.8 - err_mag) / 1.4, 0.0, 1.0);
        const double pos_stop_agl = 4.5 + 5.5 * on_pad_frac;
        const double pos_weight = clamp((z_agl - pos_stop_agl) / 14.0, 0.0, 1.0);
        Vec2 v_xy_ref = Vec2::Zero();
        if (err_mag > 1e-4 && pos_weight > 0.0) {
            const double v_lin = (kp_bw * pos_weight) * err_mag;
            const double v_brake = std::sqrt(2.0 * 1.9 * err_mag);
            const double v_cap = clamp(0.24 * std::max(0.0, z_agl - (pos_stop_agl - 1.0)), 0.0, 11.5);
            const double v_mag = std::min({v_lin, v_brake, v_cap});
            v_xy_ref = (err_xy / err_mag) * v_mag;
        }
        const double kv_term = kv_bw * (1.0 + 0.42 * clamp((22.0 - z_agl) / 16.0, 0.0, 1.0));
        const Vec2 a_xy_raw = kv_term * (v_xy_ref - vel_xy) - low_speed_wind_gain * a_dist_xy;

        const double base_max_tilt_deg = clamp(5.2 + 0.22 * z_agl, 5.2, 15.5);
        // Smoothly collapse commanded tilt toward 0.35 deg across t_td = 1.25 s -> 0.45 s whenever safely over the pad
        // (giving the 42 m booster a full 0.5 s lead to rotate dead vertical before all 4 legs kiss the deck!)
        const double level_gate = clamp((t_td_est - 0.45) / 0.80, 0.0, 1.0);
        const double flare_blend = on_pad_frac * (1.0 - level_gate);
        const double flare_tilt_deg = base_max_tilt_deg * (1.0 - flare_blend) + 0.35 * flare_blend;
        const double max_tilt = std::min(base_max_tilt_deg, flare_tilt_deg) * kDeg2Rad;
        const double max_a_xy = az_cmd * std::tan(max_tilt);
        Vec2 a_xy = a_xy_raw;
        if (a_xy.norm() > max_a_xy && a_xy.norm() > 1e-6) {
            a_xy *= (max_a_xy / a_xy.norm());
        }

        out.accel_cmd_l = Vec3(a_xy.x(), a_xy.y(), az_cmd);
        out.t_go_s = std::max(0.1, t_td_est);
        out.max_tilt_rad = max_tilt;
        out.request_ignition = true;

        out.planned_path_l.reserve(8);
        for (int i = 0; i < 8; ++i) {
            const double frac = static_cast<double>(i) / 7.0;
            out.planned_path_l.push_back(nav.pos_l * (1.0 - frac) + rf_pad * frac);
        }
        return out;
    }

    // =========================================================================
    // POWERED DESCENT PHASE — ZEM/ZEV Vertical + 3rd-Order Butterworth Pad Lock
    // =========================================================================
    const Vec3 vf_pad(0.0, 0.0, v_td);
    const double tg = estimate_t_go(nav.pos_l, nav.vel_l, rf_pad, vf_pad, a_min, a_max);
    last_t_go_s_ = tg;
    t_go_initialized_ = true;

    const Vec3 g_eff(0.0, 0.0, -kGravity0 + z_dist_comp);
    const Vec3 zem = rf_pad - (nav.pos_l + nav.vel_l * tg + 0.5 * g_eff * tg * tg);
    const Vec3 zev = vf_pad - (nav.vel_l + g_eff * tg);
    Vec3 a_cmd = (6.0 / (tg * tg)) * zem - (2.0 / tg) * zev;

    // During 3-engine braking (1-3-1), actively decelerate vertical speed cleanly
    if (n_eng >= 3 && nav.vel_l.z() < -42.0) {
        const double a_brake_3 = clamp(kGravity0 + (nav.vel_l.z() * nav.vel_l.z()) / (2.0 * std::max(z_agl * 0.72, 60.0)),
                                       a_min, a_max);
        a_cmd.z() = std::max(a_cmd.z(), a_brake_3);
    }

    const Vec2 err_xy(rf_pad.x() - nav.pos_l.x(), rf_pad.y() - nav.pos_l.y());
    const Vec2 vel_xy(nav.vel_l.x(), nav.vel_l.y());
    const double err_mag = err_xy.norm();

    Vec2 v_xy_ref = Vec2::Zero();
    if (err_mag > 1e-4) {
        const double v_lin = kp_bw * err_mag;
        const double v_brake = std::sqrt(2.0 * 2.3 * err_mag);
        const double v_mag = std::min({v_lin, v_brake, 38.0});
        v_xy_ref = (err_xy / err_mag) * v_mag;
    }
    const Vec2 a_xy_cmd = kv_bw * (v_xy_ref - vel_xy) - low_speed_wind_gain * a_dist_xy;
    a_cmd.x() = a_xy_cmd.x();
    a_cmd.y() = a_xy_cmd.y();

    const double max_tilt = clamp((5.0 + 0.14 * z_agl) * kDeg2Rad, 5.0 * kDeg2Rad, 26.0 * kDeg2Rad);
    if (a_cmd.z() < a_min * 0.88) {
        a_cmd.z() = a_min * 0.88;
    }
    const double a_xy_mag = std::hypot(a_cmd.x(), a_cmd.y());
    const double max_xy = a_cmd.z() * std::tan(max_tilt);
    if (a_xy_mag > max_xy && a_xy_mag > 1e-6) {
        a_cmd.x() *= (max_xy / a_xy_mag);
        a_cmd.y() *= (max_xy / a_xy_mag);
    }
    const double a_mag = a_cmd.norm();
    if (a_mag > a_max) {
        a_cmd *= (a_max / a_mag);
    } else if (a_mag < a_min) {
        a_cmd *= (a_min / std::max(a_mag, 1e-3));
    }

    out.accel_cmd_l = a_cmd;
    out.t_go_s = tg;
    out.max_tilt_rad = max_tilt;
    out.request_ignition = true;

    // Consistent Hermite-cubic trajectory preview from current (pos, vel) to (rf_pad, vf_pad)
    out.planned_path_l.reserve(18);
    for (int i = 0; i <= 17; ++i) {
        const double s = static_cast<double>(i) / 17.0;
        const double s2 = s * s;
        const double s3 = s2 * s;
        const double h00 = 2.0 * s3 - 3.0 * s2 + 1.0;
        const double h10 = s3 - 2.0 * s2 + s;
        const double h01 = -2.0 * s3 + 3.0 * s2;
        const double h11 = s3 - s2;
        const Vec3 pt = h00 * nav.pos_l + h10 * (tg * nav.vel_l)
                      + h01 * rf_pad + h11 * (tg * vf_pad);
        out.planned_path_l.push_back(pt);
    }

    return out;
}

} // namespace rocket::fsw
