#include "fsm_fdir.hpp"
#include <cmath>

namespace rocket::fsw {

FsmFdir::FsmFdir(const icd::VehicleParams& vp) : vp_(vp) {}

void FsmFdir::initialize(bool start_as_hop,
                         double hop_apogee_m,
                         icd::BurnProfile burn_profile,
                         bool offshore_abort_enabled,
                         bool start_from_meco) {
    if (start_from_meco) {
        mode_ = icd::FlightMode::STAGE_SEP;
    } else if (start_as_hop) {
        mode_ = icd::FlightMode::BOOST_HOP;
    } else {
        mode_ = icd::FlightMode::COAST_DESCENT;
    }
    burn_profile_ = burn_profile;
    hop_apogee_m_ = hop_apogee_m;
    offshore_abort_enabled_ = offshore_abort_enabled;
    offshore_abort_active_ = false;
    fdir_flags_ = FDIR_NONE;
    legs_deployed_ = start_as_hop;
    fold_grid_fins_ = start_as_hop || start_from_meco;
    engine_mask_ = start_from_meco ? 0u : 0x001u;
    outer_asym_timer_s_ = 0.0;
    shutdown_timer_s_ = 0.0;
    contact_confirm_s_ = 0.0;
    mode_time_s_ = 0.0;
    entry_burn_completed_ = false;
    boostback_completed_ = false;
    boostback_init_dir_xy_ = Vec2(-1.0, 0.0);
    fin_jam_timer_s_ = {0.0, 0.0, 0.0, 0.0};
    prev_fin_pos_rad_ = {0.0, 0.0, 0.0, 0.0};
    has_prev_fin_pos_ = false;
    detected_fin_jam_mask_ = 0u;
}

icd::FlightMode FsmFdir::update(double dt,
                                const NavState& nav,
                                const icd::SensorPacket& pkt,
                                const Vec3& target_pad_l,
                                const GuidanceZemZev& zemzev,
                                bool lcvx_feasible,
                                const icd::ActuatorCommand& last_cmd,
                                uint8_t imu_health_mask,
                                const Vec2& rtls_iip_err_xy,
                                bool flip_aligned) {
    mode_time_s_ += dt;
    fdir_flags_ = FDIR_NONE;

    const double tilt_deg = tilt_angle_rad(nav.quat_lb) * kRad2Deg;
    const double prop_rem = vp_.propellant_mass(nav.mass_kg);
    const double z_cg = vp_.cg_z_from_nozzle(nav.mass_kg, nav.leg_deploy_progress);
    const double deck_z = pkt.deck_link_valid ? pkt.deck_heave_m : 0.0;
    const double z_agl = nav.pos_l.z() - (deck_z + z_cg - vp_.leg_touchdown_z_m);

    // =========================================================================
    // Phase 3B Online Grid-Fin Jam Detector (strictly from ICD LVDT feedback!)
    // =========================================================================
    if (pkt.grid_fin_pos_valid && !fold_grid_fins_ && dt > 1e-5 &&
        mode_ != icd::FlightMode::TOUCHDOWN_SHUTDOWN && mode_ != icd::FlightMode::LANDED) {
        for (int i = 0; i < 4; ++i) {
            const double meas = pkt.grid_fin_pos_meas_rad[i];
            const double cmd_i = last_cmd.grid_fin_cmd_rad[i];
            const double err = std::abs(cmd_i - meas);
            const double rate = has_prev_fin_pos_ ? (std::abs(meas - prev_fin_pos_rad_[i]) / dt) : 1.0;
            if (err > 3.2 * kDeg2Rad && rate < 5.0 * kDeg2Rad) {
                fin_jam_timer_s_[i] += dt;
                if (fin_jam_timer_s_[i] >= 0.14) {
                    detected_fin_jam_mask_ |= static_cast<uint8_t>(1u << i);
                }
            } else if (err < 1.5 * kDeg2Rad) {
                fin_jam_timer_s_[i] = std::max(0.0, fin_jam_timer_s_[i] - 2.0 * dt);
            }
            prev_fin_pos_rad_[i] = meas;
        }
        has_prev_fin_pos_ = true;
    }

    // =========================================================================
    // Active FDIR Diagnostics & Anomaly Isolation
    // =========================================================================
    const bool is_space_maneuver = (mode_ == icd::FlightMode::STAGE_SEP ||
                                    mode_ == icd::FlightMode::FLIP_MANEUVER ||
                                    mode_ == icd::FlightMode::BOOSTBACK_BURN ||
                                    mode_ == icd::FlightMode::EXOATMO_COAST);
    if (!nav.gnss_healthy) fdir_flags_ |= FDIR_GNSS_DROPOUT;
    if (!nav.radar_healthy) fdir_flags_ |= FDIR_RADAR_DROPOUT;
    if (!is_space_maneuver && tilt_deg > 42.0) fdir_flags_ |= FDIR_HIGH_TILT;
    if (prop_rem < 0.05 * vp_.initial_propellant_kg) fdir_flags_ |= FDIR_LOW_PROPELLANT;
    if (!lcvx_feasible && mode_ == icd::FlightMode::POWERED_DESCENT) fdir_flags_ |= FDIR_LCVX_FALLBACK;
    if (pkt.chamber_pressure_ratio < 0.93 || nav.thrust_eff_est < 0.90) fdir_flags_ |= FDIR_THRUST_DEGRADED;
    if ((pkt.engine_health_mask & 0x023u) != 0x023u) fdir_flags_ |= FDIR_ENGINE_OUT;
    if (nav.nis_gnss > 35.0 || nav.nis_radar > 25.0) fdir_flags_ |= FDIR_ESKF_NIS_HIGH;
    if (imu_health_mask != 0x07u) fdir_flags_ |= FDIR_IMU_FAULT;
    if (detected_fin_jam_mask_ != 0u) fdir_flags_ |= FDIR_FIN_JAM;
    if (pkt.hyd_pressure_meas_bar < 145.0) fdir_flags_ |= FDIR_HYD_LOW;

    // Autonomous Safe Offshore Divert (Pad-Save FDIR):
    // Triggered if enabled and a severe unrecoverable fault threatens the ASDS barge/pad
    const bool center_dead = (pkt.engine_health_mask & 0x001u) == 0u;
    const bool fuel_impossible = (prop_rem < 0.015 * vp_.initial_propellant_kg && z_agl > 120.0);
    const bool severe_tilt = (tilt_deg > 50.0 && z_agl > 80.0);
    if (offshore_abort_enabled_ && !offshore_abort_active_ &&
        (mode_ == icd::FlightMode::POWERED_DESCENT || mode_ == icd::FlightMode::COAST_DESCENT) &&
        (center_dead || fuel_impossible || severe_tilt)) {
        offshore_abort_active_ = true;
    }
    if (offshore_abort_active_) {
        fdir_flags_ |= FDIR_OFFSHORE_DIVERT;
    }

    switch (mode_) {
        case icd::FlightMode::PREFLIGHT:
            mode_ = icd::FlightMode::COAST_DESCENT;
            mode_time_s_ = 0.0;
            break;

        case icd::FlightMode::STAGE_SEP: {
            // Post-MECO stage separation coast (~2.5 s at ~70 km, fins stowed)
            engine_mask_ = 0u;
            fold_grid_fins_ = true;
            legs_deployed_ = false;
            if (mode_time_s_ >= 2.5) {
                mode_ = icd::FlightMode::FLIP_MANEUVER;
                mode_time_s_ = 0.0;
            }
            break;
        }

        case icd::FlightMode::FLIP_MANEUVER: {
            // 180 deg exo-atmospheric cold-gas nitrogen flip to retrograde Boostback orientation
            engine_mask_ = 0u;
            fold_grid_fins_ = true;
            legs_deployed_ = false;
            if ((mode_time_s_ >= 3.0 && flip_aligned) || mode_time_s_ >= 15.0) {
                const double iip_n = rtls_iip_err_xy.norm();
                boostback_init_dir_xy_ = (iip_n > 10.0) ? (rtls_iip_err_xy / iip_n) : Vec2(1.0, 0.0);
                const bool outer1_ok = (pkt.engine_health_mask & (1u << 1)) != 0u;
                const bool outer5_ok = (pkt.engine_health_mask & (1u << 5)) != 0u;
                engine_mask_ = (outer1_ok && outer5_ok && vp_.num_engines >= 3) ? 0x023u : 0x001u;
                mode_ = icd::FlightMode::BOOSTBACK_BURN;
                mode_time_s_ = 0.0;
            }
            break;
        }

        case icd::FlightMode::BOOSTBACK_BURN: {
            // 3-Merlin exo-atmospheric Boostback Burn driving ballistic WGS-84 IIP onto LZ-1!
            fold_grid_fins_ = true;
            legs_deployed_ = false;
            const bool outer1_ok = (pkt.engine_health_mask & (1u << 1)) != 0u;
            const bool outer5_ok = (pkt.engine_health_mask & (1u << 5)) != 0u;
            engine_mask_ = (outer1_ok && outer5_ok && vp_.num_engines >= 3) ? 0x023u : 0x001u;

            const double iip_dist = rtls_iip_err_xy.norm();
            const double iip_proj = rtls_iip_err_xy.dot(boostback_init_dir_xy_);
            const double bb_prop_floor = std::min(19500.0, 0.52 * vp_.initial_propellant_kg);
            if (mode_time_s_ >= 2.0 &&
                (iip_dist <= 320.0 || iip_proj <= 120.0 || prop_rem <= bb_prop_floor || center_dead || mode_time_s_ >= 28.0)) {
                boostback_completed_ = true;
                engine_mask_ = 0u;
                mode_ = icd::FlightMode::EXOATMO_COAST;
                mode_time_s_ = 0.0;
            }
            break;
        }

        case icd::FlightMode::EXOATMO_COAST: {
            // Exo-atmospheric coast over apogee (75 km -> 22 km): deploy Grid Fins & orient tail-first!
            engine_mask_ = 0u;
            fold_grid_fins_ = (mode_time_s_ < 1.5);
            legs_deployed_ = false;
            if (nav.vel_l.z() < -120.0) {
                const double entry_alt = std::max(vp_.entry_burn_start_alt_m, 19500.0);
                if (vp_.enable_entry_burn && !entry_burn_completed_ && !center_dead &&
                    vp_.num_engines >= 3 && z_agl <= entry_alt) {
                    const bool outer1_ok = (pkt.engine_health_mask & (1u << 1)) != 0u;
                    const bool outer5_ok = (pkt.engine_health_mask & (1u << 5)) != 0u;
                    engine_mask_ = (outer1_ok && outer5_ok) ? 0x023u : 0x001u;
                    mode_ = icd::FlightMode::ENTRY_BURN;
                    mode_time_s_ = 0.0;
                    outer_asym_timer_s_ = 0.0;
                } else if (z_agl <= 22000.0 && !vp_.enable_entry_burn) {
                    mode_ = icd::FlightMode::COAST_DESCENT;
                    mode_time_s_ = 0.0;
                }
            }
            break;
        }

        case icd::FlightMode::BOOST_HOP: {
            engine_mask_ = 0x001u;
            fold_grid_fins_ = true;
            // Retract legs smoothly once safely airborne (> 18 m AGL)
            if (z_agl > 18.0) {
                legs_deployed_ = false;
            }
            const double vz_up = std::max(0.0, nav.vel_l.z());
            const double est_apogee = z_agl + (vz_up * vz_up) / (2.0 * kGravity0);
            if (z_agl > 0.35 * hop_apogee_m_ && est_apogee >= hop_apogee_m_) {
                mode_ = icd::FlightMode::COAST_DESCENT;
                mode_time_s_ = 0.0;
            }
            break;
        }

        case icd::FlightMode::COAST_DESCENT: {
            engine_mask_ = 0x001u;
            fold_grid_fins_ = false;

            // High-Altitude Supersonic Entry Burn Trigger (18-22 km -> Mach ~2.4 -> slows to Mach ~1.48!)
            const double speed_est = nav.vel_l.norm();
            double rho_e = 1.225, p_e = 101325.0, a_e = 340.3;
            icd::isa_atmosphere_simple(std::max(0.0, nav.pos_l.z()), rho_e, p_e, a_e);
            const double mach_est = speed_est / std::max(a_e, 1.0);

            if (vp_.enable_entry_burn && !entry_burn_completed_ && !center_dead &&
                vp_.num_engines >= 3 &&
                z_agl > 7500.0 && z_agl <= vp_.entry_burn_start_alt_m &&
                mach_est > vp_.entry_burn_stop_mach + 0.15 &&
                prop_rem > 0.42 * vp_.initial_propellant_kg) {
                const bool outer1_ok = (pkt.engine_health_mask & (1u << 1)) != 0u;
                const bool outer5_ok = (pkt.engine_health_mask & (1u << 5)) != 0u;
                engine_mask_ = (outer1_ok && outer5_ok) ? 0x023u : 0x001u;
                mode_ = icd::FlightMode::ENTRY_BURN;
                mode_time_s_ = 0.0;
                outer_asym_timer_s_ = 0.0;
                break;
            }

            // If offshore abort triggered during coast with dead center engine, keep safe coast
            // Prevent premature landing burn ignition at supersonic high altitudes — let aerodynamic drag
            // & titanium Grid Fins bleed off Mach 1.4 -> Mach 0.65 before 1-3-1 Hoverslam!
            const double max_landing_ign_alt_m = vp_.enable_entry_burn ? 3300.0 : 5500.0;
            if (!center_dead && z_agl < max_landing_ign_alt_m &&
                zemzev.should_ignite(nav, target_pad_l, burn_profile_, pkt.engine_health_mask)) {
                mode_ = icd::FlightMode::POWERED_DESCENT;
                mode_time_s_ = 0.0;
                outer_asym_timer_s_ = 0.0;
            }
            // Safety fallback: if somehow hits ground during coast without ignition
            if (pkt.leg_contact_switch && z_agl < 8.0) {
                mode_ = icd::FlightMode::TOUCHDOWN_SHUTDOWN;
                shutdown_timer_s_ = 0.0;
                mode_time_s_ = 0.0;
            }
            break;
        }

        case icd::FlightMode::ENTRY_BURN: {
            fold_grid_fins_ = false;
            const bool outer1_ok = (pkt.engine_health_mask & (1u << 1)) != 0u;
            const bool outer5_ok = (pkt.engine_health_mask & (1u << 5)) != 0u;
            if (outer1_ok && outer5_ok) {
                engine_mask_ = 0x023u;
                outer_asym_timer_s_ = 0.0;
            } else if (outer1_ok != outer5_ok) {
                outer_asym_timer_s_ += dt;
                engine_mask_ = (outer_asym_timer_s_ < 0.14) ? 0x023u : 0x001u;
            } else {
                engine_mask_ = 0x001u;
            }

            double rho_e = 1.225, p_e = 101325.0, a_e = 340.3;
            icd::isa_atmosphere_simple(std::max(0.0, nav.pos_l.z()), rho_e, p_e, a_e);
            const double mach_est = nav.vel_l.norm() / std::max(a_e, 1.0);
            const double prop_reserve_min = clamp(0.38 * vp_.initial_propellant_kg, 5800.0, 10500.0);

            // End Entry Burn cleanly once slowed to target supersonic Mach or reaching lower altitude/reserve limit
            if (mode_time_s_ >= 1.5 &&
                (mach_est <= vp_.entry_burn_stop_mach || z_agl <= 6800.0 || prop_rem <= prop_reserve_min || center_dead)) {
                entry_burn_completed_ = true;
                engine_mask_ = 0x001u;
                mode_ = icd::FlightMode::COAST_DESCENT;
                mode_time_s_ = 0.0;
            }
            break;
        }

        case icd::FlightMode::POWERED_DESCENT: {
            fold_grid_fins_ = false;
            // 1-3-1 Multi-Engine Burn Sequencer with Energy-Corridor 3->1 Transition
            // and Autonomous Asymmetric Engine-Out Cutoff (prevents Hoverslam ballooning at all altitudes!)
            if (burn_profile_ == icd::BurnProfile::BURN_1_3_1 && vp_.num_engines >= 3) {
                const bool outer1_ok = (pkt.engine_health_mask & (1u << 1)) != 0u;
                const bool outer5_ok = (pkt.engine_health_mask & (1u << 5)) != 0u;
                const bool both_outer_ok = outer1_ok && outer5_ok;

                const double t_max_1 = vp_.max_thrust_vac_n - 101325.0 * vp_.nozzle_exit_area_m2;
                const double a_max_1 = t_max_1 / std::max(nav.mass_kg, vp_.dry_mass_kg);
                const double a_net_1_sweet = std::max(4.0, 0.74 * a_max_1 - kGravity0);
                const double v_down = std::max(0.0, -nav.vel_l.z());
                const double z_req_1_eng = (v_down * v_down) / (2.0 * a_net_1_sweet);
                const bool currently_3 = (engine_mask_ == 0x023u);
                const double ratio_thresh = currently_3 ? 0.68 : 0.88;
                const bool want_3_eng = (mode_time_s_ >= 0.30) && (v_down > 56.0) && (z_agl > 185.0) &&
                                        (z_req_1_eng > ratio_thresh * z_agl);

                if (want_3_eng && both_outer_ok) {
                    engine_mask_ = 0x023u; // Center + opposite outer pair (bits 0, 1, 5)
                    outer_asym_timer_s_ = 0.0;
                } else if (want_3_eng && (outer1_ok != outer5_ok)) {
                    // One outer engine flamed out! FDIR isolates after 0.14 s detection delay
                    // and commands symmetric cutoff of opposing outer engine (Falcon 9 FDIR!)
                    outer_asym_timer_s_ += dt;
                    engine_mask_ = (outer_asym_timer_s_ < 0.14) ? 0x023u : 0x001u;
                } else {
                    engine_mask_ = 0x001u; // Back to single center engine right inside 1-eng Hoverslam corridor
                }
            } else {
                engine_mask_ = 0x001u;
            }

            if (z_agl <= 185.0) {
                legs_deployed_ = true;
            }
            if (z_agl <= 95.0) {
                mode_ = icd::FlightMode::TERMINAL_GUIDANCE;
                mode_time_s_ = 0.0;
            }
            // Safety: catch premature touchdown even if radar/altimeter drifted
            if (pkt.leg_contact_switch && z_agl < 45.0) {
                contact_confirm_s_ += dt;
                if (contact_confirm_s_ >= 0.02) {
                    mode_ = icd::FlightMode::TOUCHDOWN_SHUTDOWN;
                    shutdown_timer_s_ = 0.0;
                    mode_time_s_ = 0.0;
                }
            } else {
                contact_confirm_s_ = 0.0;
            }
            if (tilt_deg > 65.0) {
                mode_ = icd::FlightMode::ABORT;
            }
            break;
        }

        case icd::FlightMode::TERMINAL_GUIDANCE:
            engine_mask_ = 0x001u; // Always single center engine in terminal guidance
            legs_deployed_ = true;
            fold_grid_fins_ = false;
            // True 20 ms debounced touchdown confirmation (no bypass!)
            if (pkt.leg_contact_switch || (z_agl <= 0.10 && nav.vel_l.z() > -3.5)) {
                contact_confirm_s_ += dt;
                if (contact_confirm_s_ >= 0.02) {
                    mode_ = icd::FlightMode::TOUCHDOWN_SHUTDOWN;
                    shutdown_timer_s_ = 0.0;
                    mode_time_s_ = 0.0;
                }
            } else {
                contact_confirm_s_ = 0.0;
            }
            if (tilt_deg > 65.0) {
                mode_ = icd::FlightMode::ABORT;
            }
            break;

        case icd::FlightMode::TOUCHDOWN_SHUTDOWN:
            engine_mask_ = 0u;
            legs_deployed_ = true;
            shutdown_timer_s_ += dt;
            if (shutdown_timer_s_ >= 2.5 && nav.vel_l.norm() < 0.25 && nav.omega_b.norm() < 0.05) {
                mode_ = icd::FlightMode::LANDED;
                mode_time_s_ = 0.0;
            }
            break;

        case icd::FlightMode::LANDED:
        case icd::FlightMode::ABORT:
            engine_mask_ = 0u;
            break;
    }

    return mode_;
}

} // namespace rocket::fsw
