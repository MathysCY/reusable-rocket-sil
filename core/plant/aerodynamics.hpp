#pragma once

#include "atmosphere_wind.hpp"
#include "icd_packets.hpp"

namespace rocket::plant {

struct AeroOutput {
    Vec3 force_b = Vec3::Zero();
    Vec3 torque_b = Vec3::Zero();
    double dynamic_pressure_pa = 0.0;
    double mach = 0.0;
    double aoa_rad = 0.0;
};

class Aerodynamics {
public:
    explicit Aerodynamics(const icd::VehicleParams& params);

    AeroOutput compute(const Vec3& vel_l,
                       const Vec3& wind_l,
                       const Quat& quat_lb,
                       const Vec3& omega_b,
                       double mass_kg,
                       const AtmoState& atmo) const;

private:
    icd::VehicleParams params_;
};

} // namespace rocket::plant
