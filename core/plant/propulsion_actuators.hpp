#pragma once

#include "atmosphere_wind.hpp"
#include "icd_packets.hpp"
#include <array>

namespace rocket::plant {

struct ActuatorState {
    double throttle = 0.0;          // Center engine actual throttle [0..1]
    double outer_throttle[2] = {0.0, 0.0}; // Outer pair (bits 1 and 5) throttles [0..1]
    double turbopump_speed[3] = {0.0, 0.0, 0.0}; // Nonlinear turbopump RPM [0..1.05] (center, +X, -X)
    double chamber_pressure_bar = 0.0; // Instantaneous rated chamber pressure [bar]
    double tank_pressure_bar = 3.4;    // COPV Helium regulated LOX/RP-1 ullage pressure [bar]
    bool cavitation_active = false;    // Low-NPSH turbopump cavitation flag
    double cavitation_scale = 1.0;     // Instantaneous cavitation thrust multiplier
    double hyd_pressure_bar = 210.0;   // Shared Grid-Fin / TVC hydraulic circuit pressure [bar]
    uint16_t active_engines_mask = 0;
    double tea_teb_timer_s = 0.0;   // Counts down from tea_teb_duration_s on new ignition
    double tea_teb_flash = 0.0;     // 0..1 intensity
    bool prev_ignition = false;

    double gimbal_y_rad = 0.0;
    double gimbal_y_rate = 0.0;
    double gimbal_z_rad = 0.0;
    double gimbal_z_rate = 0.0;

    double rcs_torque_nm = 0.0;
    Vec2 rcs_coast_xy_nm = Vec2::Zero();
    double rcs_prop_used_kg = 0.0;

    std::array<double, 4> grid_fins_rad = {0.0, 0.0, 0.0, 0.0};
    double grid_fin_deploy = 1.0;   // 0 = folded flush, 1 = deployed
    uint8_t grid_fin_jam_mask = 0;  // 4-bit mask of mechanically jammed Grid Fins (CRS-16)
    std::array<double, 4> grid_fin_jam_rad = {0.0, 0.0, 0.0, 0.0};

    double leg_deploy_progress = 0.0;
    bool legs_latched = false;
};

struct PropulsionOutput {
    Vec3 force_b = Vec3::Zero();
    Vec3 torque_b = Vec3::Zero();
    double thrust_mag_n = 0.0;
    double thrust_vac_n = 0.0;
    double backpressure_loss_n = 0.0;
    double mass_dot_kg_s = 0.0;
    double rcs_mass_dot_kg_s = 0.0;
    double rcs_torque_nm = 0.0;
    Vec2 rcs_coast_xy_nm = Vec2::Zero();
    double eff_gimbal_y_rad = 0.0;
    double eff_gimbal_z_rad = 0.0;
    uint16_t active_engines_mask = 0;
    double chamber_pressure_bar = 0.0;
    double turbopump_rpm_pct = 0.0;
};

class PropulsionActuators {
public:
    explicit PropulsionActuators(const icd::VehicleParams& params);

    /// Step continuous actuator dynamics by dt [s] (q_pa & axial_g drive hydraulic blowback & NPSH cavitation)
    void step(double dt,
              const icd::ActuatorCommand& cmd,
              double propellant_kg,
              double dynamic_pressure_pa = 0.0,
              double axial_g_load = 1.0);

    /// Evaluate instantaneous propulsion forces, torques, and propellant burn rate
    PropulsionOutput evaluate(double mass_kg, const AtmoState& atmo, double pogo_thrust_scale = 1.0) const;

    const ActuatorState& state() const { return state_; }
    void reset(bool start_legs_deployed = false, bool start_fins_folded = false);
    void set_tvc_bias(double bias_y_rad, double bias_z_rad);
    void set_thrust_scale(double scale);
    void fail_engine(int engine_index); // 0 = center, 1 = outer +X, 5 = outer -X
    void jam_grid_fin(int fin_index, double jam_angle_rad, bool use_current_angle = false);
    void inject_hydraulic_leak(double leak_rate_bar_s);
    void inject_tank_pressure_leak(double leak_rate_bar_s);
    double thrust_scale() const { return thrust_scale_; }
    uint16_t engine_health_mask() const { return engine_health_mask_; }
    uint16_t failed_engines_mask() const { return static_cast<uint16_t>(~engine_health_mask_ & 0x1FFu); }

private:
    icd::VehicleParams params_;
    ActuatorState state_;
    double thrust_scale_ = 1.0;
    uint16_t engine_health_mask_ = 0x1FFu;
    double hyd_leak_rate_bar_s_ = 0.0;
    double tank_leak_rate_bar_s_ = 0.0;
    double cav_phase_rad_ = 0.0;
};

} // namespace rocket::plant
