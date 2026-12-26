#include "fsm_fdir.hpp"
#include <cmath>

namespace rocket::fsw {

FsmFdir::FsmFdir(const icd::VehicleParams& vp) : vp_(vp) {}

void FsmFdir::initialize(bool start_as_hop, double hop_apogee_m) {
    mode_ = start_as_hop ? icd::FlightMode::BOOST_HOP : icd::FlightMode::COAST_DESCENT;
    hop_apogee_m_ = hop_apogee_m;
    fdir_flags_ = FDIR_NONE;
    legs_deployed_ = start_as_hop;
    shutdown_timer_s_ = 0.0;
    contact_confirm_s_ = 0.0;
    mode_time_s_ = 0.0;
}

icd::FlightMode FsmFdir::update(double dt,
                                const NavState& nav,
                                const icd::SensorPacket& pkt,
                                const Vec3& target_pad_l,
                                const GuidanceZemZev& zemzev,
                                bool lcvx_feasible) {
    mode_time_s_ += dt;
    fdir_flags_ = FDIR_NONE;

    if (!nav.gnss_healthy) fdir_flags_ |= FDIR_GNSS_DROPOUT;
    const double tilt_deg = tilt_angle_rad(nav.quat_lb) * kRad2Deg;
    if (tilt_deg > 42.0) fdir_flags_ |= FDIR_HIGH_TILT;
    if (vp_.propellant_mass(nav.mass_kg) < 0.05 * vp_.initial_propellant_kg) {
        fdir_flags_ |= FDIR_LOW_PROPELLANT;
    }
    if (!lcvx_feasible) fdir_flags_ |= FDIR_LCVX_FALLBACK;

    const double z_cg = vp_.cg_z_from_nozzle(nav.mass_kg);
    const double z_agl = nav.pos_l.z() - (z_cg - vp_.leg_touchdown_z_m);

    switch (mode_) {
        case icd::FlightMode::PREFLIGHT:
            mode_ = icd::FlightMode::COAST_DESCENT;
            mode_time_s_ = 0.0;
            break;

        case icd::FlightMode::BOOST_HOP: {
            const double vz_up = std::max(0.0, nav.vel_l.z());
            const double est_apogee = z_agl + (vz_up * vz_up) / (2.0 * kGravity0);
            if (z_agl > 0.35 * hop_apogee_m_ && est_apogee >= hop_apogee_m_) {
                mode_ = icd::FlightMode::COAST_DESCENT;
                mode_time_s_ = 0.0;
            }
            break;
        }

        case icd::FlightMode::COAST_DESCENT:
            if (zemzev.should_ignite(nav, target_pad_l)) {
                mode_ = icd::FlightMode::POWERED_DESCENT;
                mode_time_s_ = 0.0;
            }
            break;

        case icd::FlightMode::POWERED_DESCENT:
            if (z_agl <= 180.0) {
                legs_deployed_ = true;
            }
            if (z_agl <= 32.0) {
                mode_ = icd::FlightMode::TERMINAL_GUIDANCE;
                mode_time_s_ = 0.0;
            }
            if (tilt_deg > 65.0) {
                mode_ = icd::FlightMode::ABORT;
            }
            break;

        case icd::FlightMode::TERMINAL_GUIDANCE:
            legs_deployed_ = true;
            if (pkt.leg_contact_switch || (z_agl <= 0.12 && nav.vel_l.z() > -3.5)) {
                contact_confirm_s_ += dt;
                if (contact_confirm_s_ >= 0.02 || pkt.leg_contact_switch) {
                    mode_ = icd::FlightMode::TOUCHDOWN_SHUTDOWN;
                    shutdown_timer_s_ = 0.0;
                    mode_time_s_ = 0.0;
                }
            } else {
                contact_confirm_s_ = 0.0;
            }
            if (tilt_deg > 65.0) {
                mode_ = icd::FlightMode::ABORT;
            }
            break;

        case icd::FlightMode::TOUCHDOWN_SHUTDOWN:
            legs_deployed_ = true;
            shutdown_timer_s_ += dt;
            if (shutdown_timer_s_ >= 2.5 && nav.vel_l.norm() < 0.25 && nav.omega_b.norm() < 0.05) {
                mode_ = icd::FlightMode::LANDED;
                mode_time_s_ = 0.0;
            }
            break;

        case icd::FlightMode::LANDED:
        case icd::FlightMode::ABORT:
            break;
    }

    return mode_;
}

} // namespace rocket::fsw
