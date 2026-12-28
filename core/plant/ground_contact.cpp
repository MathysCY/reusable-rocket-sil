#include "ground_contact.hpp"
#include <array>
#include <cmath>
#include <limits>

namespace rocket::plant {

GroundContact::GroundContact(const icd::VehicleParams& params) : params_(params) {}

void GroundContact::reset() {
    plastic_crush_m_.fill(0.0);
}

GroundContactOutput GroundContact::compute(const Vec3& pos_l,
                                           const Vec3& vel_l,
                                           const Quat& quat_lb,
                                           const Vec3& omega_b,
                                           double mass_kg,
                                           double leg_deploy_progress,
                                           const icd::AsdsDeckState& deck,
                                           bool update_plastic_crush) {
    GroundContactOutput out;
    const Mat3 R_lb = quat_lb.toRotationMatrix();
    const double z_cg = params_.cg_z_from_nozzle(mass_kg, leg_deploy_progress);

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

    double min_agl = std::numeric_limits<double>::max();
    const double k_v = params_.leg_stiffness_n_m;
    const double c_v = params_.leg_damping_n_s_m;
    const double mu = params_.ground_friction_mu;
    const double f_crush = std::max(params_.leg_crush_force_n, 50000.0);
    const double max_stroke = std::max(params_.leg_max_stroke_m, 0.25);
    const bool legs_valid_for_landing = (leg_deploy_progress >= 0.85);

    auto apply_contact_point = [&](const Vec3& station_nozzle_b,
                                   double k,
                                   double c,
                                   int leg_idx) {
        const Vec3 r_b = station_nozzle_b - Vec3(0.0, 0.0, z_cg);
        const Vec3 p_l = pos_l + R_lb * r_b;

        double surf_z = 0.0;
        double surf_vz = 0.0;
        bool on_deck = true;
        deck.surface_at(p_l.x(), p_l.y(), surf_z, surf_vz, on_deck);

        const double agl = p_l.z() - surf_z;
        min_agl = std::min(min_agl, agl);

        if (agl < 0.0) {
            const Vec3 v_l = vel_l + R_lb * omega_b.cross(r_b);
            const double pen = -agl;
            const double vz_rel = v_l.z() - surf_vz;

            double fz = 0.0;
            if (leg_idx >= 0 && legs_valid_for_landing) {
                // Elasto-plastic honeycomb crush-core leg model
                const double crush_prev = plastic_crush_m_[leg_idx];
                const double pen_eff = std::max(0.0, pen - crush_prev);
                double f_raw = k * pen_eff - c * vz_rel;

                if (f_raw > f_crush && crush_prev < max_stroke) {
                    // Honeycomb cartridge crushes plastically, capping peak load & dissipating shock
                    const double new_crush = clamp(pen - (f_crush / std::max(k, 1.0)), crush_prev, max_stroke);
                    if (update_plastic_crush) {
                        plastic_crush_m_[leg_idx] = new_crush;
                    }
                    f_raw = f_crush + 0.15 * k * std::max(0.0, pen - max_stroke) - 0.5 * c * vz_rel;
                } else if (pen > max_stroke) {
                    // Bottom-out against hard structural stop
                    f_raw = f_crush + 2.0 * k * (pen - max_stroke) - c * vz_rel;
                }
                fz = std::max(0.0, f_raw);
                out.leg_stroke_m[leg_idx] = pen;
                out.leg_forces_n[leg_idx] = fz;
            } else {
                // Hull / stowed-leg structural impact
                fz = std::max(0.0, k * pen - c * vz_rel);
            }

            if (fz > 0.0) {
                if (!on_deck && deck.active && deck.enforce_bounds) {
                    out.off_deck_splashdown = true;
                }

                if (leg_idx >= 0 && legs_valid_for_landing) {
                    out.legs_in_contact++;
                    if (fz > 500.0 && on_deck) out.leg_switch = true;
                } else {
                    out.body_struck_ground = true;
                }

                // Smooth Coulomb lateral friction (reduced in ocean splashdown)
                const double mu_eff = on_deck ? mu : 0.15;
                const Vec2 v_xy(v_l.x(), v_l.y());
                const double v_xy_mag = v_xy.norm();
                Vec2 f_xy = Vec2::Zero();
                if (v_xy_mag > 1e-6) {
                    const double f_fric_mag = std::min(mu_eff * fz, 0.6 * c * v_xy_mag);
                    f_xy = -(f_fric_mag / v_xy_mag) * v_xy;
                }

                const Vec3 f_i_l(f_xy.x(), f_xy.y(), fz);
                const Vec3 f_i_b = R_lb.transpose() * f_i_l;
                out.force_l += f_i_l;
                out.torque_b += r_b.cross(f_i_b);
            }
        }
    };

    for (int i = 0; i < 4; ++i) {
        apply_contact_point(foot_stations[i], k_v, c_v, i);
        out.leg_crush_pct[i] = clamp(100.0 * plastic_crush_m_[i] / max_stroke, 0.0, 100.0);
    }

    // Hull protection stations: Merlin engine bell exit rim, mid-hull, nosecone (NEVER counted as legs!)
    const double nozzle_bell_z = -0.52 * 0.5 * params_.diameter_m;
    const std::array<Vec3, 3> hull_stations = {
        Vec3(0.0, 0.0, nozzle_bell_z),          // Engine bell exit rim
        Vec3(0.0, 0.0, 0.5 * params_.height_m), // Mid-hull
        Vec3(0.0, 0.0, params_.height_m)        // Nosecone
    };
    for (size_t i = 0; i < hull_stations.size(); ++i) {
        apply_contact_point(hull_stations[i], 1.5 * k_v, 1.5 * c_v, -1);
    }

    out.altitude_agl_m = min_agl;
    return out;
}

} // namespace rocket::plant
