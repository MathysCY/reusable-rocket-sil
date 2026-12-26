#include "ground_contact.hpp"
#include <array>
#include <cmath>
#include <limits>

namespace rocket::plant {

GroundContact::GroundContact(const icd::VehicleParams& params) : params_(params) {}

GroundContactOutput GroundContact::compute(const Vec3& pos_l,
                                           const Vec3& vel_l,
                                           const Quat& quat_lb,
                                           const Vec3& omega_b,
                                           double mass_kg,
                                           double leg_deploy_progress) const {
    GroundContactOutput out;
    const Mat3 R_lb = quat_lb.toRotationMatrix();
    const double z_cg = params_.cg_z_from_nozzle(mass_kg);

    // 4 landing leg footpads (interpolated from stowed hull radius to deployed span)
    const double r_stowed = 0.5 * params_.diameter_m;
    const double r_pad = r_stowed + leg_deploy_progress * (params_.leg_span_radius_m - r_stowed);
    const double z_pad = leg_deploy_progress * params_.leg_touchdown_z_m;

    const std::array<Vec3, 4> foot_stations = {
        Vec3( r_pad,  0.0,   z_pad),
        Vec3(-r_pad,  0.0,   z_pad),
        Vec3( 0.0,    r_pad, z_pad),
        Vec3( 0.0,   -r_pad, z_pad)
    };

    double min_z = std::numeric_limits<double>::max();
    const double k_v = params_.leg_stiffness_n_m;
    const double c_v = params_.leg_damping_n_s_m;
    const double mu = params_.ground_friction_mu;

    auto apply_contact_point = [&](const Vec3& station_nozzle_b, double k, double c, bool is_leg) {
        const Vec3 r_b = station_nozzle_b - Vec3(0.0, 0.0, z_cg);
        const Vec3 p_l = pos_l + R_lb * r_b;
        min_z = std::min(min_z, p_l.z());

        if (p_l.z() < 0.0) {
            const Vec3 v_l = vel_l + R_lb * omega_b.cross(r_b);
            const double pen = -p_l.z();
            const double fz = std::max(0.0, k * pen - c * v_l.z());
            if (fz > 0.0) {
                if (is_leg) {
                    out.legs_in_contact++;
                    if (fz > 500.0) out.leg_switch = true;
                } else {
                    out.body_struck_ground = true;
                }

                // Smooth Coulomb lateral friction
                const Vec2 v_xy(v_l.x(), v_l.y());
                const double v_xy_mag = v_xy.norm();
                Vec2 f_xy = Vec2::Zero();
                if (v_xy_mag > 1e-6) {
                    const double f_fric_mag = std::min(mu * fz, 0.6 * c * v_xy_mag);
                    f_xy = -(f_fric_mag / v_xy_mag) * v_xy;
                }

                const Vec3 f_i_l(f_xy.x(), f_xy.y(), fz);
                const Vec3 f_i_b = R_lb.transpose() * f_i_l;
                out.force_l += f_i_l;
                out.torque_b += r_b.cross(f_i_b);
            }
        }
    };

    for (const auto& station : foot_stations) {
        apply_contact_point(station, k_v, c_v, true);
    }

    // Also protect nosecone / upper hull against falling through the ground on tip-over
    const std::array<Vec3, 3> hull_stations = {
        Vec3(0.0, 0.0, 0.0),                    // Nozzle bottom
        Vec3(0.0, 0.0, 0.5 * params_.height_m), // Mid-hull
        Vec3(0.0, 0.0, params_.height_m)        // Nosecone
    };
    for (size_t i = 0; i < hull_stations.size(); ++i) {
        // Skip nozzle if legs are fully deployed and clearly below nozzle
        const bool is_hull = (i > 0) || (leg_deploy_progress < 0.5);
        apply_contact_point(hull_stations[i], 1.5 * k_v, 1.5 * c_v, !is_hull);
    }

    out.altitude_agl_m = min_z;
    return out;
}

} // namespace rocket::plant
