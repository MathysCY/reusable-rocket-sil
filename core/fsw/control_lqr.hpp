#pragma once

#include "icd_packets.hpp"
#include "navigation_eskf.hpp"

namespace rocket::fsw {

struct ControlOutput {
    icd::ActuatorCommand cmd;
    Quat quat_cmd_lb = Quat::Identity();
    Vec3 thrust_cmd_l = Vec3::Zero();
};

/// Tilt-Prioritized Quaternion Attitude + Gain-Scheduled LQR Rate Controller
/// with TVC/RCS Control Allocation and Conditional Integral Anti-Windup
class ControlLQR {
public:
    explicit ControlLQR(const icd::VehicleParams& vp);

    ControlOutput compute(double dt,
                          uint64_t tick_id,
                          const NavState& nav,
                          const Vec3& accel_cmd_l,
                          double max_tilt_rad,
                          bool engine_ignition,
                          bool deploy_legs,
                          double target_yaw_rad = 0.0);

    void reset();

private:
    icd::VehicleParams vp_;
    Vec2 att_integral_xy_ = Vec2::Zero(); // Integral wind/TVC-bias rejection in body X/Y
};

} // namespace rocket::fsw
