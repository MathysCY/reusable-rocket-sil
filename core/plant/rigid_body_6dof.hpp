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
    Vec2 slosh_xy = Vec2::Zero();   // Lateral liquid slosh displacement in Body X/Y [m]
    Vec2 slosh_vxy = Vec2::Zero();  // Lateral liquid slosh velocity in Body X/Y [m/s]
    Vec2 flex_xy = Vec2::Zero();    // 1st lateral structural bending modal deflection [m]
    Vec2 flex_vxy = Vec2::Zero();   // 1st lateral structural bending modal velocity [m/s]
    double pogo_z = 0.0;            // 1st longitudinal structural POGO modal displacement [m]
    double pogo_vz = 0.0;           // 1st longitudinal structural POGO modal velocity [m/s]
};

struct RigidBodyDerivatives {
    Vec3 dp = Vec3::Zero();
    Vec3 dv = Vec3::Zero();
    Vec4 dq_wxyz = Vec4::Zero();
    Vec3 domega = Vec3::Zero();
    double dm = 0.0;
    Vec2 dslosh_xy = Vec2::Zero();
    Vec2 dslosh_vxy = Vec2::Zero();
    Vec2 dflex_xy = Vec2::Zero();
    Vec2 dflex_vxy = Vec2::Zero();
    double dpogo_z = 0.0;
    double dpogo_vz = 0.0;
};

class RigidBody6DoF {
public:
    RigidBody6DoF(const icd::VehicleParams& params,
                  const icd::WindConfig& wind_cfg,
                  uint64_t seed = 12345,
                  const icd::SeaStateConfig& sea_cfg = icd::SeaStateConfig{});

    void initialize(const icd::InitialConditions& ic);
    void set_state(const RigidBodyState& s);

    /// Step physics by dt [s] using 4th-order Runge-Kutta (RK4)
    void step(double dt, const icd::ActuatorCommand& cmd);

    /// Runtime disturbance & fault injection (live web SIL)
    void inject_gust(double duration_s, const Vec3& peak_l);
    void set_tvc_bias(double bias_y_rad, double bias_z_rad);
    void set_thrust_scale(double scale);
    void fail_engine(int engine_index);
    void jam_grid_fin(int fin_index, double jam_angle_deg, bool use_current_angle = false);
    void inject_hydraulic_leak(double leak_rate_bar_s);
    void inject_tank_pressure_leak(double leak_rate_bar_s);
    void inject_pogo_fault(bool enabled);

    const RigidBodyState& state() const { return state_; }
    double sim_time_s() const { return time_s_; }
    const Vec3& accel_cg_l() const { return last_accel_cg_l_; }
    const Vec3& alpha_b() const { return last_alpha_b_; }
    const Vec3& gravity_l() const { return last_gravity_l_; }
    Vec3 specific_force_l() const { return last_accel_cg_l_ - last_gravity_l_ - last_coriolis_l_; }
    bool leg_contact_switch() const { return last_contact_.leg_switch; }
    bool body_struck_ground() const { return last_contact_.body_struck_ground; }
    bool off_deck_splashdown() const { return last_contact_.off_deck_splashdown; }
    int legs_in_contact() const { return last_contact_.legs_in_contact; }
    double thrust_scale() const { return actuators_.thrust_scale(); }
    uint16_t engine_health_mask() const { return actuators_.engine_health_mask(); }
    const icd::AsdsDeckState& deck_state() const { return last_deck_; }
    const icd::SeaStateConfig& sea_config() const { return sea_cfg_; }
    const icd::VehicleParams& params() const { return params_; }
    const AtmoState& last_atmo() const { return last_atmo_; }
    const AeroOutput& last_aero() const { return last_aero_; }
    const Vec3& last_wind_l() const { return last_wind_l_; }
    double actual_throttle() const { return actuators_.state().throttle; }
    uint16_t active_engines_mask() const { return actuators_.state().active_engines_mask; }
    double leg_deploy_progress() const { return actuators_.state().leg_deploy_progress; }
    const std::array<double, 4>& actual_grid_fins_rad() const { return actuators_.state().grid_fins_rad; }
    double hyd_pressure_bar() const { return actuators_.state().hyd_pressure_bar; }
    Vec3 flex_imu_gyro_coupling_b() const;
    icd::PlantTruthTelemetry telemetry() const;

private:
    struct EvalCache {
        AtmoState atmo;
        Vec3 wind_l = Vec3::Zero();
        AeroOutput aero;
        PropulsionOutput prop;
        GroundContactOutput contact;
        icd::AsdsDeckState deck;
        Vec3 grav_l = Vec3(0.0, 0.0, -kGravity0);
        Vec3 coriolis_l = Vec3::Zero();
        double geodetic_alt_m = 0.0;
        double pogo_accel_m_s2 = 0.0;
        double pogo_thrust_scale = 1.0;
    };

    RigidBodyDerivatives evaluate_derivatives(const RigidBodyState& s,
                                              double t,
                                              EvalCache* cache_out = nullptr,
                                              bool update_crush = false);
    static RigidBodyState add_scaled(const RigidBodyState& s, const RigidBodyDerivatives& k, double h);

    icd::VehicleParams params_;
    icd::SeaStateConfig sea_cfg_;
    AtmosphereWind atmo_wind_;
    Aerodynamics aero_;
    PropulsionActuators actuators_;
    GroundContact contact_;

    RigidBodyState state_;
    double time_s_ = 0.0;

    // Cumulative Delta-V loss budget [m/s]
    double dv_ideal_ = 0.0;
    double dv_grav_loss_ = 0.0;
    double dv_drag_loss_ = 0.0;
    double dv_steer_loss_ = 0.0;
    double dv_backpress_loss_ = 0.0;

    // Thermal ODE states & transonic sonic boom detector
    double temp_tps_k_ = 295.0;
    double temp_grid_fin_k_ = 295.0;
    double heat_load_mj_m2_ = 0.0;
    double prev_mach_ = 0.0;
    double sonic_boom_timer_s_ = 0.0;
    double sonic_boom_overpressure_pa_ = 0.0;

    // Cached diagnostics at current state (for sensors & telemetry)
    AtmoState last_atmo_;
    Vec3 last_accel_cg_l_ = Vec3::Zero();
    Vec3 last_alpha_b_ = Vec3::Zero();
    Vec3 last_gravity_l_ = Vec3(0.0, 0.0, -kGravity0);
    Vec3 last_wind_l_ = Vec3::Zero();
    AeroOutput last_aero_;
    PropulsionOutput last_prop_;
    GroundContactOutput last_contact_;
    icd::AsdsDeckState last_deck_;
    double last_geodetic_alt_m_ = 0.0;
    Vec3 last_coriolis_l_ = Vec3::Zero();
    double last_coriolis_accel_m_s2_ = 0.0;
    double last_pogo_accel_g_ = 0.0;
    double prev_thrust_mag_n_ = 0.0;
    double last_thrust_dot_n_s_ = 0.0;
    bool pogo_fault_active_ = false;
};

} // namespace rocket::plant
