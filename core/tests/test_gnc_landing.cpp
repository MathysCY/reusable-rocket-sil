#include <gtest/gtest.h>
#include "sil_runner.hpp"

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
