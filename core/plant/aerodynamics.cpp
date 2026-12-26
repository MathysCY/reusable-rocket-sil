#include "aerodynamics.hpp"
#include <cmath>

namespace rocket::plant {

Aerodynamics::Aerodynamics(const icd::VehicleParams& params) : params_(params) {}

AeroOutput Aerodynamics::compute(const Vec3& vel_l,
                                 const Vec3& wind_l,
                                 const Quat& quat_lb,
                                 const Vec3& omega_b,
                                 double mass_kg,
                                 const AtmoState& atmo) const {
    AeroOutput out;
    const Vec3 v_rel_l = vel_l - wind_l;
    const double speed = v_rel_l.norm();
    out.dynamic_pressure_pa = 0.5 * atmo.density_kg_m3 * speed * speed;
    out.mach = speed / std::max(atmo.speed_of_sound_m_s, 1.0);

    if (speed < 1e-4 || atmo.density_kg_m3 < 1e-9) {
        return out;
    }

    const Mat3 R_lb = quat_lb.toRotationMatrix();
    const Vec3 v_b = R_lb.transpose() * v_rel_l;

    // Angle of attack relative to longitudinal axis (0 when aligned with ascent or tail-first descent)
    const double v_perp_mag = std::hypot(v_b.x(), v_b.y());
    out.aoa_rad = std::atan2(v_perp_mag, std::abs(v_b.z()));

    // Transonic wave drag peak around Mach 1.05
    const double transonic_bump = 0.55 * std::exp(-std::pow((out.mach - 1.05) / 0.25, 2));
    const double cd_axial = params_.cd_axial_base * (1.0 + transonic_bump);

    // Smooth axial drag (opposes axial airspeed component)
    const double fz = -0.5 * atmo.density_kg_m3 * params_.ref_area_m2 * cd_axial * std::abs(v_b.z()) * v_b.z();

    // Lateral/normal force: slender-body normal force + crossflow cylinder drag
    const double side_area = params_.height_m * params_.diameter_m;
    const double lat_coeff = params_.cn_alpha * params_.ref_area_m2 * std::abs(v_b.z())
                           + params_.cd_lateral * side_area * v_perp_mag;
    const double fx = -0.5 * atmo.density_kg_m3 * lat_coeff * v_b.x();
    const double fy = -0.5 * atmo.density_kg_m3 * lat_coeff * v_b.y();

    out.force_b = Vec3(fx, fy, fz);

    // Torque due to center-of-pressure offset from instantaneous CG
    const double z_cg = params_.cg_z_from_nozzle(mass_kg);
    const Vec3 r_cp_b(0.0, 0.0, params_.cp_z_m - z_cg);
    out.torque_b = r_cp_b.cross(out.force_b);

    // Aerodynamic rotational damping (pitch/yaw rates damped by cylinder length)
    const double damp_factor = 0.06 * out.dynamic_pressure_pa * side_area * params_.height_m
                             / std::max(speed, 10.0);
    out.torque_b.x() -= damp_factor * omega_b.x();
    out.torque_b.y() -= damp_factor * omega_b.y();
    out.torque_b.z() -= 0.02 * damp_factor * omega_b.z();

    return out;
}

} // namespace rocket::plant
