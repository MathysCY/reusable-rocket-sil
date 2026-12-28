#include <gtest/gtest.h>
#include "sil_runner.hpp"
#include "trade_study_engine.hpp"

using namespace rocket;

TEST(GncLanding, HopperIdealSensorsZemZevLanding) {
    auto sc = sil::make_default_hopper_scenario();
    sc.sensors.perfect_sensors = true;
    sc.guidance = icd::GuidanceAlgorithm::ZEM_ZEV;

    sil::SilRunner runner(sc);
    const auto res = runner.run_full(false);
    EXPECT_TRUE(res.outcome.success) << res.outcome.failure_reason
                                     << " err=" << res.outcome.pos_error_m
                                     << " vz=" << res.outcome.vz_touchdown_m_s;
    EXPECT_LT(res.outcome.pos_error_m, 2.0);
    EXPECT_LT(res.outcome.vz_touchdown_m_s, 2.0);
}

TEST(GncLanding, OrbitalHoverslamNoisySensorsZemZevLanding) {
    auto sc = sil::make_default_orbital_scenario();
    sc.sensors.perfect_sensors = false;
    sc.guidance = icd::GuidanceAlgorithm::ZEM_ZEV;

    sil::SilRunner runner(sc);
    const auto res = runner.run_full(false);
    EXPECT_TRUE(res.outcome.success) << res.outcome.failure_reason
                                     << " err=" << res.outcome.pos_error_m
                                     << " vz=" << res.outcome.vz_touchdown_m_s
                                     << " tilt=" << res.outcome.tilt_touchdown_deg;
    EXPECT_LT(res.outcome.pos_error_m, 3.5);
}

TEST(GncLanding, OrbitalHoverslamConvexGuidanceLCvxLanding) {
    auto sc = sil::make_default_orbital_scenario();
    sc.sensors.perfect_sensors = false;
    sc.guidance = icd::GuidanceAlgorithm::LCVX;

    sil::SilRunner runner(sc);
    const auto res = runner.run_full(true, 10);
    EXPECT_TRUE(res.outcome.success) << res.outcome.failure_reason
                                     << " err=" << res.outcome.pos_error_m
                                     << " vz=" << res.outcome.vz_touchdown_m_s
                                     << " tilt=" << res.outcome.tilt_touchdown_deg;
    EXPECT_LT(res.outcome.pos_error_m, 3.5);

    // Verify ECOS SOCP solver actually solved feasible convex trajectories during powered descent
    int lcvx_feasible_frames = 0;
    for (const auto& f : res.frames) {
        if (f.fsw.mode == icd::FlightMode::POWERED_DESCENT && f.fsw.lcvx_feasible) {
            lcvx_feasible_frames++;
        }
    }
    EXPECT_GT(lcvx_feasible_frames, 5);
}

TEST(GncLanding, FullHopAscentAndAutonomousDivertLanding) {
    auto sc = sil::make_default_hopper_scenario();
    sc.initial_conditions.start_as_hop = true;
    sc.initial_conditions.hop_apogee_m = 500.0;
    sc.initial_conditions.hop_target_pad_l = Vec3(80.0, 40.0, 0.0);
    sc.sensors.perfect_sensors = false;
    sc.guidance = icd::GuidanceAlgorithm::ZEM_ZEV;

    sil::SilRunner runner(sc);
    const auto res = runner.run_full(false);
    EXPECT_TRUE(res.outcome.success) << res.outcome.failure_reason
                                     << " err=" << res.outcome.pos_error_m
                                     << " vz=" << res.outcome.vz_touchdown_m_s;
    EXPECT_LT(res.outcome.pos_error_m, 4.0);
}

