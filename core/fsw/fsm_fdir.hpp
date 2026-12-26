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
    FDIR_LCVX_FALLBACK = 1u << 3
};

class FsmFdir {
public:
    explicit FsmFdir(const icd::VehicleParams& vp);

    void initialize(bool start_as_hop, double hop_apogee_m);

    icd::FlightMode update(double dt,
                           const NavState& nav,
                           const icd::SensorPacket& pkt,
                           const Vec3& target_pad_l,
                           const GuidanceZemZev& zemzev,
                           bool lcvx_feasible);

    icd::FlightMode mode() const { return mode_; }
    uint32_t fdir_flags() const { return fdir_flags_; }
    bool legs_deployed() const { return legs_deployed_; }

private:
    icd::VehicleParams vp_;
    icd::FlightMode mode_ = icd::FlightMode::COAST_DESCENT;
    uint32_t fdir_flags_ = FDIR_NONE;
    bool legs_deployed_ = false;
    double hop_apogee_m_ = 800.0;
    double shutdown_timer_s_ = 0.0;
    double contact_confirm_s_ = 0.0;
    double mode_time_s_ = 0.0;
};

} // namespace rocket::fsw
