#include "rigid_body_6dof.hpp"
#include <Eigen/LU>
#include <cmath>

namespace rocket::plant {

RigidBody6DoF::RigidBody6DoF(const icd::VehicleParams& params,
                             const icd::WindConfig& wind_cfg,
                             uint64_t seed)
    : params_(params),
      atmo_wind_(wind_cfg, seed),
      aero_(params),
      actuators_(params),
      contact_(params) {
    state_.mass_kg = params_.dry_mass_kg + params_.initial_propellant_kg;
}

void RigidBody6DoF::initialize(const icd::InitialConditions& ic) {
    time_s_ = 0.0;
    actuators_.reset();
    state_.mass_kg = params_.dry_mass_kg + params_.initial_propellant_kg;

    if (ic.start_as_hop) {
        // Place upright on pad with legs deployed and footpads resting at z = 0
        const double z_cg = params_.cg_z_from_nozzle(state_.mass_kg);
        state_.pos_l = Vec3(0.0, 0.0, z_cg - params_.leg_touchdown_z_m);
        state_.vel_l = Vec3::Zero();
        state_.quat_lb = Quat::Identity();
        state_.omega_b = Vec3::Zero();
    } else {
        state_.pos_l = ic.pos_l;
        state_.vel_l = ic.vel_l;
        state_.quat_lb = rpy_to_quat(ic.rpy_deg.x() * kDeg2Rad,
                                     ic.rpy_deg.y() * kDeg2Rad,
                                     ic.rpy_deg.z() * kDeg2Rad);
        state_.omega_b = ic.omega_deg_s * kDeg2Rad;
    }

    // Refresh cached diagnostics at t = 0
    const auto d = evaluate_derivatives(state_, time_s_);
    last_accel_cg_l_ = d.dv;
    last_alpha_b_ = d.domega;
}

void RigidBody6DoF::set_state(const RigidBodyState& s) {
    state_ = s;
    state_.quat_lb.normalize();
    const auto d = evaluate_derivatives(state_, time_s_);
    last_accel_cg_l_ = d.dv;
    last_alpha_b_ = d.domega;
}

void RigidBody6DoF::inject_gust(double duration_s, const Vec3& peak_l) {
    atmo_wind_.inject_gust(time_s_, duration_s, peak_l);
}

void RigidBody6DoF::set_tvc_bias(double bias_y_rad, double bias_z_rad) {
    actuators_.set_tvc_bias(bias_y_rad, bias_z_rad);
}

void RigidBody6DoF::set_thrust_scale(double scale) {
    actuators_.set_thrust_scale(scale);
}

RigidBodyDerivatives RigidBody6DoF::evaluate_derivatives(const RigidBodyState& s, double t) const {
    RigidBodyDerivatives d;
    const double mass = std::max(s.mass_kg, params_.dry_mass_kg);
    const double z_cg = params_.cg_z_from_nozzle(mass);
    const double alt_nozzle = std::max(0.0, s.pos_l.z() - z_cg);

    const AtmoState atmo = atmo_wind_.sample_atmosphere(alt_nozzle);
    const Vec3 wind_l = atmo_wind_.wind_velocity_l(t, alt_nozzle);
    const Mat3 R_lb = s.quat_lb.toRotationMatrix();

    const PropulsionOutput prop = actuators_.evaluate(mass, atmo);
    const AeroOutput aero = aero_.compute(s.vel_l, wind_l, s.quat_lb, s.omega_b, mass, atmo);
    const GroundContactOutput gnd = contact_.compute(s.pos_l, s.vel_l, s.quat_lb, s.omega_b,
                                                     mass, actuators_.state().leg_deploy_progress);

    const Vec3 grav_l(0.0, 0.0, -atmo.gravity_m_s2);
    const Vec3 force_total_l = R_lb * (prop.force_b + aero.force_b) + gnd.force_l;
    const Vec3 torque_total_b = prop.torque_b + aero.torque_b + gnd.torque_b;

    // Inertia tensor and time derivative dJ/dt = (dJ/dm) * m_dot (variable-mass jet damping)
    const Mat3 J = params_.inertia_body(mass);
    Mat3 J_dot = Mat3::Zero();
    if (std::abs(prop.mass_dot_kg_s) > 1e-6) {
        constexpr double eps_m = 0.5;
        const Mat3 J_hi = params_.inertia_body(mass + eps_m);
        const Mat3 J_lo = params_.inertia_body(std::max(params_.dry_mass_kg, mass - eps_m));
        const double dm_span = (mass + eps_m) - std::max(params_.dry_mass_kg, mass - eps_m);
        if (dm_span > 1e-6) {
            J_dot = ((J_hi - J_lo) / dm_span) * prop.mass_dot_kg_s;
        }
    }

    d.dp = s.vel_l;
    d.dv = force_total_l / mass + grav_l;
    d.dq_wxyz = quat_derivative_wxyz(s.quat_lb, s.omega_b);

    const Vec3 rhs = torque_total_b - s.omega_b.cross(J * s.omega_b) - J_dot * s.omega_b;
    d.domega = J.inverse() * rhs;
    d.dm = prop.mass_dot_kg_s;
    return d;
}

RigidBodyState RigidBody6DoF::add_scaled(const RigidBodyState& s, const RigidBodyDerivatives& k, double h) {
    RigidBodyState out = s;
    out.pos_l += h * k.dp;
    out.vel_l += h * k.dv;
    out.quat_lb = Quat(s.quat_lb.w() + h * k.dq_wxyz(0),
                       s.quat_lb.x() + h * k.dq_wxyz(1),
                       s.quat_lb.y() + h * k.dq_wxyz(2),
                       s.quat_lb.z() + h * k.dq_wxyz(3)).normalized();
    out.omega_b += h * k.domega;
    out.mass_kg += h * k.dm;
    return out;
}

void RigidBody6DoF::step(double dt, const icd::ActuatorCommand& cmd) {
    // Advance stochastic wind turbulence and continuous actuator states
    atmo_wind_.step_turbulence(dt, state_.vel_l.norm());
    actuators_.step(dt, cmd, params_.propellant_mass(state_.mass_kg));

    // Classical 4th-order Runge-Kutta integration
    const auto k1 = evaluate_derivatives(state_, time_s_);
    const auto k2 = evaluate_derivatives(add_scaled(state_, k1, 0.5 * dt), time_s_ + 0.5 * dt);
    const auto k3 = evaluate_derivatives(add_scaled(state_, k2, 0.5 * dt), time_s_ + 0.5 * dt);
    const auto k4 = evaluate_derivatives(add_scaled(state_, k3, dt), time_s_ + dt);

    state_.pos_l += (dt / 6.0) * (k1.dp + 2.0 * k2.dp + 2.0 * k3.dp + k4.dp);
    state_.vel_l += (dt / 6.0) * (k1.dv + 2.0 * k2.dv + 2.0 * k3.dv + k4.dv);

    const Vec4 dq = (dt / 6.0) * (k1.dq_wxyz + 2.0 * k2.dq_wxyz + 2.0 * k3.dq_wxyz + k4.dq_wxyz);
    state_.quat_lb = canonicalize_quat(Quat(state_.quat_lb.w() + dq(0),
                                            state_.quat_lb.x() + dq(1),
                                            state_.quat_lb.y() + dq(2),
                                            state_.quat_lb.z() + dq(3)));

    state_.omega_b += (dt / 6.0) * (k1.domega + 2.0 * k2.domega + 2.0 * k3.domega + k4.domega);
    state_.mass_kg = std::max(params_.dry_mass_kg,
                              state_.mass_kg + (dt / 6.0) * (k1.dm + 2.0 * k2.dm + 2.0 * k3.dm + k4.dm));
    time_s_ += dt;

    // Cache end-of-step diagnostics for IMU kinematics & telemetry
    const double z_cg = params_.cg_z_from_nozzle(state_.mass_kg);
    const double alt_nozzle = std::max(0.0, state_.pos_l.z() - z_cg);
    const AtmoState atmo = atmo_wind_.sample_atmosphere(alt_nozzle);
    last_gravity_l_ = Vec3(0.0, 0.0, -atmo.gravity_m_s2);
    last_wind_l_ = atmo_wind_.wind_velocity_l(time_s_, alt_nozzle);
    last_prop_ = actuators_.evaluate(state_.mass_kg, atmo);
    last_aero_ = aero_.compute(state_.vel_l, last_wind_l_, state_.quat_lb, state_.omega_b, state_.mass_kg, atmo);
    last_contact_ = contact_.compute(state_.pos_l, state_.vel_l, state_.quat_lb, state_.omega_b,
                                     state_.mass_kg, actuators_.state().leg_deploy_progress);

    const auto d_now = evaluate_derivatives(state_, time_s_);
    last_accel_cg_l_ = d_now.dv;
    last_alpha_b_ = d_now.domega;
}

icd::PlantTruthTelemetry RigidBody6DoF::telemetry() const {
    icd::PlantTruthTelemetry t;
    const Mat3 R_lb = state_.quat_lb.toRotationMatrix();
    const double z_cg = params_.cg_z_from_nozzle(state_.mass_kg);

    t.pos_l = state_.pos_l;
    t.nozzle_pos_l = state_.pos_l - R_lb * Vec3(0.0, 0.0, z_cg);
    t.vel_l = state_.vel_l;
    t.quat_lb = state_.quat_lb;
    t.omega_b = state_.omega_b;
    t.mass_kg = state_.mass_kg;
    t.propellant_kg = params_.propellant_mass(state_.mass_kg);
    t.cg_z_m = z_cg;

    t.actual_thrust_n = last_prop_.thrust_mag_n;
    t.actual_throttle = actuators_.state().throttle;
    t.actual_gimbal_y_rad = last_prop_.eff_gimbal_y_rad;
    t.actual_gimbal_z_rad = last_prop_.eff_gimbal_z_rad;
    t.actual_rcs_torque_nm = last_prop_.rcs_torque_nm;
    t.leg_deploy_progress = actuators_.state().leg_deploy_progress;

    t.wind_l = last_wind_l_;
    t.force_thrust_l = R_lb * last_prop_.force_b;
    t.force_aero_l = R_lb * last_aero_.force_b;
    t.force_contact_l = last_contact_.force_l;
    t.dynamic_pressure_pa = last_aero_.dynamic_pressure_pa;
    t.mach = last_aero_.mach;
    t.aoa_rad = last_aero_.aoa_rad;

    // Specific force magnitude in g's (sensed load factor)
    const Vec3 specific_force_l = last_accel_cg_l_ - last_gravity_l_;
    t.g_load = specific_force_l.norm() / kGravity0;
    t.legs_in_contact = last_contact_.legs_in_contact;
    t.altitude_agl_m = last_contact_.altitude_agl_m;
    return t;
}

} // namespace rocket::plant