TEST(GncLanding, FuelCriticalReducedPropellantLanding) {
    auto sc = sil::make_default_orbital_scenario();
    sc.vehicle.initial_propellant_kg = 4200.0; // Tight propellant budget (56% of nominal)
    sc.sensors.perfect_sensors = false;
    sc.guidance = icd::GuidanceAlgorithm::ZEM_ZEV;

    sil::SilRunner runner(sc);
    const auto res = runner.run_full(false);
    EXPECT_TRUE(res.outcome.success) << res.outcome.failure_reason
                                     << " err=" << res.outcome.pos_error_m
                                     << " prop_rem=" << res.outcome.propellant_remaining_kg;
    EXPECT_GT(res.outcome.propellant_remaining_kg, 300.0);
    EXPECT_LT(res.outcome.propellant_remaining_kg, 1500.0);
}

TEST(GncLanding, MidFlightPadDivertAndRadarDropoutSurvival) {
    auto sc = sil::make_default_orbital_scenario();
    sc.sensors.perfect_sensors = false;
    sc.guidance = icd::GuidanceAlgorithm::ZEM_ZEV;

    sil::SilRunner runner(sc);
    icd::TelemetryFrame fr;
    bool injected = false;
    while (runner.step_fsw_tick(&fr)) {
        if (!injected && fr.time_s >= 4.0) {
            injected = true;
            runner.set_target_pad(Vec3(18.0, -12.0, 0.0));
            runner.inject_radar_dropout(4.0);
            runner.inject_thrust_loss(0.10);
        }
    }
    const auto out = runner.evaluate_outcome();
    EXPECT_TRUE(out.success) << out.failure_reason
                             << " err=" << out.pos_error_m
                             << " vz=" << out.vz_touchdown_m_s;
    EXPECT_LT(out.pos_error_m, 5.0);
}

TEST(GncLanding, MultiEngine131HoverslamAndOuterEngineOutSurvival) {
    auto sc = sil::make_default_orbital_scenario();
    sc.guidance = icd::GuidanceAlgorithm::LCVX;
    sc.burn_profile = icd::BurnProfile::BURN_1_3_1;
    sc.initial_conditions.pos_l = Vec3(180.0, -110.0, 2200.0);
    sc.initial_conditions.vel_l = Vec3(-18.0, 10.0, -135.0);
    sc.vehicle.initial_propellant_kg = 9500.0;
    sc.seed = 303;

    sil::SilRunner runner(sc);
    icd::TelemetryFrame fr;
    bool saw_three_engines = false;
    bool saw_engine_out_flag = false;
    bool injected = false;
    double three_eng_timer = 0.0;
    while (runner.step_fsw_tick(&fr)) {
        if ((fr.truth.active_engines_mask & 0x023u) == 0x023u) {
            saw_three_engines = true;
            three_eng_timer += 0.01;
            // Fail outer +X engine 0.8 s into the 3-engine hoverslam!
            if (!injected && three_eng_timer >= 0.8) {
                injected = true;
                runner.inject_engine_out(1);
            }
        }
        if (fr.fsw.fdir_flags & fsw::FDIR_ENGINE_OUT) saw_engine_out_flag = true;
    }

    const auto out = runner.evaluate_outcome();
    EXPECT_TRUE(out.success) << out.failure_reason
                             << " err=" << out.pos_error_m
                             << " vz=" << out.vz_touchdown_m_s
                             << " g=" << out.max_g_load;
    EXPECT_LT(out.pos_error_m, 5.0);
    EXPECT_LT(out.max_g_load, 6.5);
    EXPECT_GT(out.dv_ideal_m_s, 100.0);
    EXPECT_TRUE(saw_three_engines);
    EXPECT_TRUE(saw_engine_out_flag);
}

