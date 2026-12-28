#pragma once

#include "control_lqr.hpp"
#include "fsm_fdir.hpp"
#include "guidance_lcvx.hpp"
#include "guidance_zemzev.hpp"
#include "icd_packets.hpp"
#include "navigation_eskf.hpp"
#include "tmr_voter.hpp"

namespace rocket::fsw {

/// Strictly isolated Flight Computer (FSW).
/// Receives ONLY SensorPacket over the ICD boundary and emits ActuatorCommand.
class FlightComputer {
public:
    FlightComputer(const icd::VehicleParams& nominal_vehicle,
                   const icd::SensorConfig& sensor_cfg,
                   icd::GuidanceAlgorithm guidance_algo = icd::GuidanceAlgorithm::ZEM_ZEV,
                   icd::BurnProfile burn_profile = icd::BurnProfile::SINGLE_ENGINE);

    /// Initialize FSW with pre-flight alignment estimate (never ground truth in noisy mode)
    void initialize(const Vec3& init_pos_est_l,
                    const Vec3& init_vel_est_l,
                    const Quat& init_quat_est_lb,
                    const Vec3& target_pad_l,
                    bool start_as_hop = false,
                    double hop_apogee_m = 800.0,
                    bool tight_nav_init = false,
                    bool offshore_abort_enabled = false,
                    bool start_from_meco = false);

    /// Switch active guidance algorithm (ZEM_ZEV or LCVX)
    void set_guidance_algorithm(icd::GuidanceAlgorithm algo);

    /// Switch landing burn profile (SINGLE_ENGINE or BURN_1_3_1)
    void set_burn_profile(icd::BurnProfile profile);

    /// Runtime landing pad divert / retargeting (triggers immediate LCvx replan)
    void set_target_pad(const Vec3& target_pad_l);

    /// Toggle 1st structural bending mode Biquad Notch Filter live
    void set_notch_filter(bool enabled) { ctrl_.set_notch_filter(enabled); }

    /// Deterministic fixed-rate FSW step (100 Hz)
    icd::ActuatorCommand step(double dt, const icd::SensorPacket& pkt);

    icd::FswTelemetry telemetry() const;
    const NavigationESKF& navigator() const { return nav_; }
    icd::FlightMode mode() const { return fsm_.mode(); }
    const Vec3& effective_target_pad_l() const { return effective_target_l_; }

private:
    icd::VehicleParams vp_;
    icd::GuidanceAlgorithm guidance_algo_;
    icd::BurnProfile burn_profile_;
    TmrVoter voter_;
    NavigationESKF nav_;
    GuidanceZemZev zemzev_;
    GuidanceLCvx lcvx_;
    ControlLQR ctrl_;
    FsmFdir fsm_;

    Vec3 target_pad_l_ = Vec3::Zero();
    Vec3 effective_target_l_ = Vec3::Zero();
    bool prev_offshore_abort_ = false;
    icd::ActuatorCommand last_cmd_;

    GuidanceOutput last_guid_;
    ControlOutput last_ctrl_;
};

} // namespace rocket::fsw
