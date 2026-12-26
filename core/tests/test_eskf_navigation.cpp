#include <gtest/gtest.h>
#include "sil_runner.hpp"

using namespace rocket;

TEST(EskfNavigation, ConvergesAndMaintainsBoundedConsistencyWithNoisySensors) {
    auto sc = sil::make_default_orbital_scenario();
    sc.sensors.perfect_sensors = false;
    sc.guidance = icd::GuidanceAlgorithm::ZEM_ZEV;
    sc.seed = 101;

    sil::SilRunner runner(sc);
    const auto res = runner.run_full(false);

    // ESKF RMS accuracy must stay tightly bounded throughout the full 6-DoF flight
    EXPECT_LT(res.outcome.eskf_rms_pos_err_m, 1.5);
    EXPECT_LT(res.outcome.eskf_rms_vel_err_m_s, 0.35);
    EXPECT_LT(res.outcome.eskf_rms_att_err_deg, 1.5);
    // 3-DoF position NEES should be well-calibrated (nominal expectation = 3.0)
    EXPECT_GT(res.outcome.mean_nees_pos, 0.2);
    EXPECT_LT(res.outcome.mean_nees_pos, 12.0);
}

TEST(EskfNavigation, SurvivesFiveSecondGnssDropoutAndLandsSafely) {
    auto sc = sil::make_default_orbital_scenario();
    sc.sensors.perfect_sensors = false;
    sc.sensors.gnss_dropout_start_s = 10.0;
    sc.sensors.gnss_dropout_duration_s = 5.0;
    sc.guidance = icd::GuidanceAlgorithm::ZEM_ZEV;
    sc.seed = 202;

    sil::SilRunner runner(sc);
    const auto res = runner.run_full(false);

    EXPECT_TRUE(res.outcome.success) << "Failed with reason: " << res.outcome.failure_reason
                                     << " pos_err=" << res.outcome.pos_error_m;
    EXPECT_LT(res.outcome.pos_error_m, 5.0);
}
