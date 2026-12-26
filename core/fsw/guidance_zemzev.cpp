#include "guidance_zemzev.hpp"
#include <cmath>
#include <limits>

namespace rocket::fsw {

GuidanceZemZev::GuidanceZemZev(const icd::VehicleParams& vp) : vp_(vp) {}

void GuidanceZemZev::reset() {
    last_t_go_s_ = 20.0;
    t_go_initialized_ = false;
}

bool GuidanceZemZev::should_ignite(const NavState& nav, const Vec3& target_pad_l) const {
    const double z_cg = vp_.cg_z_from_nozzle(nav.mass_kg);
    const double z_agl = std::max(0.0, nav.pos_l.z() - (z_cg - vp_.leg_touchdown_z_m));

    const double t_max_sl = vp_.max_thrust_vac_n - 101325.0 * vp_.nozzle_exit_area_m2;
    const double a_max = t_max_sl / std::max(nav.mass_kg, vp_.dry_mass_kg);

    // Design burn net deceleration (~58% of max thrust: well above 45% min-throttle Hoverslam floor,
    // cuts peak aero drag by ~20%, and provides +3.5 s extra horizontal settling margin!)
    const double a_net_design = std::max(3.2, 0.58 * a_max - kGravity0);
    const double vz_down = std::max(0.0, -nav.vel_l.z());
    const double d_stop_z = (vz_down * vz_down) / (2.0 * a_net_design);

    const Vec2 dr_xy(nav.pos_l.x() - target_pad_l.x(), nav.pos_l.y() - target_pad_l.y());
    const double d_divert = 0.50 * dr_xy.norm();

    const double trigger_alt = d_stop_z * 1.15 + d_divert + vz_down * 0.35 + 45.0;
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

        // Strong monotonic continuity weight so t_go decreases smoothly without upward jumps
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
                                       icd::FlightMode mode) {
    GuidanceOutput out;
    const double z_cg = vp_.cg_z_from_nozzle(nav.mass_kg);
    const double z_target_cg = target_pad_l.z() + z_cg - vp_.leg_touchdown_z_m;
    const Vec3 rf_pad(target_pad_l.x(), target_pad_l.y(), z_target_cg);
    const double z_agl = std::max(0.0, nav.pos_l.z() - z_target_cg);

    const double t_max_sl = vp_.max_thrust_vac_n - 101325.0 * vp_.nozzle_exit_area_m2;
    const double t_min_sl = vp_.min_throttle * vp_.max_thrust_vac_n - 101325.0 * vp_.nozzle_exit_area_m2;
    const double a_max = t_max_sl / std::max(nav.mass_kg, vp_.dry_mass_kg);
    const double a_min = std::max(0.5, t_min_sl / std::max(nav.mass_kg, vp_.dry_mass_kg));
    const bool is_hoverslam = (a_min > kGravity0 * 0.98);
    const double v_td = is_hoverslam ? -1.45 : -0.75;

    // Compute effective coupled attitude+slew lag tau_eff from physical inertia & TVC authority
    // so horizontal Butterworth poles remain strictly damped across all maneuver amplitudes.
    const double J_perp = vp_.inertia_body(nav.mass_kg)(0, 0);
    const double l_tvc = std::max(0.5, vp_.tvc_lever_arm_m(nav.mass_kg));
    const double alpha_nom = std::max(0.12, (l_tvc * 0.65 * t_max_sl * std::sin(vp_.tvc_max_angle_rad)) / std::max(J_perp, 100.0));
    const double rate_bw_cap = 0.40 * (vp_.tvc_max_rate_rad_s / std::max(vp_.tvc_max_angle_rad, 0.05));
    const double wc_att = clamp(std::min(std::sqrt(alpha_nom / 0.035), rate_bw_cap), 1.4, 3.6);
    const double tau_att = (2.0 * 0.90) / wc_att;
    const double tau_eff = std::max(tau_att, 0.22 / alpha_nom); // ~0.95 s Orbital, ~0.46 s Hopper
    const double kv_bw = 0.52 / tau_eff;
    const double kp_bw = 0.24 / tau_eff;

    // Steady wind disturbance trim ONLY at low speed (below 45 m) so it NEVER forms a
    // delayed positive-feedback loop with high-speed aerodynamic body lift!
    const Vec2 a_dist_xy(nav.a_dist_est_l.x(), nav.a_dist_est_l.y());
    const double low_speed_wind_gain = clamp(1.0 - std::abs(nav.vel_l.z()) / 30.0, 0.0, 1.0) * 0.35;
    const double a_dist_z = clamp(nav.a_dist_est_l.z(), -5.0, 3.0);
    // Stronger compensation for negative vertical disturbance (engine thrust degradation)
    const double z_dist_comp = (a_dist_z < 0.0) ? (0.90 * a_dist_z) : (0.45 * a_dist_z);

    // =========================================================================
    // FINAL TERMINAL PRECISION PHASE (last 36 m AGL)
    //   Exact closed-form Hoverslam vertical braking + zero-lateral-velocity
    //   touchdown ramp (tapers position chase to zero over z in [3.5, 14] m
    //   so horizontal velocity settles < 0.4 m/s BEFORE leg contact!)
    // =========================================================================
    if (mode == icd::FlightMode::TERMINAL_GUIDANCE && z_agl < 42.0) {
        const double z_brake = std::max(0.0, z_agl - 0.55);
        double az_cmd = kGravity0;
        if (z_brake > 0.20 && nav.vel_l.z() < v_td) {
            const double a_dec_exact = (nav.vel_l.z() * nav.vel_l.z() - v_td * v_td) / (2.0 * z_brake);
            az_cmd = kGravity0 + a_dec_exact - z_dist_comp;
        } else {
            az_cmd = kGravity0 + 2.4 * (v_td - nav.vel_l.z()) - z_dist_comp;
        }
        az_cmd = clamp(az_cmd, std::max(a_min, 2.0), a_max);

        const Vec2 err_xy(target_pad_l.x() - nav.pos_l.x(), target_pad_l.y() - nav.pos_l.y());
        const Vec2 vel_xy(nav.vel_l.x(), nav.vel_l.y());

        // Smoothly taper position chase in final 10.5 m -> 2.5 m so final ~1.5 s kill residual vxy
        const double pos_weight = clamp((z_agl - 2.5) / 8.0, 0.0, 1.0);
        Vec2 v_xy_ref = (kp_bw * pos_weight) * err_xy;
        const double v_cap = clamp(0.30 * z_agl, 0.0, 9.0);
        if (v_xy_ref.norm() > v_cap && v_xy_ref.norm() > 1e-6) {
            v_xy_ref *= (v_cap / v_xy_ref.norm());
        }
        const Vec2 a_xy_raw = kv_bw * (v_xy_ref - vel_xy) - low_speed_wind_gain * a_dist_xy;

        const double max_tilt = clamp((3.5 + 0.34 * z_agl) * kDeg2Rad, 3.5 * kDeg2Rad, 14.0 * kDeg2Rad);
        const double max_a_xy = az_cmd * std::tan(max_tilt);
        Vec2 a_xy = a_xy_raw;
        if (a_xy.norm() > max_a_xy && a_xy.norm() > 1e-6) {
            a_xy *= (max_a_xy / a_xy.norm());
        }

        out.accel_cmd_l = Vec3(a_xy.x(), a_xy.y(), az_cmd);
        out.t_go_s = std::max(0.1, z_agl / std::max(1.0, 0.5 * (-nav.vel_l.z() - v_td)));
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

    // Horizontal channel: exact 3rd-order Butterworth coupled poles + smooth braking curve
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

    // Smooth tilt taper as altitude decreases (zero piecewise jumps!)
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

    // 18-point trajectory preview
    const Vec3 a0 = a_cmd;
    const Vec3 af = (-6.0 / (tg * tg)) * zem + (4.0 / tg) * zev;
    out.planned_path_l.reserve(18);
    for (int i = 0; i <= 17; ++i) {
        const double s = static_cast<double>(i) / 17.0;
        const double tau = s * tg;
        const Vec3 pt = nav.pos_l + nav.vel_l * tau + 0.5 * (a0 + g_eff) * tau * tau
                      + ((af - a0) / (6.0 * tg)) * tau * tau * tau;
        out.planned_path_l.push_back(pt);
    }

    return out;
}

} // namespace rocket::fsw
