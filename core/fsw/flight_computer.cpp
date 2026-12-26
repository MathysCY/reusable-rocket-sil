#include "flight_computer.hpp"
#include <cmath>

namespace rocket::fsw {

FlightComputer::FlightComputer(const icd::VehicleParams& nominal_vehicle,
                               const icd::SensorConfig& sensor_cfg,
                               icd::GuidanceAlgorithm guidance_algo)
    : vp_(nominal_vehicle),
      guidance_algo_(guidance_algo),
      nav_(nominal_vehicle, sensor_cfg),
      zemzev_(nominal_vehicle),
      lcvx_(nominal_vehicle),
      ctrl_(nominal_vehicle),
      fsm_(nominal_vehicle) {}

void FlightComputer::initialize(const Vec3& init_pos_est_l,
                                const Vec3& init_vel_est_l,
                                const Quat& init_quat_est_lb,
                                const Vec3& target_pad_l,
                                bool start_as_hop,
                                double hop_apogee_m,
                                bool tight_nav_init) {
    target_pad_l_ = target_pad_l;
    const double init_mass = vp_.dry_mass_kg + vp_.initial_propellant_kg;
    nav_.initialize(init_pos_est_l, init_vel_est_l, init_quat_est_lb, init_mass, tight_nav_init);
    zemzev_.reset();
    lcvx_.reset();
    ctrl_.reset();
    fsm_.initialize(start_as_hop, hop_apogee_m);
    last_cmd_ = icd::ActuatorCommand{};
    last_guid_ = GuidanceOutput{};
    last_ctrl_ = ControlOutput{};
}

void FlightComputer::set_guidance_algorithm(icd::GuidanceAlgorithm algo) {
    if (guidance_algo_ != algo) {
        guidance_algo_ = algo;
        lcvx_.reset();
    }
}

void FlightComputer::set_target_pad(const Vec3& target_pad_l) {
    target_pad_l_ = target_pad_l;
    lcvx_.reset();
}

icd::ActuatorCommand FlightComputer::step(double dt, const icd::SensorPacket& pkt) {
    // 1. NAVIGATION: ESKF Predict (IMU + last actuator command) + Asynchronous Sensor Updates
    nav_.predict(dt, pkt.imu, last_cmd_);
    if (pkt.gnss.valid)  nav_.update_gnss(pkt.gnss);
    if (pkt.radar.valid) nav_.update_radar(pkt.radar);
    if (pkt.mag.valid)   nav_.update_mag(pkt.mag);

    const NavState& est = nav_.state();

    // 2. FLIGHT MODE MANAGER & FDIR
    const icd::FlightMode mode = fsm_.update(dt, est, pkt, target_pad_l_, zemzev_, last_guid_.feasible);

    // 3. GUIDANCE
    GuidanceOutput guid;
    bool engine_on = false;

    switch (mode) {
        case icd::FlightMode::BOOST_HOP: {
            engine_on = true;
            // Climb vertically first, then pitch gently so ballistic arc peaks near target pad
            const double z_cg = vp_.cg_z_from_nozzle(est.mass_kg);
            const double z_agl = std::max(0.0, est.pos_l.z() - z_cg);
            Vec2 a_xy = Vec2::Zero();
            if (z_agl > 35.0) {
                const Vec2 dxy(target_pad_l_.x() - est.pos_l.x(), target_pad_l_.y() - est.pos_l.y());
                const Vec2 vxy(est.vel_l.x(), est.vel_l.y());
                // Target ~6 m/s horizontal drift so coasting ~14 s over apogee lands right above target pad
                const double dist = dxy.norm();
                const Vec2 vxy_des = (dist > 1.0)
                    ? Vec2((dxy / dist) * std::min(6.5, 0.085 * dist))
                    : Vec2::Zero();
                a_xy = 0.55 * (vxy_des - vxy);
            }
            const double az = 1.55 * kGravity0;
            guid.accel_cmd_l = Vec3(a_xy.x(), a_xy.y(), az);
            guid.max_tilt_rad = 10.0 * kDeg2Rad;
            guid.request_ignition = true;
            guid.t_go_s = 30.0;
            break;
        }

        case icd::FlightMode::COAST_DESCENT:
            engine_on = false;
            guid.accel_cmd_l = Vec3(0.0, 0.0, kGravity0);
            guid.max_tilt_rad = 25.0 * kDeg2Rad;
            guid.request_ignition = false;
            guid.t_go_s = 30.0;
            break;

        case icd::FlightMode::POWERED_DESCENT:
        case icd::FlightMode::TERMINAL_GUIDANCE:
            engine_on = true;
            if (guidance_algo_ == icd::GuidanceAlgorithm::LCVX) {
                guid = lcvx_.compute(est, target_pad_l_, mode, zemzev_);
            } else {
                guid = zemzev_.compute(est, target_pad_l_, mode);
            }
            break;

        case icd::FlightMode::TOUCHDOWN_SHUTDOWN:
        case icd::FlightMode::LANDED:
        case icd::FlightMode::ABORT:
        case icd::FlightMode::PREFLIGHT:
            engine_on = false;
            guid.accel_cmd_l = Vec3::Zero();
            guid.max_tilt_rad = 5.0 * kDeg2Rad;
            guid.request_ignition = false;
            guid.t_go_s = 0.0;
            break;
    }

    last_guid_ = guid;

    // 4. CONTROL & ALLOCATION
    last_ctrl_ = ctrl_.compute(dt, pkt.tick_id, est,
                               guid.accel_cmd_l, guid.max_tilt_rad,
                               engine_on, fsm_.legs_deployed(), 0.0);

    last_cmd_ = last_ctrl_.cmd;
    return last_ctrl_.cmd;
}

icd::FswTelemetry FlightComputer::telemetry() const {
    const NavState& est = nav_.state();
    icd::FswTelemetry t;
    t.mode = fsm_.mode();
    t.guidance_algo = guidance_algo_;

    t.pos_est_l = est.pos_l;
    t.vel_est_l = est.vel_l;
    t.quat_est_lb = est.quat_lb;
    t.omega_est_b = est.omega_b;
    t.ba_est_b = est.ba_b;
    t.bg_est_b = est.bg_b;
    t.mass_est_kg = est.mass_kg;

    t.pos_std_l = est.pos_std_l;
    t.vel_std_l = est.vel_std_l;
    t.att_std_rad = est.att_std_rad;

    t.nis_gnss = est.nis_gnss;
    t.nis_radar = est.nis_radar;
    t.gnss_healthy = est.gnss_healthy;
    t.fdir_flags = fsm_.fdir_flags();

    t.t_go_s = last_guid_.t_go_s;
    t.accel_cmd_l = last_guid_.accel_cmd_l;
    t.thrust_cmd_l = last_ctrl_.thrust_cmd_l;
    t.quat_cmd_lb = last_ctrl_.quat_cmd_lb;
    t.solver_time_ms = last_guid_.solver_time_ms;
    t.lcvx_feasible = last_guid_.feasible;
    t.planned_path_l = last_guid_.planned_path_l;
    return t;
}

} // namespace rocket::fsw
