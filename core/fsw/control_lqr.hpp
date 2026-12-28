#pragma once

#include "icd_packets.hpp"
#include "navigation_eskf.hpp"

namespace rocket::fsw {

struct ControlOutput {
    icd::ActuatorCommand cmd;
    Quat quat_cmd_lb = Quat::Identity();
    Vec3 thrust_cmd_l = Vec3::Zero();
    double att_err_deg = 0.0;
    bool tvc_saturated = false;
    bool throttle_saturated = false;
    bool notch_filter_active = false;
    bool ftcs_active = false;
};

/// Tilt-Prioritized Quaternion Attitude + Gain-Scheduled LQR Rate Controller
/// with Digital Biquad Structural-Bending Notch Filter, FTCS WLS Allocation,
/// TVC, Active Grid Fins & Cold-Gas RCS
class ControlLQR {
public:
    explicit ControlLQR(const icd::VehicleParams& vp);

    ControlOutput compute(double dt,
                          uint64_t tick_id,
                          const NavState& nav,
                          const Vec3& accel_cmd_l,
                          double max_tilt_rad,
                          bool engine_ignition,
                          uint16_t engine_cmd_mask,
                          bool deploy_legs,
                          bool fold_grid_fins,
                          icd::FlightMode mode,
                          double target_yaw_rad = 0.0,
                          uint8_t detected_fin_jam_mask = 0u,
                          const std::array<double, 4>& fin_pos_meas_rad = {0.0, 0.0, 0.0, 0.0},
                          double hyd_pressure_meas_bar = 210.0);

    void set_notch_filter(bool enabled) { notch_enabled_ = enabled; }
    bool notch_filter_enabled() const { return notch_enabled_; }
    void reset();

private:
    struct BiquadState {
        double x1 = 0.0, x2 = 0.0;
        double y1 = 0.0, y2 = 0.0;
        bool primed = false;
        double step(double x, double f0_hz, double q_factor, double fs_hz);
        void reset() { x1 = x2 = y1 = y2 = 0.0; primed = false; }
    };

    icd::VehicleParams vp_;
    Vec2 att_integral_xy_ = Vec2::Zero(); // Integral wind/TVC-bias rejection in body X/Y
    bool notch_enabled_ = true;
    BiquadState notch_x_;
    BiquadState notch_y_;
};

} // namespace rocket::fsw
