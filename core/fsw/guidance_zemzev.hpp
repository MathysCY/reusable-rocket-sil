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
    int ecos_iter = 0;
    int ecos_exitflag = 0;
    double ecos_pres = 0.0;
    double ecos_dres = 0.0;
    double lcvx_relax_gap = 0.0;
    int scp_iters = 0;
    double scp_step_norm = 0.0;
    double scp_drag_credit_m_s = 0.0;
    std::vector<Vec3> planned_path_l;
};

class GuidanceZemZev {
public:
    explicit GuidanceZemZev(const icd::VehicleParams& vp);

    /// Compute coast-phase hoverslam ignition decision
    bool should_ignite(const NavState& nav,
                       const Vec3& target_pad_l,
                       icd::BurnProfile burn_profile = icd::BurnProfile::SINGLE_ENGINE,
                       uint16_t engine_health_mask = 0x1FFu) const;

    /// Compute Powered Descent or Terminal Guidance specific thrust acceleration command
    GuidanceOutput compute(const NavState& nav,
                           const Vec3& target_pad_l,
                           icd::FlightMode mode,
                           double deck_heave_m = 0.0,
                           double deck_heave_vel_m_s = 0.0,
                           int num_engines_active = 1);

    void reset();

private:
    double estimate_t_go(const Vec3& r, const Vec3& v, const Vec3& rf, const Vec3& vf,
                         double a_min, double a_max) const;

    icd::VehicleParams vp_;
    double last_t_go_s_ = 25.0;
    bool t_go_initialized_ = false;
};

} // namespace rocket::fsw
