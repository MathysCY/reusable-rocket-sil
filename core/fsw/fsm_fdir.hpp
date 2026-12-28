#pragma once

#include "guidance_zemzev.hpp"
#include "icd_packets.hpp"
#include "navigation_eskf.hpp"

namespace rocket::fsw {

enum FdirFlag : uint32_t {
    FDIR_NONE = 0,
    FDIR_GNSS_DROPOUT = 1u << 0,
    FDIR_HIGH_TILT = 1u << 1,
    FDIR_LOW_PROPELLANT = 1u << 2,
    FDIR_LCVX_FALLBACK = 1u << 3,
    FDIR_RADAR_DROPOUT = 1u << 4,
    FDIR_THRUST_DEGRADED = 1u << 5,
    FDIR_ENGINE_OUT = 1u << 6,
    FDIR_ESKF_NIS_HIGH = 1u << 7,
    FDIR_OFFSHORE_DIVERT = 1u << 8,
    FDIR_THERMAL_WARN = 1u << 9,
    FDIR_FLEX_HIGH = 1u << 10,
    FDIR_IMU_FAULT = 1u << 11,
    FDIR_FIN_JAM = 1u << 12,
    FDIR_HYD_LOW = 1u << 13
};

class FsmFdir {
public:
    explicit FsmFdir(const icd::VehicleParams& vp);

    void initialize(bool start_as_hop,
                    double hop_apogee_m,
                    icd::BurnProfile burn_profile = icd::BurnProfile::SINGLE_ENGINE,
                    bool offshore_abort_enabled = false,
                    bool start_from_meco = false);

    icd::FlightMode update(double dt,
                           const NavState& nav,
                           const icd::SensorPacket& pkt,
                           const Vec3& target_pad_l,
                           const GuidanceZemZev& zemzev,
                           bool lcvx_feasible,
                           const icd::ActuatorCommand& last_cmd,
                           uint8_t imu_health_mask = 0x07u,
                           const Vec2& rtls_iip_err_xy = Vec2::Zero(),
                           bool flip_aligned = false);

    icd::FlightMode mode() const { return mode_; }
    uint32_t fdir_flags() const { return fdir_flags_; }
    bool legs_deployed() const { return legs_deployed_; }
    bool fold_grid_fins() const { return fold_grid_fins_; }
    bool offshore_abort_active() const { return offshore_abort_active_; }
    uint16_t recommended_engine_mask() const { return engine_mask_; }
    uint8_t detected_fin_jam_mask() const { return detected_fin_jam_mask_; }
    double mode_time_s() const { return mode_time_s_; }

private:
    icd::VehicleParams vp_;
    icd::FlightMode mode_ = icd::FlightMode::COAST_DESCENT;
    icd::BurnProfile burn_profile_ = icd::BurnProfile::SINGLE_ENGINE;
    uint32_t fdir_flags_ = FDIR_NONE;
    bool legs_deployed_ = false;
    bool fold_grid_fins_ = false;
    bool offshore_abort_enabled_ = false;
    bool offshore_abort_active_ = false;
    uint16_t engine_mask_ = 0x001u;
    double outer_asym_timer_s_ = 0.0;
    double hop_apogee_m_ = 800.0;
    double shutdown_timer_s_ = 0.0;
    double contact_confirm_s_ = 0.0;
    double mode_time_s_ = 0.0;
    bool entry_burn_completed_ = false;
    bool boostback_completed_ = false;
    Vec2 boostback_init_dir_xy_ = Vec2(-1.0, 0.0);

    // Phase 3B Online Grid-Fin Jam Detector (purely from ICD LVDT position sensors!)
    std::array<double, 4> fin_jam_timer_s_ = {0.0, 0.0, 0.0, 0.0};
    std::array<double, 4> prev_fin_pos_rad_ = {0.0, 0.0, 0.0, 0.0};
    bool has_prev_fin_pos_ = false;
    uint8_t detected_fin_jam_mask_ = 0u;
};

} // namespace rocket::fsw
