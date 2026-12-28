#include "flight_computer.hpp"
#include <cmath>

namespace rocket::fsw {

namespace {
int count_bits16(uint16_t mask) {
    int c = 0;
    while (mask) {
        c += (mask & 1u);
        mask >>= 1;
    }
    return c;
}

struct CoastPrediction {
    Vec2 miss_xy = Vec2::Zero();   // Predicted horizontal miss at pad/burn-gate [m]
    double t_to_gate_s = 10.0;     // Time remaining to gate [s]
    Vec2 v_gate_xy = Vec2::Zero(); // Predicted horizontal velocity at gate [m/s]
    double vz_gate = -100.0;       // Predicted vertical speed at gate [m/s]
};

/// Fast online 3-DoF ballistic + Mach-drag + wind predictor down to landing-burn gate (< 4 us)
CoastPrediction predict_ballistic_to_gate(const Vec3& pos_l,
                                          const Vec3& vel_l,
                                          const Vec3& wind_est_l,
                                          double mass_kg,
                                          const icd::VehicleParams& vp,
                                          const Vec3& target_pad_l,
                                          double z_gate_agl,
                                          double z_cg) {
    CoastPrediction out;
    Vec3 p = pos_l;
    Vec3 v = vel_l;
    const double z_stop = target_pad_l.z() + z_cg - vp.leg_touchdown_z_m + std::max(0.0, z_gate_agl);
    if (p.z() - z_stop <= 1.0) {
        out.miss_xy = Vec2(p.x() - target_pad_l.x(), p.y() - target_pad_l.y());
        out.t_to_gate_s = 0.5;
        out.v_gate_xy = Vec2(v.x(), v.y());
        out.vz_gate = v.z();
        return out;
    }

    const double m = std::max(mass_kg, vp.dry_mass_kg);
    const double area = vp.ref_area_m2;
    const double alt_start = std::max(100.0, pos_l.z() - z_cg);
    double t_acc = 0.0;

    for (int step = 0; step < 32; ++step) {
        const double dz_rem = p.z() - z_stop;
        if (dz_rem <= 0.5 || t_acc > 95.0) break;
        const double vz_dn = std::max(18.0, -v.z());
        const double h_step = clamp(dz_rem / (vz_dn * std::max(1, 22 - step)), 0.15, 2.2);

        const double alt = std::max(0.0, p.z() - z_cg);
        double rho = 1.225, p_atm = 101325.0, a_snd = 340.3;
        icd::isa_atmosphere_simple(alt, rho, p_atm, a_snd);

        // Attenuate high-altitude jet-stream wind estimate down toward surface boundary layer
        const double wind_scale = clamp((alt + 1800.0) / (alt_start + 1800.0), 0.35, 1.0);
        const Vec3 v_rel = v - wind_est_l * wind_scale;
        const double spd = std::max(v_rel.norm(), 1.0);
        const double mach = spd / std::max(a_snd, 1.0);
        const double transonic = 0.55 * std::exp(-std::pow((mach - 1.05) / 0.25, 2));
        const double supersonic = (mach > 1.05)
            ? (0.42 * std::tanh((mach - 1.05) * 1.6) / (1.0 + 0.10 * (mach - 1.05)))
            : 0.0;
        const double cd_ax = vp.cd_axial_base * (1.0 + transonic + supersonic);
        const double fin_cd_area = vp.has_grid_fins ? (4.0 * 0.22 * vp.grid_fin_area_m2) : 0.0;

        const double f_drag = 0.5 * rho * (area * cd_ax + fin_cd_area) * spd * spd;
        Vec3 a = -(f_drag / (m * spd)) * v_rel;
        a.z() -= kGravity0;

        const Vec3 v_next = v + a * h_step;
        const Vec3 p_next = p + 0.5 * (v + v_next) * h_step;
        if (p_next.z() <= z_stop && p.z() > z_stop) {
            const double frac = clamp((p.z() - z_stop) / std::max(p.z() - p_next.z(), 1e-3), 0.0, 1.0);
            p = p + (p_next - p) * frac;
            v = v + (v_next - v) * frac;
            t_acc += h_step * frac;
            break;
        }
        p = p_next;
        v = v_next;
        t_acc += h_step;
    }

    // Account for reduced horizontal drift during sharp vertical 1-3-1 Hoverslam (~26% of residual v_gate_xy)
    const double t_burn_est = clamp(z_gate_agl / std::max(60.0, 0.65 * std::abs(v.z())), 0.0, 12.0);
    const Vec2 pred_xy(p.x() + 0.26 * v.x() * t_burn_est, p.y() + 0.26 * v.y() * t_burn_est);
    out.miss_xy = pred_xy - Vec2(target_pad_l.x(), target_pad_l.y());
    out.t_to_gate_s = std::max(1.0, t_acc);
    out.v_gate_xy = Vec2(v.x(), v.y());
    out.vz_gate = v.z();
    return out;
}

/// Exo-atmospheric WGS-84 + Coriolis + 7-layer atmosphere ballistic IIP predictor for RTLS Boostback (< 10 us)
Vec2 predict_rtls_iip_error(const Vec3& pos_l,
                            const Vec3& vel_l,
                            double mass_kg,
                            const icd::VehicleParams& vp,
                            const Vec3& target_pad_l) {
    Vec3 p = pos_l;
    Vec3 v = vel_l;
    const double m = std::max(mass_kg, vp.dry_mass_kg);
    constexpr double kWgs84A = 6378137.0;
    constexpr double kOmegaE = 7.2921150e-5;
    const double lat = vp.launch_latitude_deg * kDeg2Rad;
    const Vec3 omega_e_l(0.0, kOmegaE * std::cos(lat), kOmegaE * std::sin(lat));
    const double z_stop = 2200.0; // Predict down to landing-burn gate (includes atmospheric drag deceleration!)

    for (int step = 0; step < 90; ++step) {
        if (v.z() < 0.0 && p.z() <= z_stop) break;
        const double h_step = (p.z() > 28000.0) ? 2.5 : 1.0;

        // Spherical gravity + Coriolis (matches Plant WGS-84!)
        Vec3 a(0.0, 0.0, -kGravity0);
        if (vp.enable_spherical_earth) {
            const Vec3 r_geo(p.x(), p.y(), kWgs84A + p.z());
            const double rn = std::max(r_geo.norm(), 1.0);
            const double inv_r = kWgs84A / rn;
            a = -(kGravity0 * inv_r * inv_r / rn) * r_geo - 2.0 * omega_e_l.cross(v);
        }

        const double alt = std::max(0.0, p.z());
        double rho = 0.0, p_atm = 0.0, a_snd = 300.0;
        icd::isa_atmosphere_simple(alt, rho, p_atm, a_snd);
        const double spd = v.norm();
        if (rho > 1e-6 && spd > 5.0) {
            const double mach = spd / std::max(a_snd, 1.0);
            const double cd = vp.cd_axial_base * (1.0 + (mach > 1.05 ? 0.35 : 0.0));
            const double a_drag = (0.5 * rho * vp.ref_area_m2 * cd * spd * spd) / m;
            a -= (a_drag / spd) * v;
        }

        const Vec3 v_next = v + a * h_step;
        const Vec3 p_next = p + 0.5 * (v + v_next) * h_step;
        if (v_next.z() < 0.0 && p_next.z() <= z_stop && p.z() > z_stop) {
            const double frac = clamp((p.z() - z_stop) / std::max(p.z() - p_next.z(), 1e-3), 0.0, 1.0);
            p = p + (p_next - p) * frac;
            break;
        }
        p = p_next;
        v = v_next;
    }
    return Vec2(p.x() - target_pad_l.x(), p.y() - target_pad_l.y());
}
} // namespace

FlightComputer::FlightComputer(const icd::VehicleParams& nominal_vehicle,
                               const icd::SensorConfig& sensor_cfg,
                               icd::GuidanceAlgorithm guidance_algo,
                               icd::BurnProfile burn_profile)
    : vp_(nominal_vehicle),
      guidance_algo_(guidance_algo),
      burn_profile_(burn_profile),
      nav_(nominal_vehicle, sensor_cfg),
      zemzev_(nominal_vehicle),
      lcvx_(nominal_vehicle),
      ctrl_(nominal_vehicle),
      fsm_(nominal_vehicle) {}

void FlightComputer::initialize(const Vec3& init_pos_est_l,
                                const Vec3& init_vel_est_l,
                                const Quat& init_quat_est_lb,
                                const Vec3& target_pad_l,
                                bool start_as_hop,
                                double hop_apogee_m,
                                bool tight_nav_init,
                                bool offshore_abort_enabled,
                                bool start_from_meco) {
    target_pad_l_ = target_pad_l;
    effective_target_l_ = target_pad_l;
    prev_offshore_abort_ = false;
    const double init_mass = vp_.dry_mass_kg + vp_.initial_propellant_kg;
    voter_.reset();
    nav_.initialize(init_pos_est_l, init_vel_est_l, init_quat_est_lb, init_mass, tight_nav_init);
    zemzev_.reset();
    lcvx_.reset();
    ctrl_.reset();
    fsm_.initialize(start_as_hop, hop_apogee_m, burn_profile_, offshore_abort_enabled, start_from_meco);
    last_cmd_ = icd::ActuatorCommand{};
    last_guid_ = GuidanceOutput{};
    last_ctrl_ = ControlOutput{};
}

void FlightComputer::set_guidance_algorithm(icd::GuidanceAlgorithm algo) {
    if (guidance_algo_ != algo) {
        guidance_algo_ = algo;
        lcvx_.reset();
    }
}

void FlightComputer::set_burn_profile(icd::BurnProfile profile) {
    if (burn_profile_ != profile) {
        burn_profile_ = profile;
        lcvx_.reset();
    }
}

void FlightComputer::set_target_pad(const Vec3& target_pad_l) {
    target_pad_l_ = target_pad_l;
    if (!fsm_.offshore_abort_active()) {
        effective_target_l_ = target_pad_l;
    }
    lcvx_.reset();
}

icd::ActuatorCommand FlightComputer::step(double dt, const icd::SensorPacket& pkt) {
    // 1. TMR 3-STRING IMU MEDIAN VOTER + NAVIGATION ESKF
    const icd::ImuMeasurement imu_voted = voter_.vote(pkt);
    nav_.predict(dt, imu_voted, last_cmd_, pkt.engine_health_mask, pkt.leg_deploy_progress);
    if (pkt.gnss.valid)  nav_.update_gnss(pkt.gnss);
    if (pkt.radar.valid) {
        // Compute expected radar footprint surface height (ASDS moving deck vs open ocean)
        double expected_surf_z = 0.0;
        double surface_sigma = 0.0;
        if (pkt.deck_link_valid) {
            const NavState& pre = nav_.state();
            const Mat3 R_est = pre.quat_lb.toRotationMatrix();
            const Vec3 zb = R_est.col(2);
            const double z_cg = vp_.cg_z_from_nozzle(pre.mass_kg, pre.leg_deploy_progress);
            const Vec3 noz = pre.pos_l - zb * z_cg;
            const double approx_r = (zb.z() > 0.35) ? std::max(0.0, noz.z()) / zb.z() : 0.0;
            const Vec3 hit = noz - zb * approx_r;
            const double dx = hit.x() - target_pad_l_.x();
            const double dy = hit.y() - target_pad_l_.y();
            // Match ASDS barge footprint (92 m along X, 54 m along Y) and 1.8 m freeboard drop to sea
            constexpr double kHalfX = 46.0;
            constexpr double kHalfY = 27.0;
            const bool on_deck = (std::abs(dx) <= kHalfX && std::abs(dy) <= kHalfY);
            if (on_deck) {
                expected_surf_z = pkt.deck_heave_m
                                - dx * std::sin(pkt.deck_pitch_rad)
                                + dy * std::sin(pkt.deck_roll_rad);
                surface_sigma = 0.08;
            } else {
                expected_surf_z = -1.8 + 0.5 * pkt.deck_heave_m;
                surface_sigma = 0.25;
            }
            // Near ASDS deck step lip, inflate measurement sigma so beam crossing never trips false dropout
            const bool near_edge = (std::abs(std::abs(dx) - kHalfX) < 6.0 && std::abs(dy) <= kHalfY + 6.0) ||
                                   (std::abs(std::abs(dy) - kHalfY) < 6.0 && std::abs(dx) <= kHalfX + 6.0);
            if (near_edge) {
                surface_sigma = std::max(surface_sigma, 1.10);
            }
        }
        nav_.update_radar(pkt.radar, expected_surf_z, surface_sigma);
    }
    if (pkt.mag.valid)   nav_.update_mag(pkt.mag);
    if (pkt.trn.valid)   nav_.update_trn(pkt.trn);
    nav_.update_air_data(pkt.air_data, dt);

    const NavState& est = nav_.state();

    // Pre-compute exo-atmospheric RTLS IIP & flip alignment only when in space RTLS modes
    Vec2 rtls_iip_err_xy = Vec2::Zero();
    bool flip_aligned = false;
    const icd::FlightMode cur_mode = fsm_.mode();
    if (cur_mode == icd::FlightMode::STAGE_SEP ||
        cur_mode == icd::FlightMode::FLIP_MANEUVER ||
        cur_mode == icd::FlightMode::BOOSTBACK_BURN) {
        rtls_iip_err_xy = predict_rtls_iip_error(est.pos_l, est.vel_l, est.mass_kg, vp_, effective_target_l_);
        const double iip_n = rtls_iip_err_xy.norm();
        if (iip_n > 10.0) {
            const Vec2 bb_dir = -rtls_iip_err_xy / iip_n;
            const Vec3 u_bb(bb_dir.x() * std::cos(14.0 * kDeg2Rad),
                            bb_dir.y() * std::cos(14.0 * kDeg2Rad),
                            std::sin(14.0 * kDeg2Rad));
            const Vec3 zb_est = est.quat_lb.toRotationMatrix().col(2);
            flip_aligned = (zb_est.dot(u_bb) > std::cos(14.0 * kDeg2Rad));
        } else {
            flip_aligned = true;
        }
    }

    // 2. FLIGHT MODE MANAGER & ACTIVE FDIR (with online LVDT Grid-Fin Jam & TMR IMU isolation)
    const icd::FlightMode mode = fsm_.update(dt, est, pkt, effective_target_l_, zemzev_, last_guid_.feasible,
                                             last_cmd_, voter_.health_mask(), rtls_iip_err_xy, flip_aligned);

    // If Autonomous Safe Offshore Divert just engaged, shift target safely off the ASDS barge!
    if (fsm_.offshore_abort_active() && !prev_offshore_abort_) {
        prev_offshore_abort_ = true;
        effective_target_l_ = target_pad_l_ + Vec3(85.0, 42.0, 0.0);
        lcvx_.reset();
    }

    const uint16_t rec_mask = fsm_.recommended_engine_mask();
    const uint16_t healthy_cmd_mask = static_cast<uint16_t>(rec_mask & pkt.engine_health_mask);
    const int n_eng_active = std::max(1, count_bits16(healthy_cmd_mask));
    const double deck_z = pkt.deck_link_valid ? pkt.deck_heave_m : 0.0;
    const double deck_vz = pkt.deck_link_valid ? pkt.deck_heave_vel_m_s : 0.0;

    // 3. GUIDANCE
    GuidanceOutput guid;
    bool engine_on = false;

    switch (mode) {
        case icd::FlightMode::STAGE_SEP: {
            // Post-MECO gentle separation coast: hold nose-forward prograde ascent attitude
            engine_on = false;
            guid.request_ignition = false;
            const double spd = est.vel_l.norm();
            Vec3 u_pro = (spd > 10.0) ? (est.vel_l / spd) : Vec3(0.7, 0.0, 0.7).normalized();
            if (u_pro.z() < 0.15) { u_pro.z() = 0.15; u_pro.normalize(); }
            guid.accel_cmd_l = kGravity0 * u_pro;
            guid.max_tilt_rad = 110.0 * kDeg2Rad;
            guid.t_go_s = 180.0;
            break;
        }

        case icd::FlightMode::FLIP_MANEUVER: {
            // 180 deg exo-atmospheric cold-gas nitrogen flip toward Boostback retro-vector!
            engine_on = false;
            guid.request_ignition = false;
            const double iip_n = rtls_iip_err_xy.norm();
            const Vec2 bb_dir = (iip_n > 10.0) ? (-rtls_iip_err_xy / iip_n) : Vec2(-1.0, 0.0);
            const Vec3 u_bb(bb_dir.x() * std::cos(14.0 * kDeg2Rad),
                            bb_dir.y() * std::cos(14.0 * kDeg2Rad),
                            std::sin(14.0 * kDeg2Rad));
            guid.accel_cmd_l = kGravity0 * u_bb;
            guid.max_tilt_rad = 125.0 * kDeg2Rad;
            guid.t_go_s = 165.0;
            break;
        }

        case icd::FlightMode::BOOSTBACK_BURN: {
            // 3-Merlin Boostback Burn steering WGS-84 ballistic IIP squarely onto LZ-1!
            engine_on = (healthy_cmd_mask != 0u);
            guid.request_ignition = true;
            const double iip_n = rtls_iip_err_xy.norm();
            const Vec2 bb_dir = (iip_n > 10.0) ? (-rtls_iip_err_xy / iip_n) : Vec2(-1.0, 0.0);
            const Vec3 u_bb(bb_dir.x() * std::cos(12.0 * kDeg2Rad),
                            bb_dir.y() * std::cos(12.0 * kDeg2Rad),
                            std::sin(12.0 * kDeg2Rad));
            // Taper throttle cleanly as IIP approaches < 2.5 km from pad for pinpoint cutoff!
            const double th_frac = clamp(0.48 + 0.42 * clamp(iip_n / 4000.0, 0.0, 1.0), 0.48, 0.92);
            const double a_bb = (static_cast<double>(n_eng_active) * th_frac * vp_.max_thrust_vac_n)
                              / std::max(est.mass_kg, vp_.dry_mass_kg);
            guid.accel_cmd_l = u_bb * a_bb;
            guid.max_tilt_rad = 125.0 * kDeg2Rad;
            guid.t_go_s = 145.0;
            break;
        }

        case icd::FlightMode::EXOATMO_COAST: {
            // Exo-atmospheric arc over apogee -> smoothly pitch tail-first into re-entry velocity vector!
            engine_on = false;
            guid.request_ignition = false;
            const double spd = std::max(est.vel_l.norm(), 10.0);
            Vec3 u_retro = (est.vel_l.z() < -35.0)
                ? (-est.vel_l / spd)
                : Vec3(-est.vel_l.x() / spd * 0.45, -est.vel_l.y() / spd * 0.45, 0.88).normalized();
            if (u_retro.z() < 0.45) {
                u_retro.z() = 0.45;
                u_retro.normalize();
            }
            guid.accel_cmd_l = kGravity0 * u_retro;
            guid.max_tilt_rad = 70.0 * kDeg2Rad;
            guid.t_go_s = 90.0;
            break;
        }

        case icd::FlightMode::BOOST_HOP: {
            engine_on = true;
            const double z_cg = vp_.cg_z_from_nozzle(est.mass_kg, est.leg_deploy_progress);
            const double z_agl = std::max(0.0, est.pos_l.z() - z_cg);
            Vec2 a_xy = Vec2::Zero();
            if (z_agl > 35.0) {
                const Vec2 dxy(effective_target_l_.x() - est.pos_l.x(), effective_target_l_.y() - est.pos_l.y());
                const Vec2 vxy(est.vel_l.x(), est.vel_l.y());
                const double dist = dxy.norm();
                const Vec2 vxy_des = (dist > 1.0)
                    ? Vec2((dxy / dist) * std::min(6.5, 0.085 * dist))
                    : Vec2::Zero();
                a_xy = 0.55 * (vxy_des - vxy);
            }
            const double az = 1.55 * kGravity0;
            guid.accel_cmd_l = Vec3(a_xy.x(), a_xy.y(), az);
            guid.max_tilt_rad = 10.0 * kDeg2Rad;
            guid.request_ignition = true;
            guid.t_go_s = 30.0;
            break;
        }

        case icd::FlightMode::ENTRY_BURN: {
            // 3-Engine Supersonic Retropropulsion (SRP) Entry Burn with Drag+Wind Corridor Aiming:
            // Primary goal: slow Mach 2.3 -> 1.5 while smoothly steering the ballistic impact corridor
            // onto the landing pad at 12-16 km where a small deflection shifts impact by >1 km!
            engine_on = (healthy_cmd_mask != 0u);
            guid.request_ignition = true;
            const Vec3 wind_pred = est.air_data_valid ? est.wind_est_l : Vec3::Zero();
            const Vec3 v_rel = est.vel_l - wind_pred;
            const double spd = std::max(v_rel.norm(), 10.0);
            Vec3 u_air = (-v_rel) / spd;
            if (u_air.z() < 0.72) {
                u_air.z() = 0.72;
                u_air.normalize();
            }
            const double z_cg = vp_.cg_z_from_nozzle(est.mass_kg, est.leg_deploy_progress);
            const CoastPrediction pred = predict_ballistic_to_gate(
                est.pos_l, est.vel_l, wind_pred, est.mass_kg, vp_, effective_target_l_, 1800.0, z_cg);

            Vec3 thrust_dir = u_air;
            const double miss_mag = pred.miss_xy.norm();
            if (miss_mag > 40.0) {
                // During Entry Burn, engines thrust along +Zb -> tilt +Zb TOWARD -miss_xy!
                const Vec2 d_force = -pred.miss_xy / miss_mag;
                Vec3 d_perp(d_force.x(), d_force.y(), 0.0);
                d_perp -= d_perp.dot(u_air) * u_air;
                const double dp_n = d_perp.norm();
                if (dp_n > 1e-4) {
                    d_perp /= dp_n;
                    // Smooth up to 18 deg retro-vector bias at high altitude when large off-axis miss exists
                    const double steer_rad = clamp(miss_mag / 1000.0, 0.0, 1.0) * (18.0 * kDeg2Rad);
                    thrust_dir = (std::cos(steer_rad) * u_air + std::sin(steer_rad) * d_perp).normalized();
                }
            }
            if (thrust_dir.z() < 0.72) {
                thrust_dir.z() = 0.72;
                thrust_dir.normalize();
            }

            const double a_entry = std::min(3.85 * kGravity0,
                (static_cast<double>(n_eng_active) * 0.85 * vp_.max_thrust_vac_n) / std::max(est.mass_kg, vp_.dry_mass_kg));
            guid.accel_cmd_l = thrust_dir * a_entry;
            guid.max_tilt_rad = 38.0 * kDeg2Rad;
            guid.t_go_s = pred.t_to_gate_s;
            break;
        }

        case icd::FlightMode::COAST_DESCENT: {
            engine_on = false;
            guid.request_ignition = false;
            guid.t_go_s = 30.0;

            // High-Authority Airflow-Relative Predictor-Corrector Aerodynamic Glide ("Falcon 9 Grid Fins"):
            // Integrates exact Mach-drag + wind rollout to the Landing Burn Gate and commands TRUE
            // angle-of-attack relative to incoming airflow u_air = (-v_rel).normalized() so body lift
            // + 4 titanium grid fins deliver km-scale zero-propellant crossrange steering!
            const double z_cg = vp_.cg_z_from_nozzle(est.mass_kg, est.leg_deploy_progress);
            const double z_agl = std::max(0.0, est.pos_l.z() - z_cg);
            if (vp_.has_grid_fins && est.vel_l.z() < -25.0 && z_agl > 280.0) {
                double rho_g = 1.225, p_g = 101325.0, a_g = 340.3;
                icd::isa_atmosphere_simple(z_agl, rho_g, p_g, a_g);
                const Vec3 wind_pred = est.air_data_valid ? est.wind_est_l : Vec3::Zero();
                const Vec3 v_rel = est.vel_l - wind_pred;
                const double speed = std::max(v_rel.norm(), 15.0);
                const double q_g = est.air_data_valid ? est.q_air_est_pa : (0.5 * rho_g * speed * speed);

                Vec3 u_air = (-v_rel) / speed;
                if (u_air.z() < 0.72) {
                    u_air.z() = 0.72;
                    u_air.normalize();
                }

                // Target gate altitude smoothly tracks the real landing-burn ignition keyhole
                const double z_gate = clamp(0.14 * z_agl + 1150.0 * clamp((speed - 175.0) / 145.0, 0.0, 1.0), 100.0, 1850.0);
                const CoastPrediction pred = predict_ballistic_to_gate(
                    est.pos_l, est.vel_l, wind_pred, est.mass_kg, vp_, effective_target_l_, z_gate, z_cg);
                guid.t_go_s = pred.t_to_gate_s;

                const double miss_mag = pred.miss_xy.norm();
                // Physics-inverted AoA demand using exact linearized lifting-body slope
                const double t_eff = std::max(2.5, pred.t_to_gate_s + 0.22 * clamp(z_gate / std::max(55.0, -pred.vz_gate), 0.0, 10.0));
                const double a_lat_req = (3.4 * miss_mag) / (t_eff * t_eff);
                const double m_eff = std::max(est.mass_kg, vp_.dry_mass_kg);
                const double lift_area_eff = vp_.cn_alpha * vp_.ref_area_m2 + 0.045 * vp_.height_m * vp_.diameter_m;
                const double a_lat_per_rad = std::max(0.8, (q_g * lift_area_eff) / m_eff);

                // Structural q*alpha envelope (~820 kPa*deg at Max-Q -> up to 24 deg AoA in denser lower air!)
                const double max_aoa_deg = clamp(820000.0 / std::max(q_g, 18000.0), 14.0, 24.0);
                // Smoothly level upright just before landing burn ignition once converged on the pad corridor
                const double pre_ign_cap = (z_agl < 2300.0 && miss_mag < 55.0) ? 7.0 : max_aoa_deg;
                const double aoa_max_rad = std::min(max_aoa_deg, pre_ign_cap) * kDeg2Rad;
                const double aoa_cmd = (miss_mag > 6.0)
                    ? clamp(a_lat_req / a_lat_per_rad, 0.0, aoa_max_rad)
                    : 0.0;

                Vec3 zb_cmd = u_air;
                if (aoa_cmd > 1e-3 && miss_mag > 6.0) {
                    // Desired lateral aerodynamic lift direction is TOWARD pad (-miss_xy).
                    // In tail-first flight, tilting +Zb AWAY from d_force (-d_perp relative to u_air)
                    // exposes the windward flank so body lift accelerates the booster along +d_force!
                    const Vec2 d_force = -pred.miss_xy / miss_mag;
                    Vec3 d_perp(d_force.x(), d_force.y(), 0.0);
                    d_perp -= d_perp.dot(u_air) * u_air;
                    const double dp_n = d_perp.norm();
                    if (dp_n > 1e-4) {
                        d_perp /= dp_n;
                        zb_cmd = (std::cos(aoa_cmd) * u_air - std::sin(aoa_cmd) * d_perp).normalized();
                    }
                }

                // Keep absolute tilt from vertical bounded safely (<= 34 deg)
                const double max_abs_tilt = (z_agl > 2400.0) ? (34.0 * kDeg2Rad) : (26.0 * kDeg2Rad);
                const double cos_abs = std::cos(max_abs_tilt);
                if (zb_cmd.z() < cos_abs) {
                    const double xy_n = std::hypot(zb_cmd.x(), zb_cmd.y());
                    const double s_lim = std::sin(max_abs_tilt) / std::max(xy_n, 1e-6);
                    zb_cmd = Vec3(zb_cmd.x() * s_lim, zb_cmd.y() * s_lim, cos_abs);
                }

                guid.accel_cmd_l = kGravity0 * zb_cmd;
                guid.max_tilt_rad = max_abs_tilt + 2.0 * kDeg2Rad;
            } else {
                guid.accel_cmd_l = Vec3(0.0, 0.0, kGravity0);
                guid.max_tilt_rad = 18.0 * kDeg2Rad;
            }
            break;
        }

        case icd::FlightMode::POWERED_DESCENT:
        case icd::FlightMode::TERMINAL_GUIDANCE:
            engine_on = (healthy_cmd_mask != 0u);
            if (guidance_algo_ == icd::GuidanceAlgorithm::LCVX) {
                guid = lcvx_.compute(est, effective_target_l_, mode, zemzev_, deck_z, deck_vz, n_eng_active);
            } else {
                guid = zemzev_.compute(est, effective_target_l_, mode, deck_z, deck_vz, n_eng_active);
            }
            break;

        case icd::FlightMode::TOUCHDOWN_SHUTDOWN:
        case icd::FlightMode::LANDED:
        case icd::FlightMode::ABORT:
        case icd::FlightMode::PREFLIGHT:
            engine_on = false;
            guid.accel_cmd_l = Vec3::Zero();
            guid.max_tilt_rad = 5.0 * kDeg2Rad;
            guid.request_ignition = false;
            guid.t_go_s = 0.0;
            break;
    }

    last_guid_ = guid;

    // 4. CONTROL & FTCS RECONFIGURABLE ALLOCATION
    last_ctrl_ = ctrl_.compute(dt, pkt.tick_id, est,
                               guid.accel_cmd_l, guid.max_tilt_rad,
                               engine_on, rec_mask,
                               fsm_.legs_deployed(), fsm_.fold_grid_fins(),
                               mode, 0.0,
                               fsm_.detected_fin_jam_mask(),
                               pkt.grid_fin_pos_meas_rad,
                               pkt.hyd_pressure_meas_bar);

    last_cmd_ = last_ctrl_.cmd;
    return last_ctrl_.cmd;
}

icd::FswTelemetry FlightComputer::telemetry() const {
    const NavState& est = nav_.state();
    icd::FswTelemetry t;
    t.mode = fsm_.mode();
    t.guidance_algo = guidance_algo_;
    t.burn_profile = burn_profile_;

    t.pos_est_l = est.pos_l;
    t.vel_est_l = est.vel_l;
    t.quat_est_lb = est.quat_lb;
    t.omega_est_b = est.omega_b;
    t.ba_est_b = est.ba_b;
    t.bg_est_b = est.bg_b;
    t.a_dist_est_l = est.a_dist_est_l;
    t.mass_est_kg = est.mass_kg;

    t.pos_std_l = est.pos_std_l;
    t.vel_std_l = est.vel_std_l;
    t.att_std_rad = est.att_std_rad;

    t.nis_gnss = est.nis_gnss;
    t.nis_radar = est.nis_radar;
    t.nis_trn = est.nis_trn;
    t.gnss_healthy = est.gnss_healthy;
    t.radar_healthy = est.radar_healthy;
    t.trn_locked = est.trn_locked;
    t.air_data_valid = est.air_data_valid;
    t.notch_filter_active = last_ctrl_.notch_filter_active;
    t.wind_est_l = est.wind_est_l;
    t.gnss_reject_count = est.gnss_reject_count;
    t.radar_reject_count = est.radar_reject_count;
    t.fdir_flags = fsm_.fdir_flags();
    t.offshore_abort_active = fsm_.offshore_abort_active();

    t.t_go_s = last_guid_.t_go_s;
    t.accel_cmd_l = last_guid_.accel_cmd_l;
    t.thrust_cmd_l = last_ctrl_.thrust_cmd_l;
    t.quat_cmd_lb = last_ctrl_.quat_cmd_lb;
    t.att_err_deg = last_ctrl_.att_err_deg;
    t.tvc_saturated = last_ctrl_.tvc_saturated;
    t.throttle_saturated = last_ctrl_.throttle_saturated;
    t.solver_time_ms = last_guid_.solver_time_ms;
    t.lcvx_feasible = last_guid_.feasible;
    t.ecos_iter = last_guid_.ecos_iter;
    t.ecos_exitflag = last_guid_.ecos_exitflag;
    t.ecos_pres = last_guid_.ecos_pres;
    t.ecos_dres = last_guid_.ecos_dres;
    t.lcvx_relax_gap = last_guid_.lcvx_relax_gap;
    t.active_engine_count_cmd = last_cmd_.engine_ignition ? count_bits16(last_cmd_.engine_cmd_mask) : 0;
    t.imu_health_mask = voter_.health_mask();
    t.tmr_disagreement = voter_.max_disagreement();
    t.scp_iters = last_guid_.scp_iters;
    t.scp_step_norm = last_guid_.scp_step_norm;
    t.scp_drag_credit_m_s = last_guid_.scp_drag_credit_m_s;
    t.ftcs_active = last_ctrl_.ftcs_active;
    t.detected_fin_jam_mask = fsm_.detected_fin_jam_mask();
    t.thrust_eff_est = est.thrust_eff_est;
    t.cg_offset_est_m = est.cg_offset_est_m;
    t.planned_path_l = last_guid_.planned_path_l;
    return t;
}

} // namespace rocket::fsw