TEST(GncLanding, DynamicAsdsSeaState3WithDeckMotionFeedforward) {
    auto sc = sil::make_default_orbital_scenario();
    sc.guidance = icd::GuidanceAlgorithm::LCVX;
    sc.sea_state.enable_asds = true;
    sc.sea_state.sea_state = 3; // Moderate-to-rough North Atlantic swell
    sc.sea_state.enforce_deck_bounds = true;
    sc.sea_state.deck_motion_feedforward = true;
    sc.seed = 404;

    sil::SilRunner runner(sc);
    const auto res = runner.run_full(true, 10);
    EXPECT_TRUE(res.outcome.success) << res.outcome.failure_reason
                                     << " err=" << res.outcome.pos_error_m
                                     << " vz=" << res.outcome.vz_touchdown_m_s
                                     << " tilt=" << res.outcome.tilt_touchdown_deg;
    EXPECT_FALSE(res.outcome.off_deck_splashdown);
    EXPECT_LT(res.outcome.pos_error_m, 4.5);
}

TEST(GncLanding, AutonomousFdirOffshoreDivertOnCenterEngineFailure) {
    auto sc = sil::make_default_orbital_scenario();
    sc.guidance = icd::GuidanceAlgorithm::ZEM_ZEV;
    sc.offshore_abort_enabled = true;
    sc.sea_state.enable_asds = true;
    sc.sea_state.enforce_deck_bounds = true;
    sc.sched_engine_out_s = 3.0;
    sc.sched_engine_out_idx = 0; // Catastrophic center engine failure -> FDIR diverts offshore

    sil::SilRunner runner(sc);
    const auto res = runner.run_full(false);
    EXPECT_TRUE(res.outcome.offshore_divert_triggered);
    EXPECT_FALSE(res.outcome.success);
}

TEST(GncLanding, SupersonicEntryBurnReentryAndLz1Touchdown) {
    auto sc = sil::make_default_orbital_scenario();
    sc.guidance = icd::GuidanceAlgorithm::LCVX;
    sc.burn_profile = icd::BurnProfile::BURN_1_3_1;
    sc.vehicle.enable_entry_burn = true;
    sc.vehicle.entry_burn_start_alt_m = 13200.0;
    sc.vehicle.entry_burn_stop_mach = 1.45;
    sc.vehicle.initial_propellant_kg = 18500.0;
    sc.vehicle.propellant_capacity_kg = 18500.0;
    sc.initial_conditions.pos_l = Vec3(1550.0, -900.0, 15000.0);
    sc.initial_conditions.vel_l = Vec3(-70.0, 40.0, -610.0);
    sc.initial_conditions.rpy_deg = Vec3(1.0, -4.0, 2.0);
    sc.wind.mean_wind_ground_l = Vec3(7.25, 3.38, 0.0);
    sc.wind.wind_shear_per_km = 8.5;
    sc.max_sim_time_s = 220.0;
    sc.seed = 902;

    sil::SilRunner runner(sc);
    const auto res = runner.run_full(true, 10);
    bool saw_entry_burn = false;
    for (const auto& f : res.frames) {
        if (f.fsw.mode == icd::FlightMode::ENTRY_BURN) saw_entry_burn = true;
    }
    EXPECT_TRUE(saw_entry_burn);
    EXPECT_TRUE(res.outcome.sonic_boom_occurred);
    EXPECT_GT(res.outcome.max_temp_grid_fin_k, 650.0); // Glowing titanium grid fins (> 377 C)
    EXPECT_TRUE(res.outcome.success) << res.outcome.failure_reason
                                     << " err=" << res.outcome.pos_error_m
                                     << " vz=" << res.outcome.vz_touchdown_m_s;
    EXPECT_LT(res.outcome.pos_error_m, 4.5);
}

TEST(GncLanding, StructuralBendingModeWithNotchFilterStability) {
    auto sc = sil::make_default_orbital_scenario();
    sc.guidance = icd::GuidanceAlgorithm::LCVX;
    sc.vehicle.enable_flex_mode = true;
    sc.vehicle.enable_notch_filter = true;
    sc.seed = 42;

    sil::SilRunner runner(sc);
    const auto res = runner.run_full(true, 5);
    bool saw_notch = false;
    for (const auto& f : res.frames) {
        if (f.fsw.notch_filter_active) saw_notch = true;
    }
    EXPECT_TRUE(saw_notch);
    EXPECT_GT(res.outcome.max_flex_deflection_mm, 1.0);
    EXPECT_TRUE(res.outcome.success) << res.outcome.failure_reason;
    EXPECT_LT(res.outcome.pos_error_m, 3.0);
}

