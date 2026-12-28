#include "rigid_body_6dof.hpp"
#include <Eigen/LU>
#include <cmath>

namespace rocket::plant {

RigidBody6DoF::RigidBody6DoF(const icd::VehicleParams& params,
                             const icd::WindConfig& wind_cfg,
                             uint64_t seed,
                             const icd::SeaStateConfig& sea_cfg)
    : params_(params),
      sea_cfg_(sea_cfg),
      atmo_wind_(wind_cfg, seed),
      aero_(params),
      actuators_(params),
      contact_(params) {
    state_.mass_kg = params_.dry_mass_kg + params_.initial_propellant_kg;
}

void RigidBody6DoF::initialize(const icd::InitialConditions& ic) {
    time_s_ = 0.0;
    dv_ideal_ = 0.0;
    dv_grav_loss_ = 0.0;
    dv_drag_loss_ = 0.0;
    dv_steer_loss_ = 0.0;
    dv_backpress_loss_ = 0.0;
    temp_tps_k_ = 295.0;
    temp_grid_fin_k_ = 295.0;
    heat_load_mj_m2_ = 0.0;
    prev_mach_ = 0.0;
    sonic_boom_timer_s_ = 0.0;
    sonic_boom_overpressure_pa_ = 0.0;
    last_geodetic_alt_m_ = 0.0;
    last_coriolis_l_ = Vec3::Zero();
    last_coriolis_accel_m_s2_ = 0.0;
    last_pogo_accel_g_ = 0.0;
    prev_thrust_mag_n_ = 0.0;
    last_thrust_dot_n_s_ = 0.0;
    pogo_fault_active_ = false;

    // In Hop mode, vehicle sits on pad with legs deployed & fins folded; at MECO fins start stowed!
    actuators_.reset(ic.start_as_hop, ic.start_as_hop || ic.start_from_meco);
    contact_.reset();

    state_ = RigidBodyState{};
    state_.mass_kg = params_.dry_mass_kg + params_.initial_propellant_kg;

    if (ic.start_as_hop) {
        const double z_cg = params_.cg_z_from_nozzle(state_.mass_kg, 1.0);
        const auto deck0 = icd::evaluate_asds_deck(0.0, sea_cfg_);
        double z_surf = 0.0, vz_surf = 0.0;
        bool on_deck = true;
        deck0.surface_at(0.0, 0.0, z_surf, vz_surf, on_deck);
        state_.pos_l = Vec3(0.0, 0.0, z_surf + z_cg - params_.leg_touchdown_z_m);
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

    EvalCache cache;
    const auto d = evaluate_derivatives(state_, time_s_, &cache, false);
    last_atmo_ = cache.atmo;
    last_accel_cg_l_ = d.dv;
    last_alpha_b_ = d.domega;
    last_gravity_l_ = cache.grav_l;
    last_wind_l_ = cache.wind_l;
    last_prop_ = cache.prop;
    last_aero_ = cache.aero;
    last_contact_ = cache.contact;
    last_deck_ = cache.deck;
    last_geodetic_alt_m_ = cache.geodetic_alt_m;
    last_coriolis_l_ = cache.coriolis_l;
    last_coriolis_accel_m_s2_ = cache.coriolis_l.norm();
    last_pogo_accel_g_ = cache.pogo_accel_m_s2 / kGravity0;
    prev_mach_ = cache.aero.mach;
    prev_thrust_mag_n_ = cache.prop.thrust_mag_n;
}

void RigidBody6DoF::set_state(const RigidBodyState& s) {
    state_ = s;
    state_.quat_lb.normalize();
    EvalCache cache;
    const auto d = evaluate_derivatives(state_, time_s_, &cache, false);
    last_atmo_ = cache.atmo;
    last_accel_cg_l_ = d.dv;
    last_alpha_b_ = d.domega;
    last_gravity_l_ = cache.grav_l;
    last_wind_l_ = cache.wind_l;
    last_prop_ = cache.prop;
    last_aero_ = cache.aero;
    last_contact_ = cache.contact;
    last_deck_ = cache.deck;
    last_geodetic_alt_m_ = cache.geodetic_alt_m;
    last_coriolis_l_ = cache.coriolis_l;
    last_coriolis_accel_m_s2_ = cache.coriolis_l.norm();
    last_pogo_accel_g_ = cache.pogo_accel_m_s2 / kGravity0;
    prev_mach_ = cache.aero.mach;
    prev_thrust_mag_n_ = cache.prop.thrust_mag_n;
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

void RigidBody6DoF::fail_engine(int engine_index) {
    actuators_.fail_engine(engine_index);
}

void RigidBody6DoF::jam_grid_fin(int fin_index, double jam_angle_deg, bool use_current_angle) {
    actuators_.jam_grid_fin(fin_index, jam_angle_deg * kDeg2Rad, use_current_angle);
}

void RigidBody6DoF::inject_hydraulic_leak(double leak_rate_bar_s) {
    actuators_.inject_hydraulic_leak(leak_rate_bar_s);
}

void RigidBody6DoF::inject_tank_pressure_leak(double leak_rate_bar_s) {
    actuators_.inject_tank_pressure_leak(leak_rate_bar_s);
}

void RigidBody6DoF::inject_pogo_fault(bool enabled) {
    pogo_fault_active_ = enabled;
}

RigidBodyDerivatives RigidBody6DoF::evaluate_derivatives(const RigidBodyState& s,
                                                         double t,
                                                         EvalCache* cache_out,
                                                         bool update_crush) {
    RigidBodyDerivatives d;
    const double mass = std::max(s.mass_kg, params_.dry_mass_kg);
    const double leg_dep = actuators_.state().leg_deploy_progress;
    const double z_cg = params_.cg_z_from_nozzle(mass, leg_dep);

    // =========================================================================
    // Phase 3A-5: Rotating Spherical Earth (WGS-84 Curvature, J2 & Coriolis)
    // =========================================================================
    double geodetic_alt_m = std::max(0.0, s.pos_l.z() - z_cg);
    Vec3 grav_l(0.0, 0.0, -kGravity0);
    Vec3 coriolis_l = Vec3::Zero();

    if (params_.enable_spherical_earth) {
        constexpr double kWgs84A = 6378137.0;
        constexpr double kWgs84Flat = 1.0 / 298.257223563;
        constexpr double kOmegaEarth = 7.2921150e-5; // rad/s
        constexpr double kJ2 = 1.08262668e-3;

        const double lat = params_.launch_latitude_deg * kDeg2Rad;
        const double sin_lat = std::sin(lat);
        const double cos_lat = std::cos(lat);
        const double R_e = kWgs84A * (1.0 - kWgs84Flat * sin_lat * sin_lat);

        const Vec3 r_geo(s.pos_l.x(), s.pos_l.y(), R_e + s.pos_l.z());
        const double r_norm = std::max(r_geo.norm(), 1.0);
        geodetic_alt_m = std::max(0.0, (r_norm - R_e) - z_cg);

        // Central + J2 gravity + centrifugal acceleration calibrated to pad-rest plumb-line g0!
        const double inv_r = R_e / r_norm;
        const double inv_r2 = inv_r * inv_r;
        const double j2_scale = 1.0 + 1.5 * kJ2 * inv_r2 * (1.0 - 3.0 * sin_lat * sin_lat);
        const double j2_pad0 = 1.0 + 1.5 * kJ2 * (1.0 - 3.0 * sin_lat * sin_lat);
        const double g_mag = kGravity0 * inv_r2 * (j2_scale / j2_pad0);
        const Vec3 g_central_j2 = -(g_mag / r_norm) * r_geo;

        // Rotating-Earth angular velocity vector in Local Pad ENU: Omega_L = Omega * [0, cos(lat), sin(lat)]^T
        const Vec3 omega_e_l(0.0, kOmegaEarth * cos_lat, kOmegaEarth * sin_lat);
        const Vec3 r_pad0(0.0, 0.0, R_e);
        // Centrifugal delta relative to pad rest (rest centrifugal is already absorbed into local plumb-line g0)
        const Vec3 a_cent_delta = -omega_e_l.cross(omega_e_l.cross(r_geo - r_pad0));
        // True Coriolis acceleration: a_cor = -2 * Omega_E x v_L (deflects rightward in Northern Hemisphere!)
        coriolis_l = -2.0 * omega_e_l.cross(s.vel_l);
        grav_l = g_central_j2 + a_cent_delta;
    }

    const AtmoState atmo = atmo_wind_.sample_atmosphere(geodetic_alt_m);
    if (!params_.enable_spherical_earth) {
        grav_l = Vec3(0.0, 0.0, -atmo.gravity_m_s2);
    }

    const Vec3 wind_l = atmo_wind_.wind_velocity_l(t, geodetic_alt_m);
    const Mat3 R_lb = s.quat_lb.toRotationMatrix();
    const icd::AsdsDeckState deck = icd::evaluate_asds_deck(t, sea_cfg_);

    // =========================================================================
    // Phase 3A-3: Longitudinal POGO Structural-Propulsion Coupling (14-19 Hz)
    // =========================================================================
    double pogo_thrust_scale = 1.0;
    double pogo_accel_m_s2 = 0.0;
    if (params_.enable_turbopump_pogo) {
        const double cap = std::max({params_.propellant_capacity_kg, params_.initial_propellant_kg, 1e-3});
        const double prop_frac = clamp(params_.propellant_mass(mass) / cap, 0.0, 1.0);
        const double f_pogo = params_.pogo_freq_dry_hz + prop_frac * (params_.pogo_freq_full_hz - params_.pogo_freq_dry_hz);
        const double wp = 2.0 * kPi * clamp(f_pogo, 8.0, 28.0);
        const double zp = pogo_fault_active_ ? 0.018 : clamp(std::max(params_.pogo_damping_zeta, 0.14), 0.04, 0.40);

        // Axial thrust modulation driven by longitudinal structural velocity (feedline pressure wave)
        const double pogo_k = pogo_fault_active_ ? (params_.pogo_gain * 2.5) : (params_.pogo_gain * 0.45);
        const double pogo_mod = clamp(-pogo_k * wp * s.pogo_vz, pogo_fault_active_ ? -0.14 : -0.025, pogo_fault_active_ ? 0.14 : 0.025);
        pogo_thrust_scale = 1.0 + pogo_mod;

        const double m_pogo = std::max(0.40 * mass, 4000.0);
        // Excite from UNMODULATED base thrust transient (avoids artificial 1-step numerical instability!)
        const double clamped_tdot = clamp(last_thrust_dot_n_s_, -4.0e6, 4.0e6);
        const double f_excite_z = 0.004 * clamped_tdot
                                + (actuators_.state().cavitation_active ? (0.10 * prev_thrust_mag_n_ * (1.0 - actuators_.state().cavitation_scale)) : 0.0)
                                + (pogo_fault_active_ && prev_thrust_mag_n_ > 50000.0 ? 0.012 * prev_thrust_mag_n_ * std::sin(wp * t) : 0.0);
        pogo_accel_m_s2 = (f_excite_z / m_pogo) - (2.0 * zp * wp) * s.pogo_vz - (wp * wp) * s.pogo_z;
        d.dpogo_z = s.pogo_vz;
        d.dpogo_vz = pogo_accel_m_s2;
    }

    const PropulsionOutput prop = actuators_.evaluate(mass, atmo, pogo_thrust_scale);
    int active_eng_cnt = 0;
    {
        uint16_t m = prop.active_engines_mask;
        while (m) { active_eng_cnt += (m & 1u); m >>= 1; }
    }
    double surf_z = 0.0, surf_vz = 0.0;
    bool on_deck = true;
    deck.surface_at(s.pos_l.x(), s.pos_l.y(), surf_z, surf_vz, on_deck);
    const double alt_nozzle_agl = (s.pos_l - R_lb * Vec3(0.0, 0.0, z_cg)).z() - surf_z;

    const AeroOutput aero = aero_.compute(s.vel_l, wind_l, s.quat_lb, s.omega_b, mass, atmo,
                                          actuators_.state().grid_fins_rad,
                                          actuators_.state().grid_fin_deploy,
                                          prop.thrust_mag_n,
                                          leg_dep,
                                          alt_nozzle_agl,
                                          active_eng_cnt);
    const GroundContactOutput gnd = contact_.compute(s.pos_l, s.vel_l, s.quat_lb, s.omega_b,
                                                     mass, leg_dep,
                                                     deck, update_crush);

    // =========================================================================
    // 1st Lateral Structural Bending Flex Mode (mass-scheduled 2.6 - 4.4 Hz)
    // =========================================================================
    if (params_.enable_flex_mode) {
        const double cap = std::max({params_.propellant_capacity_kg, params_.initial_propellant_kg, 1e-3});
        const double prop_frac = clamp(params_.propellant_mass(mass) / cap, 0.0, 1.0);
        const double f_hz = params_.flex_freq_dry_hz + prop_frac * (params_.flex_freq_full_hz - params_.flex_freq_dry_hz);
        const double wf = 2.0 * kPi * clamp(f_hz, 1.5, 8.0);
        const double zf = clamp(params_.flex_damping_zeta, 0.005, 0.25);
        const double m_modal = std::max(params_.flex_modal_mass_kg, 1000.0);

        const Vec2 f_excite_xy(
            params_.flex_tvc_gain * prop.force_b.x() + 0.32 * aero.force_b.x(),
            params_.flex_tvc_gain * prop.force_b.y() + 0.32 * aero.force_b.y()
        );
        d.dflex_xy = s.flex_vxy;
        d.dflex_vxy = (f_excite_xy / m_modal) - (2.0 * zf * wf) * s.flex_vxy - (wf * wf) * s.flex_xy;
    }

    // =========================================================================
    // Liquid Propellant Lateral Slosh Dynamics (NASA SP-106 1st cylindrical mode)
    // =========================================================================
    Vec3 f_slosh_b = Vec3::Zero();
    Vec3 tau_slosh_b = Vec3::Zero();
    const double m_prop = params_.propellant_mass(mass);
    if (params_.enable_slosh && m_prop > 50.0) {
        const double m_s = params_.slosh_mass_fraction * m_prop;
        const double r_tank = std::max(0.5 * params_.diameter_m, 0.4);
        const Vec3 f_gnd_b = R_lb.transpose() * gnd.force_l;
        const double a_ax_eff = std::max(1.0, std::abs(prop.force_b.z() + aero.force_b.z() + f_gnd_b.z()) / mass);
        const double omega_s = clamp(std::sqrt(1.841 * a_ax_eff / r_tank), 1.4, 6.2);
        const double zeta_s = params_.slosh_damping_ratio;

        const Vec2 a_lat_b(
            (prop.force_b.x() + aero.force_b.x() + f_gnd_b.x()) / mass,
            (prop.force_b.y() + aero.force_b.y() + f_gnd_b.y()) / mass
        );

        const Vec2 restore_accel = (2.0 * zeta_s * omega_s) * s.slosh_vxy + (omega_s * omega_s) * s.slosh_xy;
        d.dslosh_xy = s.slosh_vxy;
        d.dslosh_vxy = -a_lat_b - restore_accel;

        f_slosh_b = Vec3(m_s * restore_accel.x(), m_s * restore_accel.y(), 0.0);
        const double z_prop = params_.prop_cg_z_from_nozzle(mass);
        const Vec3 r_slosh_b(0.0, 0.0, z_prop - z_cg);
        tau_slosh_b = r_slosh_b.cross(f_slosh_b);
    }

    const Vec3 force_total_l = R_lb * (prop.force_b + aero.force_b + f_slosh_b) + gnd.force_l;
    const Vec3 torque_total_b = prop.torque_b + aero.torque_b + gnd.torque_b + tau_slosh_b;

    // Inertia tensor, dJ/dt, and TRUE variable-mass jet damping (Cornelisse / Thomson)
    //   J * domega/dt + omega x (J * omega) = tau - J_dot*omega + m_dot * (r_n x (omega x r_n))
    // Since m_dot < 0 and l_tvc^2 > dJ/dm, net jet damping is strictly stabilizing!
    const Mat3 J = params_.inertia_body(mass, leg_dep);
    Mat3 J_dot = Mat3::Zero();
    Vec3 jet_damp_b = Vec3::Zero();
    if (std::abs(prop.mass_dot_kg_s) > 1e-6) {
        constexpr double eps_m = 0.5;
        const Mat3 J_hi = params_.inertia_body(mass + eps_m, leg_dep);
        const double m_lo = std::max(params_.dry_mass_kg, mass - eps_m);
        const Mat3 J_lo = params_.inertia_body(m_lo, leg_dep);
        const double dm_span = (mass + eps_m) - m_lo;
        if (dm_span > 1e-6) {
            J_dot = ((J_hi - J_lo) / dm_span) * prop.mass_dot_kg_s;
        }
        const Vec3 r_nozzle_b(0.0, 0.0, -params_.tvc_lever_arm_m(mass, leg_dep));
        jet_damp_b = prop.mass_dot_kg_s * r_nozzle_b.cross(s.omega_b.cross(r_nozzle_b));
    }

    d.dp = s.vel_l;
    d.dv = force_total_l / mass + grav_l + coriolis_l;
    d.dq_wxyz = quat_derivative_wxyz(s.quat_lb, s.omega_b);

    const Vec3 rhs = torque_total_b - s.omega_b.cross(J * s.omega_b) - J_dot * s.omega_b + jet_damp_b;
    d.domega = J.inverse() * rhs;
    d.dm = prop.mass_dot_kg_s + prop.rcs_mass_dot_kg_s;

    if (cache_out) {
        cache_out->atmo = atmo;
        cache_out->wind_l = wind_l;
        cache_out->aero = aero;
        cache_out->prop = prop;
        cache_out->contact = gnd;
        cache_out->deck = deck;
        cache_out->grav_l = grav_l;
        cache_out->coriolis_l = coriolis_l;
        cache_out->geodetic_alt_m = geodetic_alt_m;
        cache_out->pogo_accel_m_s2 = pogo_accel_m_s2;
        cache_out->pogo_thrust_scale = pogo_thrust_scale;
    }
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
    out.slosh_xy += h * k.dslosh_xy;
    out.slosh_vxy += h * k.dslosh_vxy;
    out.flex_xy += h * k.dflex_xy;
    out.flex_vxy += h * k.dflex_vxy;
    out.pogo_z += h * k.dpogo_z;
    out.pogo_vz += h * k.dpogo_vz;
    return out;
}

void RigidBody6DoF::step(double dt, const icd::ActuatorCommand& cmd) {
    // Advance stochastic wind turbulence (using relative airspeed) and continuous actuator states
    const double airspeed = (state_.vel_l - last_wind_l_).norm();
    const double axial_g = std::max(0.5, specific_force_l().norm() / kGravity0);
    atmo_wind_.step_turbulence(dt, airspeed);
    actuators_.step(dt, cmd, params_.propellant_mass(state_.mass_kg), last_aero_.dynamic_pressure_pa, axial_g);

    // Classical 4th-order Runge-Kutta integration (no plastic crush mutation during intermediate stages)
    const auto k1 = evaluate_derivatives(state_, time_s_, nullptr, false);
    const auto k2 = evaluate_derivatives(add_scaled(state_, k1, 0.5 * dt), time_s_ + 0.5 * dt, nullptr, false);
    const auto k3 = evaluate_derivatives(add_scaled(state_, k2, 0.5 * dt), time_s_ + 0.5 * dt, nullptr, false);
    const auto k4 = evaluate_derivatives(add_scaled(state_, k3, dt), time_s_ + dt, nullptr, false);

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
    state_.slosh_xy += (dt / 6.0) * (k1.dslosh_xy + 2.0 * k2.dslosh_xy + 2.0 * k3.dslosh_xy + k4.dslosh_xy);
    state_.slosh_vxy += (dt / 6.0) * (k1.dslosh_vxy + 2.0 * k2.dslosh_vxy + 2.0 * k3.dslosh_vxy + k4.dslosh_vxy);
    state_.flex_xy += (dt / 6.0) * (k1.dflex_xy + 2.0 * k2.dflex_xy + 2.0 * k3.dflex_xy + k4.dflex_xy);
    state_.flex_vxy += (dt / 6.0) * (k1.dflex_vxy + 2.0 * k2.dflex_vxy + 2.0 * k3.dflex_vxy + k4.dflex_vxy);
    state_.pogo_z = clamp(state_.pogo_z + (dt / 6.0) * (k1.dpogo_z + 2.0 * k2.dpogo_z + 2.0 * k3.dpogo_z + k4.dpogo_z), -0.05, 0.05);
    state_.pogo_vz = clamp(state_.pogo_vz + (dt / 6.0) * (k1.dpogo_vz + 2.0 * k2.dpogo_vz + 2.0 * k3.dpogo_vz + k4.dpogo_vz), -3.5, 3.5);

    // Physical elastic amplitude bound on 1st bending mode
    const double flex_norm = state_.flex_xy.norm();
    if (flex_norm > 0.18 && flex_norm > 1e-6) {
        state_.flex_xy *= (0.18 / flex_norm);
        state_.flex_vxy *= 0.8;
    }

    // Physical tank wall containment for slosh mass
    const double max_slosh = 0.42 * std::max(0.5 * params_.diameter_m, 0.4);
    const double s_norm = state_.slosh_xy.norm();
    if (s_norm > max_slosh && s_norm > 1e-6) {
        state_.slosh_xy *= (max_slosh / s_norm);
        state_.slosh_vxy *= 0.5;
    }

    time_s_ += dt;

    // Single unified end-of-step evaluation (no redundant double computation!) + commit plastic crush
    EvalCache cache;
    const auto d_now = evaluate_derivatives(state_, time_s_, &cache, true);
    const double base_thrust_n = cache.prop.thrust_mag_n / std::max(cache.pogo_thrust_scale, 0.5);
    const double raw_tdot = (dt > 1e-6) ? ((base_thrust_n - prev_thrust_mag_n_) / dt) : 0.0;
    last_thrust_dot_n_s_ += (1.0 - std::exp(-dt / 0.015)) * (raw_tdot - last_thrust_dot_n_s_);
    prev_thrust_mag_n_ = base_thrust_n;
    last_atmo_ = cache.atmo;
    last_accel_cg_l_ = d_now.dv;
    last_alpha_b_ = d_now.domega;
    last_gravity_l_ = cache.grav_l;
    last_wind_l_ = cache.wind_l;
    last_prop_ = cache.prop;
    last_aero_ = cache.aero;
    last_contact_ = cache.contact;
    last_deck_ = cache.deck;
    last_geodetic_alt_m_ = cache.geodetic_alt_m;
    last_coriolis_l_ = cache.coriolis_l;
    last_coriolis_accel_m_s2_ = cache.coriolis_l.norm();
    last_pogo_accel_g_ = cache.pogo_accel_m_s2 / kGravity0;

    // Aerothermal TPS & Titanium Grid-Fin Thermal ODE Integration (with Stefan-Boltzmann radiation + Ground Recirculation!)
    constexpr double kSigmaSB = 5.670374419e-8; // W/(m^2*K^4)
    const double t_amb = cache.atmo.temperature_k;
    // Blunt octaweb base TPS surface skin (aero stagnation + reflected ground-effect flame recirculation)
    const double q_tps_in_w = (cache.aero.heat_flux_kw_m2 * (0.45 + 0.55 * cache.aero.srp_drag_factor)
                             + cache.aero.recirc_heat_flux_kw_m2) * 1000.0;
    const double q_tps_rad_w = 0.82 * kSigmaSB * (std::pow(temp_tps_k_, 4) - std::pow(t_amb, 4));
    const double q_tps_conv_cool = 16.0 * std::sqrt(std::max(cache.atmo.density_kg_m3, 0.01)) * std::max(0.0, temp_tps_k_ - t_amb);
    temp_tps_k_ = clamp(temp_tps_k_ + ((q_tps_in_w - q_tps_rad_w - q_tps_conv_cool) / 14000.0) * dt, 220.0, 2200.0);

    // Thin-wall Titanium Grid-Fin Leading Edge (thermal capacity ~ 4.2 kJ/(m^2*K), emissivity 0.72 -> glows cherry-red at Mach 2+!)
    const double fin_exp = params_.has_grid_fins ? (0.15 + 0.85 * actuators_.state().grid_fin_deploy) : 0.0;
    const double q_fin_in_w = cache.aero.fin_heat_flux_kw_m2 * 1000.0 * fin_exp * 0.82;
    const double q_fin_rad_w = 0.72 * kSigmaSB * (std::pow(temp_grid_fin_k_, 4) - std::pow(t_amb, 4));
    const double q_fin_conv_cool = 26.0 * std::sqrt(std::max(cache.atmo.density_kg_m3, 0.01)) * std::max(0.0, temp_grid_fin_k_ - t_amb);
    temp_grid_fin_k_ = clamp(temp_grid_fin_k_ + ((q_fin_in_w - q_fin_rad_w - q_fin_conv_cool) / 4200.0) * dt, 220.0, 1750.0);
    heat_load_mj_m2_ += (cache.aero.heat_flux_kw_m2 + cache.aero.recirc_heat_flux_kw_m2) * 1e-3 * dt;

    // Transonic Double Sonic-Boom Detector (decelerating through Mach 1.0 below 16 km!)
    if (prev_mach_ >= 1.02 && cache.aero.mach < 1.02 && cache.contact.altitude_agl_m < 16000.0) {
        sonic_boom_timer_s_ = 0.75;
        sonic_boom_overpressure_pa_ = clamp(185.0 * std::sqrt(std::max(cache.aero.dynamic_pressure_pa, 500.0) / 14000.0), 45.0, 420.0);
    }
    prev_mach_ = cache.aero.mach;
    if (sonic_boom_timer_s_ > 0.0) {
        sonic_boom_timer_s_ = std::max(0.0, sonic_boom_timer_s_ - dt);
        if (sonic_boom_timer_s_ <= 0.0) sonic_boom_overpressure_pa_ = 0.0;
    }

    // Accumulate exact 400 Hz Delta-V loss budget
    const double mass = std::max(state_.mass_kg, params_.dry_mass_kg);
    const Mat3 R_lb = state_.quat_lb.toRotationMatrix();
    if (last_prop_.thrust_vac_n > 100.0) {
        dv_ideal_ += (last_prop_.thrust_vac_n / mass) * dt;
        dv_backpress_loss_ += (last_prop_.backpressure_loss_n / mass) * dt;
        dv_grav_loss_ += cache.atmo.gravity_m_s2 * dt;

        const Vec3 f_th_l = R_lb * last_prop_.force_b;
        const double f_mag = f_th_l.norm();
        if (f_mag > 1.0) {
            const double cos_vert = clamp(f_th_l.z() / f_mag, 0.0, 1.0);
            dv_steer_loss_ += (f_mag / mass) * (1.0 - cos_vert) * dt;
        }
    }
    const double spd = state_.vel_l.norm();
    if (spd > 1.0) {
        const Vec3 f_aero_l = R_lb * last_aero_.force_b;
        const double a_drag = -f_aero_l.dot(state_.vel_l / spd) / mass;
        if (a_drag > 0.0) {
            dv_drag_loss_ += a_drag * dt;
        }
    }
}

Vec3 RigidBody6DoF::flex_imu_gyro_coupling_b() const {
    if (!params_.enable_flex_mode) return Vec3::Zero();
    // Lateral bending velocity in body X/Y projects onto IMU angular rate via modal slope psi_imu
    return Vec3(-params_.flex_imu_slope * state_.flex_vxy.y(),
                 params_.flex_imu_slope * state_.flex_vxy.x(),
                 0.0);
}

icd::PlantTruthTelemetry RigidBody6DoF::telemetry() const {
    icd::PlantTruthTelemetry t;
    const Mat3 R_lb = state_.quat_lb.toRotationMatrix();
    const double z_cg = params_.cg_z_from_nozzle(state_.mass_kg, actuators_.state().leg_deploy_progress);

    t.pos_l = state_.pos_l;
    t.nozzle_pos_l = state_.pos_l - R_lb * Vec3(0.0, 0.0, z_cg);
    t.vel_l = state_.vel_l;
    t.quat_lb = state_.quat_lb;
    t.omega_b = state_.omega_b;
    t.mass_kg = state_.mass_kg;
    t.propellant_kg = params_.propellant_mass(state_.mass_kg);
    t.cg_z_m = z_cg;
    t.mass_dot_kg_s = last_prop_.mass_dot_kg_s;
    t.rcs_prop_used_kg = actuators_.state().rcs_prop_used_kg;

    t.actual_thrust_n = last_prop_.thrust_mag_n;
    t.actual_throttle = actuators_.state().throttle;
    t.active_engines_mask = last_prop_.active_engines_mask;
    t.failed_engines_mask = actuators_.failed_engines_mask();
    t.tea_teb_flash = actuators_.state().tea_teb_flash;
    t.actual_gimbal_y_rad = last_prop_.eff_gimbal_y_rad;
    t.actual_gimbal_z_rad = last_prop_.eff_gimbal_z_rad;
    t.actual_rcs_torque_nm = last_prop_.rcs_torque_nm;
    t.actual_rcs_coast_xy_nm = last_prop_.rcs_coast_xy_nm;
    t.actual_grid_fins_rad = actuators_.state().grid_fins_rad;
    t.grid_fin_deploy = actuators_.state().grid_fin_deploy;
    t.leg_deploy_progress = actuators_.state().leg_deploy_progress;

    t.wind_l = last_wind_l_;
    t.force_thrust_l = R_lb * last_prop_.force_b;
    t.force_aero_l = R_lb * last_aero_.force_b;
    t.force_contact_l = last_contact_.force_l;
    t.dynamic_pressure_pa = last_aero_.dynamic_pressure_pa;
    t.mach = last_aero_.mach;
    t.aoa_rad = last_aero_.aoa_rad;
    t.alpha_deg = last_aero_.alpha_deg;
    t.beta_deg = last_aero_.beta_deg;
    t.q_alpha_pa_deg = last_aero_.q_alpha_pa_deg;
    t.heat_flux_kw_m2 = last_aero_.heat_flux_kw_m2;
    t.temp_tps_k = temp_tps_k_;
    t.temp_grid_fin_k = temp_grid_fin_k_;
    t.heat_load_mj_m2 = heat_load_mj_m2_;
    t.sonic_boom_active = sonic_boom_timer_s_ > 0.0;
    t.sonic_boom_overpressure_pa = sonic_boom_overpressure_pa_;
    t.flex_deflection_mm = state_.flex_xy.norm() * 1000.0;
    t.flex_vel_mm_s = state_.flex_vxy.norm() * 1000.0;
    t.lox_mass_kg = t.propellant_kg * clamp(params_.lox_mass_fraction, 0.5, 0.85);
    t.rp1_mass_kg = std::max(0.0, t.propellant_kg - t.lox_mass_kg);
    t.static_margin_m = last_aero_.static_margin_m;
    t.srp_drag_factor = last_aero_.srp_drag_factor;
    t.slosh_disp_m = state_.slosh_xy;

    // Specific force magnitude and axial/lateral G-load components in Body frame B
    const Vec3 sf_l = specific_force_l();
    const Vec3 specific_force_b = R_lb.transpose() * sf_l;
    t.g_load = sf_l.norm() / kGravity0;
    t.g_axial = specific_force_b.z() / kGravity0;
    t.g_lateral = std::hypot(specific_force_b.x(), specific_force_b.y()) / kGravity0;

    t.legs_in_contact = last_contact_.legs_in_contact;
    t.leg_forces_n = last_contact_.leg_forces_n;
    t.leg_stroke_m = last_contact_.leg_stroke_m;
    t.leg_crush_pct = last_contact_.leg_crush_pct;
    t.body_struck_ground = last_contact_.body_struck_ground;
    t.off_deck_splashdown = last_contact_.off_deck_splashdown;
    t.altitude_agl_m = last_contact_.altitude_agl_m;

    t.deck_heave_m = last_deck_.heave_m;
    t.deck_pitch_rad = last_deck_.pitch_rad;
    t.deck_roll_rad = last_deck_.roll_rad;

    t.dv_ideal_m_s = dv_ideal_;
    t.dv_gravity_loss_m_s = dv_grav_loss_;
    t.dv_drag_loss_m_s = dv_drag_loss_;
    t.dv_steering_loss_m_s = dv_steer_loss_;
    t.dv_backpressure_loss_m_s = dv_backpress_loss_;

    // Phase 3A High-Fidelity Truth Diagnostics
    t.ground_effect_force_n = last_aero_.ground_effect_force_n;
    t.recirc_heat_flux_kw_m2 = last_aero_.recirc_heat_flux_kw_m2;
    t.fin_wake_eff = last_aero_.fin_wake_eff;
    t.aero_induced_roll_nm = last_aero_.aero_induced_roll_nm;
    t.turbopump_rpm_pct = last_prop_.turbopump_rpm_pct;
    t.chamber_pressure_bar = last_prop_.chamber_pressure_bar;
    t.tank_pressure_bar = actuators_.state().tank_pressure_bar;
    t.pogo_accel_g = last_pogo_accel_g_;
    t.cavitation_active = actuators_.state().cavitation_active;
    t.hyd_pressure_bar = actuators_.state().hyd_pressure_bar;
    t.grid_fin_jam_mask = actuators_.state().grid_fin_jam_mask;
    t.geodetic_alt_m = last_geodetic_alt_m_;
    t.coriolis_accel_m_s2 = last_coriolis_accel_m_s2_;
    return t;
}

} // namespace rocket::plant
