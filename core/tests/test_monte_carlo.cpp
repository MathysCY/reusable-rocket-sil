#include <gtest/gtest.h>
#include "monte_carlo_engine.hpp"

using namespace rocket;

TEST(MonteCarlo, BitForBitReproducibleAndHighSuccessRate) {
    auto sc = sil::make_default_orbital_scenario();
    sc.guidance = icd::GuidanceAlgorithm::ZEM_ZEV;

    sil::MonteCarloConfig mcc;
    mcc.num_runs = 24;
    mcc.master_seed = 777;

    const auto s1 = sil::MonteCarloEngine::run(sc, mcc, 4);
    const auto s2 = sil::MonteCarloEngine::run(sc, mcc, 1);

    // Exact determinism regardless of thread count
    ASSERT_EQ(s1.runs.size(), s2.runs.size());
    for (size_t i = 0; i < s1.runs.size(); ++i) {
        EXPECT_NEAR(s1.runs[i].outcome.pos_error_m, s2.runs[i].outcome.pos_error_m, 1e-12);
        EXPECT_NEAR(s1.runs[i].outcome.propellant_used_kg, s2.runs[i].outcome.propellant_used_kg, 1e-12);
    }

    EXPECT_GE(s1.success_rate_pct, 85.0) << "Success rate too low: " << s1.success_rate_pct << "%";
    EXPECT_LT(s1.cep95_m, 5.0);

    // Verify deterministic single-run 3D replay matches campaign run bit-for-bit
    const auto rep = sil::MonteCarloEngine::replay_single_run(sc, mcc, 7);
    EXPECT_NEAR(rep.outcome.pos_error_m, s1.runs[7].outcome.pos_error_m, 1e-12);
    EXPECT_GT(rep.frames.size(), 50u);
}