TEST(GncLanding, OpticalTrnPrecisionLandingDuringExtendedGnssBlackout) {
    auto sc = sil::make_default_orbital_scenario();
    sc.guidance = icd::GuidanceAlgorithm::LCVX;
    sc.sensors.enable_trn = true;
    sc.sensors.gnss_dropout_start_s = 4.0;
    sc.sensors.gnss_dropout_duration_s = 12.0; // Extended 12 s total GPS blackout!
    sc.seed = 314;

    sil::SilRunner runner(sc);
    const auto res = runner.run_full(false);
    EXPECT_GT(res.outcome.trn_lock_pct, 25.0);
    EXPECT_TRUE(res.outcome.success) << res.outcome.failure_reason
                                     << " err=" << res.outcome.pos_error_m;
    EXPECT_LT(res.outcome.pos_error_m, 2.5);
}

TEST(GncLanding, DualTankLoxRp1AndBackpressureDeltaVClosure) {
    auto sc = sil::make_default_orbital_scenario();
    sc.guidance = icd::GuidanceAlgorithm::ZEM_ZEV;
    sc.seed = 77;

    sil::SilRunner runner(sc);
    const auto res = runner.run_full(true, 10);
    ASSERT_FALSE(res.frames.empty());
    const auto& f0 = res.frames.front().truth;
    EXPECT_NEAR(f0.lox_mass_kg + f0.rp1_mass_kg, f0.propellant_kg, 1e-3);
    EXPECT_GT(res.outcome.dv_backpressure_loss_m_s, 1.0);
    EXPECT_GT(res.outcome.dv_ideal_m_s, res.outcome.dv_gravity_loss_m_s);
}

TEST(GncLanding, TradeStudyEngineDeterministicSweepAndReplay) {
    auto sc = sil::make_default_orbital_scenario();
    sc.guidance = icd::GuidanceAlgorithm::ZEM_ZEV;
    sil::TradeStudyConfig tc;
    tc.x_param = "wind_speed";
    tc.x_values = {3.0, 9.0};
    tc.y_param = "propellant_kg";
    tc.y_values = {6000.0, 8000.0};

    const auto study = sil::TradeStudyEngine::run(sc, tc);
    ASSERT_EQ(study.total_cells, 4);
    EXPECT_EQ(study.pass_count, 4);

    const auto rep = sil::TradeStudyEngine::replay_cell(sc, tc, 1, 0);
    EXPECT_TRUE(rep.outcome.success);
    EXPECT_NEAR(rep.outcome.pos_error_m, study.cells[2].outcome.pos_error_m, 1e-6);
}

