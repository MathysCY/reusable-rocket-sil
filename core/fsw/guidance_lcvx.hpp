#pragma once

#include "guidance_zemzev.hpp"
#include "icd_packets.hpp"
#include "navigation_eskf.hpp"
#include <vector>

namespace rocket::fsw {

/// Lossless Convexification (Acikmese & Ploen) Powered Descent Guidance
/// Solves fuel-optimal 3-DoF SOCP with non-convex thrust bounds [Tmin, Tmax],
/// max tilt pointing cone, glideslope cone, and variable time-of-flight tf
/// via Embedded Conic Solver (ECOS) in receding-horizon MPC mode.
class GuidanceLCvx {
public:
    explicit GuidanceLCvx(const icd::VehicleParams& vp);

    /// Replan periodically at ~2 Hz and interpolate optimal control + tracking feedback at 100 Hz
    GuidanceOutput compute(const NavState& nav,
                           const Vec3& target_pad_l,
                           icd::FlightMode mode,
                           GuidanceZemZev& fallback_zemzev);

    void reset();

private:
    struct PlanSolution {
        bool feasible = false;
        double start_time_s = 0.0;
        double tf_s = 0.0;
        double final_log_mass = 0.0;
        double solve_ms = 0.0;
        std::vector<Vec3> r_nodes;
        std::vector<Vec3> v_nodes;
        std::vector<Vec3> u_nodes;
        std::vector<double> sigma_nodes;
    };

    PlanSolution solve_fixed_tf(const Vec3& r0, const Vec3& v0, double m0,
                                const Vec3& rf, const Vec3& vf,
                                double tf, double max_tilt_rad,
                                double glideslope_deg) const;

    PlanSolution solve_optimal_tf(const Vec3& r0, const Vec3& v0, double m0,
                                  const Vec3& rf, const Vec3& vf,
                                  double t_guess, double max_tilt_rad,
                                  double glideslope_deg) const;

    icd::VehicleParams vp_;
    PlanSolution active_plan_;
    double last_replan_time_s_ = -100.0;
};

} // namespace rocket::fsw
