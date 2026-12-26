#pragma once

#include "atmosphere_wind.hpp"
#include "icd_packets.hpp"

namespace rocket::plant {

struct ActuatorState {
    double throttle = 0.0;
    double gimbal_y_rad = 0.0;
    double gimbal_y_rate = 0.0;
    double gimbal_z_rad = 0.0;
    double gimbal_z_rate = 0.0;
    double rcs_torque_nm = 0.0;
    Vec2 rcs_coast_xy_nm = Vec2::Zero();
    double leg_deploy_progress = 0.0;
    bool legs_latched = false;
};

struct PropulsionOutput {
    Vec3 force_b = Vec3::Zero();
    Vec3 torque_b = Vec3::Zero();
    double thrust_mag_n = 0.0;
    double mass_dot_kg_s = 0.0;
    double rcs_torque_nm = 0.0;
    Vec2 rcs_coast_xy_nm = Vec2::Zero();
    double eff_gimbal_y_rad = 0.0;
    double eff_gimbal_z_rad = 0.0;
};

class PropulsionActuators {
public:
    explicit PropulsionActuators(const icd::VehicleParams& params);

    /// Step continuous actuator dynamics by dt [s]
    void step(double dt, const icd::ActuatorCommand& cmd, double propellant_kg);

    /// Evaluate instantaneous propulsion forces, torques, and propellant burn rate
    PropulsionOutput evaluate(double mass_kg, const AtmoState& atmo) const;

    const ActuatorState& state() const { return state_; }
    void reset();
    void set_tvc_bias(double bias_y_rad, double bias_z_rad);
    void set_thrust_scale(double scale);
    double thrust_scale() const { return thrust_scale_; }

private:
    icd::VehicleParams params_;
    ActuatorState state_;
    double thrust_scale_ = 1.0;
};

} // namespace rocket::plant