TEST(GncLanding, HighAltitudeGridFinsSavePropellantAndReduceIgnMiss) {
    auto make_reentry = [](bool has_fins) {
        auto sc = sil::make_default_orbital_scenario();
        sc.guidance = icd::GuidanceAlgorithm::LCVX;
        sc.burn_profile = icd::BurnProfile::BURN_1_3_1;
        sc.sea_state.enable_asds = true;
        sc.sea_state.sea_state = 0;
        sc.sea_state.enforce_deck_bounds = true;
        sc.sea_state.deck_motion_feedforward = true;
        sc.offshore_abort_enabled = true;
        sc.vehicle.has_grid_fins = has_fins;
        sc.vehicle.enable_entry_burn = true;
        sc.vehicle.entry_burn_start_alt_m = 15800.0;
        sc.vehicle.entry_burn_stop_mach = 1.55;
        sc.vehicle.enable_flex_mode = true;
        sc.vehicle.enable_notch_filter = true;
        sc.sensors.enable_trn = true;
        sc.vehicle.initial_propellant_kg = 19500.0;
        sc.vehicle.propellant_capacity_kg = 19500.0;
        sc.initial_conditions.pos_l = Vec3(1650.0, -950.0, 18000.0);
        sc.initial_conditions.vel_l = Vec3(-76.0, 44.0, -680.0);
        sc.initial_conditions.rpy_deg = Vec3(0.0, -4.0, 0.0);
        sc.wind.mean_wind_ground_l = Vec3(6.5 * std::cos(25.0 * kDeg2Rad),
                                           6.5 * std::sin(25.0 * kDeg2Rad), 0.0);
        sc.wind.wind_shear_per_km = 8.5;
        sc.wind.turbulence_intensity = 1.6;
        sc.max_sim_time_s = 220.0;
        sc.seed = 901;
        return sc;
    };

    auto run_and_measure = [&](bool has_fins) {
        sil::SilRunner runner(make_reentry(has_fins));
        const auto res = runner.run_full(true, 10);
        double ign_dr = 1e9;
        for (const auto& f : res.frames) {
            if (f.fsw.mode == icd::FlightMode::POWERED_DESCENT) {
                ign_dr = std::hypot(f.truth.pos_l.x(), f.truth.pos_l.y());
                break;
            }
        }
        return std::make_pair(res.outcome, ign_dr);
    };

    const auto [out_fins, ign_dr_fins] = run_and_measure(true);
    const auto [out_nofins, ign_dr_nofins] = run_and_measure(false);

    EXPECT_TRUE(out_fins.success) << out_fins.failure_reason << " err=" << out_fins.pos_error_m;
    EXPECT_LT(out_fins.pos_error_m, 3.5);
    // Active high-altitude grid-fin predictor-corrector glide must save > 800 kg propellant
    // and cut horizontal miss at landing-burn ignition by > 40% compared to unguided fins-off coast!
    EXPECT_GT(out_nofins.propellant_used_kg - out_fins.propellant_used_kg, 800.0);
    EXPECT_LT(ign_dr_fins, 0.60 * ign_dr_nofins);
}

// =============================================================================
// Phase 3B Flight Computer (100 Hz FSW) Verification Tests (5 Dedicated Tests)
// =============================================================================

TEST(GncLanding, TmrTripleImuVoterIsolatesRunawayAndFrozenChannelsWithoutDegradingLanding) {
    auto sc = sil::make_default_orbital_scenario();
    sc.guidance = icd::GuidanceAlgorithm::LCVX;
    sc.sensors.perfect_sensors = false;
    sc.sched_imu_fault_s = 3.0;
    sc.sched_imu_fault_ch = 1;    // Fault IMU-B with violent +14 m/s^2 runaway step!
    sc.sched_imu_fault_type = 1;
    sc.seed = 42;

    sil::SilRunner runner(sc);
    const auto res = runner.run_full(true, 2);

    bool isolated_b = false;
    bool saw_fdir_imu = false;
    for (const auto& f : res.frames) {
        if (f.time_s >= 3.06 && f.fsw.imu_health_mask == 0x05u) isolated_b = true;
        if (f.fsw.fdir_flags & fsw::FDIR_IMU_FAULT) saw_fdir_imu = true;
    }
    EXPECT_TRUE(isolated_b);
    EXPECT_TRUE(saw_fdir_imu);
    EXPECT_LT(res.outcome.eskf_rms_pos_err_m, 1.5);
    EXPECT_TRUE(res.outcome.success) << res.outcome.failure_reason
                                     << " err=" << res.outcome.pos_error_m;
    EXPECT_LT(res.outcome.pos_error_m, 3.5);
}

