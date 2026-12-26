#pragma once

#include "icd_packets.hpp"
#include "navigation_eskf.hpp"
#include <vector>

namespace rocket::fsw {

struct GuidanceOutput {
    Vec3 accel_cmd_l = Vec3(0.0, 0.0, kGravity0); // Specific thrust acceleration command [m/s^2]
    double t_go_s = 0.0;
    double max_tilt_rad = 28.0 * kDeg2Rad;
    bool request_ignition = false;
    bool feasible = true;
    double solver_time_ms = 0.0;
    std::vector<Vec3> planned_path_l;
};

class GuidanceZemZev {
public:
    explicit GuidanceZemZev(const icd::VehicleParams& vp);

    /// Compute coast-phase hoverslam ignition decision
    bool should_ignite(const NavState& nav, const Vec3& target_pad_l) const;

    /// Compute Powered Descent or Terminal Guidance specific thrust acceleration command
    GuidanceOutput compute(const NavState& nav,
                           const Vec3& target_pad_l,
                           icd::FlightMode mode);

    void reset();

private:
    double estimate_t_go(const Vec3& r, const Vec3& v, const Vec3& rf, const Vec3& vf,
                         double a_min, double a_max) const;

    icd::VehicleParams vp_;
    double last_t_go_s_ = 25.0;
    bool t_go_initialized_ = false;
};

} // namespace rocket::fsw
