#pragma once

#include "icd_packets.hpp"

namespace rocket::plant {

struct GroundContactOutput {
    Vec3 force_l = Vec3::Zero();
    Vec3 torque_b = Vec3::Zero();
    int legs_in_contact = 0;
    bool leg_switch = false;
    bool body_struck_ground = false;
    double altitude_agl_m = 0.0; // Lowest footpad/nozzle Z in Local Pad Frame
};

class GroundContact {
public:
    explicit GroundContact(const icd::VehicleParams& params);

    GroundContactOutput compute(const Vec3& pos_l,
                                const Vec3& vel_l,
                                const Quat& quat_lb,
                                const Vec3& omega_b,
                                double mass_kg,
                                double leg_deploy_progress) const;

private:
    icd::VehicleParams params_;
};

} // namespace rocket::plant