TEST(GncLanding, ScpAeroDragConvexSolverRefinesTrajectoryAndCreditsDrag) {
    auto sc = sil::make_default_orbital_scenario();
    sc.guidance = icd::GuidanceAlgorithm::LCVX;
    sc.burn_profile = icd::BurnProfile::BURN_1_3_1;
    sc.vehicle.initial_propellant_kg = 9200.0;
    sc.initial_conditions.pos_l = Vec3(175.0, -110.0, 2250.0);
    sc.initial_conditions.vel_l = Vec3(-17.0, 10.0, -132.0);
    sc.seed = 131;

    sil::SilRunner runner(sc);
    const auto res = runner.run_full(true, 5);

    int max_scp_iters = 0;
    double max_scp_drag = 0.0;
    for (const auto& f : res.frames) {
        if (f.fsw.mode == icd::FlightMode::POWERED_DESCENT && f.fsw.lcvx_feasible) {
            max_scp_iters = std::max(max_scp_iters, f.fsw.scp_iters);
            max_scp_drag = std::max(max_scp_drag, f.fsw.scp_drag_credit_m_s);
        }
    }
    EXPECT_GE(max_scp_iters, 1);
    EXPECT_GT(max_scp_drag, 2.0);
    EXPECT_TRUE(res.outcome.success) << res.outcome.failure_reason
                                     << " err=" << res.outcome.pos_error_m;
    EXPECT_LT(res.outcome.pos_error_m, 3.0);
}

TEST(GncLanding, FtcsReconfigurableWlsSurvivesCrs16GridFinJamAndHydraulicLeak) {
    auto sc = sil::make_default_orbital_scenario();
    sc.guidance = icd::GuidanceAlgorithm::LCVX;
    sc.burn_profile = icd::BurnProfile::BURN_1_3_1;
    sc.sea_state.enable_asds = true;
    sc.sea_state.sea_state = 0;
    sc.sea_state.enforce_deck_bounds = true;
    sc.sea_state.deck_motion_feedforward = true;
    sc.offshore_abort_enabled = true;
    sc.vehicle.initial_propellant_kg = 10200.0;
    sc.initial_conditions.pos_l = Vec3(205.0, -130.0, 2650.0);
    sc.initial_conditions.vel_l = Vec3(-19.0, 12.0, -145.0);
    sc.initial_conditions.rpy_deg = Vec3(0.0, -6.0, 0.0);
    sc.wind.mean_wind_ground_l = Vec3(6.0 * std::cos(-35.0 * kDeg2Rad),
                                      6.0 * std::sin(-35.0 * kDeg2Rad), 0.0);
    sc.wind.wind_shear_per_km = 9.0;
    sc.wind.turbulence_intensity = 1.6;
    sc.sched_fin_jam_s = 4.5;
    sc.sched_fin_jam_idx = 0;
    sc.sched_fin_jam_deg = 14.0;
    sc.sched_hyd_leak_s = 4.5;
    sc.sched_hyd_leak_rate = 12.0;
    sc.seed = 1616;

    sil::SilRunner runner(sc);
    const auto res = runner.run_full(true, 5);

    bool detected_jam = false;
    bool engaged_ftcs = false;
    double max_roll_rate_deg_s = 0.0;
    for (const auto& f : res.frames) {
        if ((f.fsw.detected_fin_jam_mask & 0x01u) != 0u) detected_jam = true;
        if (f.fsw.ftcs_active) engaged_ftcs = true;
        max_roll_rate_deg_s = std::max(max_roll_rate_deg_s, std::abs(f.truth.omega_b.z()) * kRad2Deg);
    }
    EXPECT_TRUE(detected_jam);
    EXPECT_TRUE(engaged_ftcs);
    EXPECT_LT(max_roll_rate_deg_s, 18.0); // FTCS suppresses CRS-16 48.5 deg/s spin down to benign rate!
    EXPECT_TRUE(res.outcome.success) << res.outcome.failure_reason
                                     << " err=" << res.outcome.pos_error_m
                                     << " vz=" << res.outcome.vz_touchdown_m_s
                                     << " tilt=" << res.outcome.tilt_touchdown_deg;
    EXPECT_LT(res.outcome.pos_error_m, 5.0);
}

