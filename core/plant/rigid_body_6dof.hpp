#pragma once

#include "aerodynamics.hpp"
#include "atmosphere_wind.hpp"
#include "ground_contact.hpp"
#include "icd_packets.hpp"
#include "propulsion_actuators.hpp"

namespace rocket::plant {

struct RigidBodyState {
    Vec3 pos_l = Vec3::Zero();
    Vec3 vel_l = Vec3::Zero();
    Quat quat_lb = Quat::Identity();
    Vec3 omega_b = Vec3::Zero();
    double mass_kg = 0.0;
};

struct RigidBodyDerivatives {
    Vec3 dp = Vec3::Zero();
    Vec3 dv = Vec3::Zero();
    Vec4 dq_wxyz = Vec4::Zero();
    Vec3 domega = Vec3::Zero();
    double dm = 0.0;
};

class RigidBody6DoF {
public:
    RigidBody6DoF(const icd::VehicleParams& params,
                  const icd::WindConfig& wind_cfg,
                  uint64_t seed = 12345);

    void initialize(const icd::InitialConditions& ic);
    void set_state(const RigidBodyState& s);

    /// Step physics by dt [s] using 4th-order Runge-Kutta (RK4)
    void step(double dt, const icd::ActuatorCommand& cmd);

    /// Runtime disturbance injection (live web SIL)
    void inject_gust(double duration_s, const Vec3& peak_l);
    void set_tvc_bias(double bias_y_rad, double bias_z_rad);
    void set_thrust_scale(double scale);

    const RigidBodyState& state() const { return state_; }
    double sim_time_s() const { return time_s_; }
    const Vec3& accel_cg_l() const { return last_accel_cg_l_; }
    const Vec3& alpha_b() const { return last_alpha_b_; }
    const Vec3& gravity_l() const { return last_gravity_l_; }
    bool leg_contact_switch() const { return last_contact_.leg_switch; }
    bool body_struck_ground() const { return last_contact_.body_struck_ground; }
    const icd::VehicleParams& params() const { return params_; }
    icd::PlantTruthTelemetry telemetry() const;

private:
    RigidBodyDerivatives evaluate_derivatives(const RigidBodyState& s, double t) const;
    static RigidBodyState add_scaled(const RigidBodyState& s, const RigidBodyDerivatives& k, double h);

    icd::VehicleParams params_;
    AtmosphereWind atmo_wind_;
    Aerodynamics aero_;
    PropulsionActuators actuators_;
    GroundContact contact_;

    RigidBodyState state_;
    double time_s_ = 0.0;

    // Cached diagnostics at current state (for sensors & telemetry)
    Vec3 last_accel_cg_l_ = Vec3::Zero();
    Vec3 last_alpha_b_ = Vec3::Zero();
    Vec3 last_gravity_l_ = Vec3(0.0, 0.0, -kGravity0);
    Vec3 last_wind_l_ = Vec3::Zero();
    AeroOutput last_aero_;
    PropulsionOutput last_prop_;
    GroundContactOutput last_contact_;
};

} // namespace rocket::plant
