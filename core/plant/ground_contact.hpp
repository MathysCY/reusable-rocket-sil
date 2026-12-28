#pragma once

#include "icd_packets.hpp"
#include <array>

namespace rocket::plant {

struct GroundContactOutput {
    Vec3 force_l = Vec3::Zero();
    Vec3 torque_b = Vec3::Zero();
    int legs_in_contact = 0;
    std::array<double, 4> leg_forces_n = {0.0, 0.0, 0.0, 0.0};
    std::array<double, 4> leg_stroke_m = {0.0, 0.0, 0.0, 0.0};
    std::array<double, 4> leg_crush_pct = {0.0, 0.0, 0.0, 0.0};
    bool leg_switch = false;
    bool body_struck_ground = false;
    bool off_deck_splashdown = false;
    double altitude_agl_m = 0.0; // Lowest footpad/nozzle height above local surface
};

class GroundContact {
public:
    explicit GroundContact(const icd::VehicleParams& params);

    void reset();

    /// Evaluate contact forces against flat ground or moving 6-DoF ASDS barge deck.
    /// Set update_plastic_crush = true once per completed physics substep (false during RK4 stages).
    GroundContactOutput compute(const Vec3& pos_l,
                                const Vec3& vel_l,
                                const Quat& quat_lb,
                                const Vec3& omega_b,
                                double mass_kg,
                                double leg_deploy_progress,
                                const icd::AsdsDeckState& deck,
                                bool update_plastic_crush = false);

private:
    icd::VehicleParams params_;
    std::array<double, 4> plastic_crush_m_ = {0.0, 0.0, 0.0, 0.0};
};

} // namespace rocket::plant