TEST(GncLanding, AdaptiveGncEstimatesThrustLossOnlineAndLandsSafely) {
    auto sc = sil::make_default_orbital_scenario();
    sc.guidance = icd::GuidanceAlgorithm::LCVX;
    sc.sensors.perfect_sensors = false;
    sc.seed = 42;

    sil::SilRunner runner(sc);
    icd::TelemetryFrame fr;
    bool injected = false;
    double min_eta_est = 1.0;
    while (runner.step_fsw_tick(&fr)) {
        if (!injected && fr.time_s >= 5.0) {
            injected = true;
            runner.inject_thrust_loss(0.18); // -18% thrust loss mid-burn!
        }
        if (fr.time_s >= 6.5) {
            min_eta_est = std::min(min_eta_est, fr.fsw.thrust_eff_est);
        }
    }
    const auto out = runner.evaluate_outcome();
    EXPECT_LT(min_eta_est, 0.89); // Online IMU estimator adapts downward toward 0.82!
    EXPECT_TRUE(out.success) << out.failure_reason
                             << " err=" << out.pos_error_m
                             << " vz=" << out.vz_touchdown_m_s;
    EXPECT_LT(out.pos_error_m, 4.5);
}

TEST(GncLanding, FullRtlsSpaceMissionFromMeco70kmFlipBoostbackEntryToLz1) {
    auto sc = sil::make_default_orbital_scenario();
    sc.guidance = icd::GuidanceAlgorithm::LCVX;
    sc.burn_profile = icd::BurnProfile::BURN_1_3_1;
    sc.vehicle.enable_entry_burn = true;
    sc.vehicle.entry_burn_start_alt_m = 22000.0;
    sc.vehicle.entry_burn_stop_mach = 1.55;
    sc.vehicle.enable_spherical_earth = true;
    sc.vehicle.initial_propellant_kg = 38000.0;
    sc.vehicle.propellant_capacity_kg = 38000.0;
    sc.initial_conditions.start_from_meco = true;
    sc.initial_conditions.pos_l = Vec3(22000.0, -1200.0, 68000.0);
    sc.initial_conditions.vel_l = Vec3(420.0, -12.0, 380.0);
    sc.initial_conditions.rpy_deg = Vec3(0.0, 48.0, 0.0);
    sc.initial_conditions.omega_deg_s = Vec3::Zero();
    sc.wind.mean_wind_ground_l = Vec3(5.0, -2.5, 0.0);
    sc.wind.wind_shear_per_km = 6.0;
    sc.max_sim_time_s = 360.0;
    sc.seed = 7070;

    sil::SilRunner runner(sc);
    const auto res = runner.run_full(true, 20);

    bool saw_sep = false, saw_flip = false, saw_bb = false, saw_exo = false, saw_entry = false, saw_pwr = false;
    for (const auto& f : res.frames) {
        if (f.fsw.mode == icd::FlightMode::STAGE_SEP) saw_sep = true;
        if (f.fsw.mode == icd::FlightMode::FLIP_MANEUVER) saw_flip = true;
        if (f.fsw.mode == icd::FlightMode::BOOSTBACK_BURN) saw_bb = true;
        if (f.fsw.mode == icd::FlightMode::EXOATMO_COAST) saw_exo = true;
        if (f.fsw.mode == icd::FlightMode::ENTRY_BURN) saw_entry = true;
        if (f.fsw.mode == icd::FlightMode::POWERED_DESCENT) saw_pwr = true;
    }
    EXPECT_TRUE(saw_sep);
    EXPECT_TRUE(saw_flip);
    EXPECT_TRUE(saw_bb);
    EXPECT_TRUE(saw_exo);
    EXPECT_TRUE(saw_entry);
    EXPECT_TRUE(saw_pwr);
    EXPECT_TRUE(res.outcome.success) << res.outcome.failure_reason
                                     << " err=" << res.outcome.pos_error_m
                                     << " vz=" << res.outcome.vz_touchdown_m_s
                                     << " prop_rem=" << res.outcome.propellant_remaining_kg;
    EXPECT_LT(res.outcome.pos_error_m, 5.0);
}
