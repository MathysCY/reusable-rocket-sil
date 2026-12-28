#pragma once

#include "atmosphere_wind.hpp"
#include "icd_packets.hpp"
#include <array>

namespace rocket::plant {

struct AeroOutput {
    Vec3 force_b = Vec3::Zero();
    Vec3 torque_b = Vec3::Zero();
    double dynamic_pressure_pa = 0.0;
    double mach = 0.0;
    double aoa_rad = 0.0;
    double alpha_deg = 0.0;           // Signed pitch AoA [deg]
    double beta_deg = 0.0;            // Signed yaw sideslip [deg]
    double q_alpha_pa_deg = 0.0;      // Bending load q * AoA [Pa*deg]
    double heat_flux_kw_m2 = 0.0;     // Sutton-Graves blunt base stagnation heat flux [kW/m^2]
    double fin_heat_flux_kw_m2 = 0.0; // Grid-fin titanium leading-edge convective flux [kW/m^2]
    double static_margin_m = 0.0;     // Xcp(M) - Xcg [m]
    double srp_drag_factor = 1.0;     // Supersonic retropropulsion drag shielding multiplier
    // Phase 3A: Ground effect & Grid-Fin wake asymmetry
    double ground_effect_force_n = 0.0;
    double recirc_heat_flux_kw_m2 = 0.0;
    std::array<double, 4> fin_wake_eff = {1.0, 1.0, 1.0, 1.0};
    double aero_induced_roll_nm = 0.0;
};

class Aerodynamics {
public:
    explicit Aerodynamics(const icd::VehicleParams& params);

    AeroOutput compute(const Vec3& vel_l,
                       const Vec3& wind_l,
                       const Quat& quat_lb,
                       const Vec3& omega_b,
                       double mass_kg,
                       const AtmoState& atmo,
                       const std::array<double, 4>& grid_fins_rad = {0.0, 0.0, 0.0, 0.0},
                       double grid_fin_deploy = 0.0,
                       double thrust_mag_n = 0.0,
                       double leg_deploy = 0.0,
                       double altitude_nozzle_agl_m = 1000.0,
                       int active_engine_count = 0) const;

private:
    icd::VehicleParams params_;
};

} // namespace rocket::plant
