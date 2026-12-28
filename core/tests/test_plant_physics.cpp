#include <gtest/gtest.h>
#include "rigid_body_6dof.hpp"
#include "sensor_suite.hpp"
#include "config_loader.hpp"

using namespace rocket;

TEST(PlantPhysics, VacuumFreeFallMatchesAnalyticalSolution) {
    auto sc = sil::make_default_orbital_scenario();
    sc.wind.air_density_scale = 0.0; // Vacuum
    sc.wind.turbulence_intensity = 0.0;
    sc.wind.mean_wind_ground_l.setZero();
    sc.vehicle.enable_spherical_earth = false; // Analytical flat-Earth vacuum check

    plant::RigidBody6DoF plant(sc.vehicle, sc.wind, 1);
    plant::RigidBodyState s0;
    s0.pos_l = Vec3(0.0, 0.0, 5000.0);
    s0.vel_l = Vec3(10.0, -5.0, 0.0);
    s0.quat_lb = Quat::Identity();
    s0.omega_b = Vec3::Zero();
    s0.mass_kg = sc.vehicle.dry_mass_kg;
    plant.set_state(s0);

    icd::ActuatorCommand cmd;
    const double dt = 0.0025;
    const double T = 4.0;
    const int steps = static_cast<int>(T / dt);
    for (int i = 0; i < steps; ++i) {
        plant.step(dt, cmd);
    }

    // Check analytical kinematics (with tiny altitude gravity gradient ~0.15% at 5 km)
    EXPECT_NEAR(plant.state().pos_l.x(), 10.0 * T, 1e-4);
    EXPECT_NEAR(plant.state().pos_l.y(), -5.0 * T, 1e-4);
    EXPECT_NEAR(plant.state().pos_l.z(), 5000.0 - 0.5 * kGravity0 * T * T, 0.25);
    EXPECT_NEAR(plant.state().vel_l.z(), -kGravity0 * T, 0.12);
}

TEST(PlantPhysics, VacuumTorqueFreeAngularMomentumConserved) {
    auto sc = sil::make_default_orbital_scenario();
    sc.wind.air_density_scale = 0.0;
    plant::RigidBody6DoF plant(sc.vehicle, sc.wind, 2);

    plant::RigidBodyState s0;
    s0.pos_l = Vec3(0.0, 0.0, 5000.0);
    s0.vel_l = Vec3::Zero();
    s0.quat_lb = rpy_to_quat(0.2, -0.3, 0.4);
    s0.omega_b = Vec3(0.3, -0.5, 1.2); // Non-principal spin triggers Euler nutation
    s0.mass_kg = sc.vehicle.dry_mass_kg;
    plant.set_state(s0);

    const Mat3 J = sc.vehicle.inertia_body(s0.mass_kg);
    const Vec3 L0_inertial = s0.quat_lb.toRotationMatrix() * (J * s0.omega_b);
    const double E0_rot = 0.5 * s0.omega_b.dot(J * s0.omega_b);

    icd::ActuatorCommand cmd;
    for (int i = 0; i < 1600; ++i) {
        plant.step(0.0025, cmd);
    }

    const Vec3 L1_inertial = plant.state().quat_lb.toRotationMatrix() * (J * plant.state().omega_b);
    const double E1_rot = 0.5 * plant.state().omega_b.dot(J * plant.state().omega_b);

    EXPECT_NEAR((L1_inertial - L0_inertial).norm(), 0.0, 1e-2);
    EXPECT_NEAR(E1_rot, E0_rot, 1e-2);
    EXPECT_NEAR(plant.state().quat_lb.norm(), 1.0, 1e-12);
}

TEST(PlantPhysics, StaticEquilibriumOnPadAndImuSpecificForceSign) {
    auto sc = sil::make_default_hopper_scenario();
    sc.wind.mean_wind_ground_l.setZero();
    sc.wind.turbulence_intensity = 0.0;
    sc.initial_conditions.start_as_hop = true;
    sc.sensors.perfect_sensors = true;

    plant::RigidBody6DoF plant(sc.vehicle, sc.wind, 3);
    plant.initialize(sc.initial_conditions);
    plant::SensorSuite sensors(sc.sensors, 3);

    icd::ActuatorCommand cmd;
    cmd.deploy_legs = true;
    cmd.engine_ignition = false;

    // Settle on the 4 landing legs for 5 seconds
    for (int i = 0; i < 2000; ++i) {
        plant.step(0.0025, cmd);
    }

    const auto t = plant.telemetry();
    EXPECT_EQ(t.legs_in_contact, 4);
    EXPECT_NEAR(t.vel_l.norm(), 0.0, 0.05);
    EXPECT_NEAR(tilt_angle_rad(t.quat_lb) * kRad2Deg, 0.0, 0.1);

    // Critical aerospace check: resting upright IMU MUST read [0, 0, +g0]^T!
    const auto pkt = sensors.sample(1, 0.01, plant);
    EXPECT_NEAR(pkt.imu.accel_specific_b.x(), 0.0, 0.02);
    EXPECT_NEAR(pkt.imu.accel_specific_b.y(), 0.0, 0.02);
    EXPECT_NEAR(pkt.imu.accel_specific_b.z(), kGravity0, 0.02);
}

TEST(PlantPhysics, TvcGimbalTorqueDirectionMatchesConvention) {
    auto sc = sil::make_default_hopper_scenario();
    sc.wind.air_density_scale = 0.0;
    plant::RigidBody6DoF plant(sc.vehicle, sc.wind, 4);

    plant::RigidBodyState s0;
    s0.pos_l = Vec3(0.0, 0.0, 2000.0);
    s0.vel_l = Vec3::Zero();
    s0.quat_lb = Quat::Identity();
    s0.omega_b = Vec3::Zero();
    s0.mass_kg = sc.vehicle.dry_mass_kg + sc.vehicle.initial_propellant_kg;
    plant.set_state(s0);

    // Command positive gimbal_y -> tau_y = -L*T*sin(dy) < 0 => negative omega_y
    icd::ActuatorCommand cmd;
    cmd.engine_ignition = true;
    cmd.throttle = 0.8;
    cmd.gimbal_y_rad = 5.0 * kDeg2Rad;
    cmd.gimbal_z_rad = 0.0;

    for (int i = 0; i < 200; ++i) {
        plant.step(0.0025, cmd);
    }
    EXPECT_LT(plant.state().omega_b.y(), -0.05);
    EXPECT_NEAR(plant.state().omega_b.z(), 0.0, 1e-4); // Single TVC creates zero roll torque
}

TEST(PlantPhysics, JetDampingDampsAngularRateWhileBurningInVacuum) {
    auto sc = sil::make_default_orbital_scenario();
    sc.wind.air_density_scale = 0.0;
    sc.vehicle.enable_slosh = false;
    plant::RigidBody6DoF plant(sc.vehicle, sc.wind, 11);

    plant::RigidBodyState s0;
    s0.pos_l = Vec3(0.0, 0.0, 5000.0);
    s0.vel_l = Vec3::Zero();
    s0.quat_lb = Quat::Identity();
    s0.omega_b = Vec3(0.0, 0.5, 0.0); // Initial pitch rate [rad/s]
    s0.mass_kg = sc.vehicle.dry_mass_kg + 6000.0;
    plant.set_state(s0);

    icd::ActuatorCommand cmd;
    cmd.engine_ignition = true;
    cmd.engine_cmd_mask = 0x001u;
    cmd.throttle = 1.0;

    for (int i = 0; i < 800; ++i) {
        plant.step(0.0025, cmd);
    }
    // Physical jet damping MUST strictly reduce angular rate (never spin up!)
    EXPECT_LT(std::abs(plant.state().omega_b.y()), 0.5);
    EXPECT_GT(plant.state().omega_b.y(), 0.0);
}

TEST(PlantPhysics, ActiveGridFinsGenerateAerodynamicTorqueInTailFirstDescent) {
    auto sc = sil::make_default_orbital_scenario();
    sc.wind.mean_wind_ground_l.setZero();
    sc.wind.turbulence_intensity = 0.0;
    sc.vehicle.enable_slosh = false;
    plant::RigidBody6DoF plant(sc.vehicle, sc.wind, 12);

    plant::RigidBodyState s0;
    s0.pos_l = Vec3(0.0, 0.0, 2000.0);
    s0.vel_l = Vec3(0.0, 0.0, -120.0); // Fast tail-first descent
    s0.quat_lb = Quat::Identity();
    s0.omega_b = Vec3::Zero();
    s0.mass_kg = sc.vehicle.dry_mass_kg + 6000.0;
    plant.set_state(s0);

    // Deflect +Y/-Y fins positively -> positive pitch torque around Yb
    icd::ActuatorCommand cmd;
    cmd.grid_fin_cmd_rad = {0.0, 0.0, 15.0 * kDeg2Rad, 15.0 * kDeg2Rad};
    for (int i = 0; i < 400; ++i) {
        plant.step(0.0025, cmd);
    }
    EXPECT_GT(plant.state().omega_b.y(), 0.05);
}

TEST(PlantPhysics, StowedLegsOrNozzleImpactTriggersBodyStrikeNotLegContact) {
    auto sc = sil::make_default_orbital_scenario();
    sc.wind.mean_wind_ground_l.setZero();
    sc.wind.turbulence_intensity = 0.0;
    plant::RigidBody6DoF plant(sc.vehicle, sc.wind, 13);

    plant::RigidBodyState s0;
    const double m = sc.vehicle.dry_mass_kg + 2000.0;
    const double z_cg = sc.vehicle.cg_z_from_nozzle(m);
    s0.pos_l = Vec3(0.0, 0.0, z_cg - 0.15); // Nozzle below ground with legs stowed
    s0.vel_l = Vec3(0.0, 0.0, -3.0);
    s0.quat_lb = Quat::Identity();
    s0.mass_kg = m;
    plant.set_state(s0);

    icd::ActuatorCommand cmd;
    cmd.deploy_legs = false;
    plant.step(0.0025, cmd);

    EXPECT_TRUE(plant.body_struck_ground());
    EXPECT_EQ(plant.legs_in_contact(), 0);
    EXPECT_FALSE(plant.leg_contact_switch());
}

TEST(PlantPhysics, CrushCoreAbsorbsHardImpactAndAsdsDetectsOffDeckSplashdown) {
    auto sc = sil::make_default_orbital_scenario();
    sc.sea_state.enable_asds = true;
    sc.sea_state.sea_state = 3;
    sc.sea_state.enforce_deck_bounds = true;
    sc.wind.mean_wind_ground_l.setZero();
    sc.wind.turbulence_intensity = 0.0;

    // 1. Hard vertical touchdown on deck center -> plastic crush core activates
    plant::RigidBody6DoF plant_on(sc.vehicle, sc.wind, 14, sc.sea_state);
    icd::InitialConditions ic_init;
    ic_init.start_as_hop = true;
    plant_on.initialize(ic_init); // Starts with deployed legs
    auto s = plant_on.state();
    s.pos_l.z() += 0.5;
    s.vel_l = Vec3(0.0, 0.0, -4.5); // Hard impact
    plant_on.set_state(s);

    icd::ActuatorCommand cmd;
    cmd.deploy_legs = true;
    double max_crush = 0.0;
    for (int i = 0; i < 400; ++i) {
        plant_on.step(0.0025, cmd);
        const auto tel = plant_on.telemetry();
        for (double c : tel.leg_crush_pct) max_crush = std::max(max_crush, c);
    }
    EXPECT_GT(max_crush, 1.0);
    EXPECT_FALSE(plant_on.off_deck_splashdown());

    // 2. Landing 70 m off barge center -> triggers off_deck_splashdown
    plant::RigidBody6DoF plant_off(sc.vehicle, sc.wind, 15, sc.sea_state);
    plant_off.initialize(ic_init);
    auto s2 = plant_off.state();
    s2.pos_l.x() = 75.0; // Well past 46 m half-length
    s2.pos_l.z() = sc.vehicle.cg_z_from_nozzle(s2.mass_kg, 1.0) - sc.vehicle.leg_touchdown_z_m - 2.5;
    s2.vel_l = Vec3(0.0, 0.0, -4.0);
    plant_off.set_state(s2);
    plant_off.step(0.0025, cmd);
    EXPECT_TRUE(plant_off.off_deck_splashdown());
}

TEST(PlantPhysics, LegDeploymentShiftsCgDownwardAndIncreasesRollInertia) {
    const auto sc = sil::make_default_orbital_scenario();
    const double m = sc.vehicle.dry_mass_kg + 1500.0;
    const double cg_stowed = sc.vehicle.cg_z_from_nozzle(m, 0.0);
    const double cg_deployed = sc.vehicle.cg_z_from_nozzle(m, 1.0);
    EXPECT_LT(cg_deployed, cg_stowed - 0.20); // Heavy carbon legs swing below Octaweb, lowering CG
    EXPECT_GT(cg_deployed, cg_stowed - 0.80);

    const Mat3 J_stowed = sc.vehicle.inertia_body(m, 0.0);
    const Mat3 J_deployed = sc.vehicle.inertia_body(m, 1.0);
    EXPECT_GT(J_deployed(2, 2), J_stowed(2, 2) * 1.45); // Wide deployed legs substantially increase roll inertia
    EXPECT_LE(sc.vehicle.leg_touchdown_z_m, -2.5);      // Generous Merlin bell ground clearance (~1.9 m clear air)
}

// =============================================================================
// Phase 3A High-Fidelity Plant Physics Verification Tests (6 Dedicated Tests)
// =============================================================================

TEST(PlantPhysics, GroundEffectAddsThrustPerturbationAndOctawebHeatingBelow30m) {
    auto sc = sil::make_default_orbital_scenario();
    sc.wind.mean_wind_ground_l.setZero();
    sc.wind.turbulence_intensity = 0.0;
    sc.vehicle.enable_ground_effect = true;
    sc.vehicle.enable_slosh = false;

    const double m = sc.vehicle.dry_mass_kg + 4000.0;
    const double z_cg = sc.vehicle.cg_z_from_nozzle(m, 0.0);

    // 1. Single-engine burn at 5 m nozzle AGL -> positive ground cushion + reflected octaweb heat
    plant::RigidBody6DoF plant_1eng(sc.vehicle, sc.wind, 31);
    plant::RigidBodyState s_low;
    s_low.pos_l = Vec3(0.0, 0.0, z_cg + 5.0);
    s_low.vel_l = Vec3(0.0, 0.0, -1.0);
    s_low.quat_lb = Quat::Identity();
    s_low.mass_kg = m;
    plant_1eng.set_state(s_low);

    icd::ActuatorCommand cmd1;
    cmd1.engine_ignition = true;
    cmd1.engine_cmd_mask = 0x001u;
    cmd1.throttle = 0.85;
    for (int i = 0; i < 200; ++i) {
        plant_1eng.step(0.0025, cmd1);
        // Keep nozzle near 5 m AGL for steady thermal & cushion probe
        auto s = plant_1eng.state();
        s.pos_l.z() = sc.vehicle.cg_z_from_nozzle(s.mass_kg, 0.0) + 5.0;
        s.vel_l.setZero();
        plant_1eng.set_state(s);
    }
    const auto t1 = plant_1eng.telemetry();
    EXPECT_GT(t1.ground_effect_force_n, 5000.0);
    EXPECT_GT(t1.recirc_heat_flux_kw_m2, 30.0);
    EXPECT_GT(t1.temp_tps_k, 297.0);

    // 2. 3-engine burn at 5 m nozzle AGL -> inter-jet fountain suckdown (< 0 N)
    plant::RigidBody6DoF plant_3eng(sc.vehicle, sc.wind, 32);
    plant_3eng.set_state(s_low);
    icd::ActuatorCommand cmd3 = cmd1;
    cmd3.engine_cmd_mask = 0x023u; // Center + 2 outer landing engines
    for (int i = 0; i < 160; ++i) {
        plant_3eng.step(0.0025, cmd3);
        auto s = plant_3eng.state();
        s.pos_l.z() = sc.vehicle.cg_z_from_nozzle(s.mass_kg, 0.0) + 5.0;
        s.vel_l.setZero();
        plant_3eng.set_state(s);
    }
    const auto t3 = plant_3eng.telemetry();
    EXPECT_LT(t3.ground_effect_force_n, -5000.0);

    // 3. Out of ground effect (> 30 m AGL) -> strictly zero ground effect
    auto s_hi = plant_1eng.state();
    s_hi.pos_l.z() = z_cg + 80.0;
    plant_1eng.set_state(s_hi);
    const auto t_hi = plant_1eng.telemetry();
    EXPECT_DOUBLE_EQ(t_hi.ground_effect_force_n, 0.0);
    EXPECT_DOUBLE_EQ(t_hi.recirc_heat_flux_kw_m2, 0.0);
}

TEST(PlantPhysics, GridFinLeewardWakeProducesAsymmetricEffectivenessAndInducedRoll) {
    auto sc = sil::make_default_orbital_scenario();
    sc.wind.mean_wind_ground_l.setZero();
    sc.wind.wind_shear_per_km = 0.0;
    sc.wind.turbulence_intensity = 0.0;
    sc.vehicle.enable_slosh = false;

    plant::RigidBodyState s0;
    s0.pos_l = Vec3(0.0, 0.0, 4000.0);
    s0.vel_l = Vec3(55.0, 0.0, -150.0); // ~20 deg AoA toward +X (+X fin windward, -X fin leeward shadow)
    s0.quat_lb = Quat::Identity();
    s0.omega_b = Vec3::Zero();
    s0.mass_kg = sc.vehicle.dry_mass_kg + 5000.0;

    icd::ActuatorCommand cmd;
    cmd.grid_fin_cmd_rad = {12.0 * kDeg2Rad, 12.0 * kDeg2Rad, 0.0, 0.0}; // Symmetric +X/-X deflection

    sc.vehicle.enable_fin_wake_shadow = true;
    plant::RigidBody6DoF plant_wake(sc.vehicle, sc.wind, 33);
    plant_wake.set_state(s0);
    for (int i = 0; i < 80; ++i) {
        plant_wake.step(0.0025, cmd);
        plant_wake.set_state(s0); // Hold kinematic state while fins settle to 12 deg
    }
    const auto tw = plant_wake.telemetry();
    EXPECT_GT(tw.fin_wake_eff[0], 1.03); // Windward +X fin enhanced
    EXPECT_LT(tw.fin_wake_eff[1], 0.90); // Leeward -X fin shadowed by fuselage wake
    EXPECT_GT(std::abs(tw.aero_induced_roll_nm), 500.0);

    sc.vehicle.enable_fin_wake_shadow = false;
    plant::RigidBody6DoF plant_sym(sc.vehicle, sc.wind, 33);
    plant_sym.set_state(s0);
    for (int i = 0; i < 80; ++i) {
        plant_sym.step(0.0025, cmd);
        plant_sym.set_state(s0);
    }
    const auto ts = plant_sym.telemetry();
    for (int i = 0; i < 4; ++i) EXPECT_DOUBLE_EQ(ts.fin_wake_eff[i], 1.0);
    EXPECT_NEAR(ts.aero_induced_roll_nm, 0.0, 1e-6);
}

TEST(PlantPhysics, TurbopumpSpoolUpHeliumTankPressureAndPogoOscillation) {
    auto sc = sil::make_default_orbital_scenario();
    sc.wind.air_density_scale = 0.0;
    sc.vehicle.enable_turbopump_pogo = true;
    sc.vehicle.enable_slosh = false;

    plant::RigidBody6DoF plant(sc.vehicle, sc.wind, 34);
    plant::RigidBodyState s0;
    s0.pos_l = Vec3(0.0, 0.0, 5000.0);
    s0.vel_l = Vec3(0.0, 0.0, -50.0);
    s0.quat_lb = Quat::Identity();
    s0.mass_kg = sc.vehicle.dry_mass_kg + 6000.0;
    plant.set_state(s0);

    icd::ActuatorCommand cmd;
    cmd.engine_ignition = true;
    cmd.engine_cmd_mask = 0x001u;
    cmd.throttle = 0.95;

    for (int i = 0; i < 320; ++i) { // 0.8 s spool-up
        plant.step(0.0025, cmd);
    }
    const auto t_nom = plant.telemetry();
    EXPECT_GT(t_nom.turbopump_rpm_pct, 88.0);
    EXPECT_GT(t_nom.chamber_pressure_bar, 80.0);
    EXPECT_LT(t_nom.tank_pressure_bar, sc.vehicle.nominal_tank_pressure_bar - 0.03);
    EXPECT_GT(t_nom.tank_pressure_bar, 2.8);
    EXPECT_FALSE(t_nom.cavitation_active);

    // Inject Helium ullage tank leak -> depressurizes below 2.15 bar and triggers low-NPSH cavitation
    plant.inject_tank_pressure_leak(2.5);
    for (int i = 0; i < 320; ++i) {
        plant.step(0.0025, cmd);
    }
    const auto t_cav = plant.telemetry();
    EXPECT_LT(t_cav.tank_pressure_bar, 2.15);
    EXPECT_TRUE(t_cav.cavitation_active);

    // Inject POGO accumulator fault -> sustained longitudinal oscillation
    plant.inject_pogo_fault(true);
    double peak_pogo_g = 0.0;
    for (int i = 0; i < 240; ++i) {
        plant.step(0.0025, cmd);
        peak_pogo_g = std::max(peak_pogo_g, std::abs(plant.telemetry().pogo_accel_g));
    }
    EXPECT_GT(peak_pogo_g, 0.05);
}

TEST(PlantPhysics, HydraulicLeakDegradesFinRateAndGridFinJamFreezesSurface) {
    auto sc = sil::make_default_orbital_scenario();
    sc.wind.mean_wind_ground_l.setZero();
    sc.wind.turbulence_intensity = 0.0;

    plant::RigidBodyState s0;
    s0.pos_l = Vec3(0.0, 0.0, 3000.0);
    s0.vel_l = Vec3(0.0, 0.0, -120.0);
    s0.quat_lb = Quat::Identity();
    s0.mass_kg = sc.vehicle.dry_mass_kg + 5000.0;

    // 1. CRS-16 Grid Fin Jam: freeze fin 0 at +16 deg while commanding -15 deg on all fins
    plant::RigidBody6DoF plant_nom(sc.vehicle, sc.wind, 35);
    plant_nom.set_state(s0);
    plant_nom.jam_grid_fin(0, 16.0, false);

    icd::ActuatorCommand cmd;
    cmd.grid_fin_cmd_rad = {-15.0 * kDeg2Rad, -15.0 * kDeg2Rad, -15.0 * kDeg2Rad, -15.0 * kDeg2Rad};
    for (int i = 0; i < 40; ++i) { // 0.10 s
        plant_nom.step(0.0025, cmd);
    }
    const auto t_nom = plant_nom.telemetry();
    EXPECT_EQ(t_nom.grid_fin_jam_mask, 0x01u);
    EXPECT_NEAR(t_nom.actual_grid_fins_rad[0] * kRad2Deg, 16.0, 1e-4);
    EXPECT_LT(t_nom.actual_grid_fins_rad[1] * kRad2Deg, -8.0); // Healthy fin slews fast at 210 bar

    // 2. Hydraulic leak drops pressure < 60 bar -> slows fin slew rate & induces aero blowback
    plant::RigidBody6DoF plant_leak(sc.vehicle, sc.wind, 36);
    plant_leak.set_state(s0);
    plant_leak.inject_hydraulic_leak(180.0);
    icd::ActuatorCommand cmd_zero;
    for (int i = 0; i < 400; ++i) { // Bleed hydraulic circuit for 1.0 s
        plant_leak.step(0.0025, cmd_zero);
    }
    EXPECT_LT(plant_leak.telemetry().hyd_pressure_bar, 60.0);

    for (int i = 0; i < 40; ++i) { // Same 0.10 s command step under low hydraulic pressure
        plant_leak.step(0.0025, cmd);
    }
    const auto t_leak = plant_leak.telemetry();
    EXPECT_GT(t_leak.actual_grid_fins_rad[1] * kRad2Deg, t_nom.actual_grid_fins_rad[1] * kRad2Deg + 4.0);
}

TEST(PlantPhysics, SphericalEarthWgs84CoriolisAndHighAltitudeAtmosphere120km) {
    // 1. 7-layer US-1976 atmosphere from 0 km to 120 km
    plant::AtmosphereWind atmo_model(icd::WindConfig{}, 37);
    const double alts[] = {0.0, 11000.0, 32000.0, 51000.0, 86000.0, 120000.0};
    double prev_rho = 10.0;
    for (double h : alts) {
        const auto st = atmo_model.sample_atmosphere(h);
        double rho_isa = 0.0, p_isa = 0.0, a_isa = 0.0;
        icd::isa_atmosphere_simple(h, rho_isa, p_isa, a_isa);
        EXPECT_GT(st.density_kg_m3, 0.0);
        EXPECT_LT(st.density_kg_m3, prev_rho);
        EXPECT_GT(st.speed_of_sound_m_s, 200.0);
        EXPECT_NEAR(st.density_kg_m3, rho_isa, rho_isa * 1e-4 + 1e-12);
        prev_rho = st.density_kg_m3;
    }
    EXPECT_LT(atmo_model.sample_atmosphere(120000.0).density_kg_m3, 1e-6);

    // 2. Rotating WGS-84 Earth: curvature check at 40 km range + Coriolis check over pad
    auto sc = sil::make_default_orbital_scenario();
    sc.wind.air_density_scale = 0.0;
    sc.vehicle.enable_spherical_earth = true;
    sc.vehicle.launch_latitude_deg = 28.562;

    plant::RigidBody6DoF plant_sph(sc.vehicle, sc.wind, 38);
    plant::RigidBodyState s_far;
    s_far.pos_l = Vec3(40000.0, 0.0, 70000.0); // 40 km downrange, 70 km altitude
    s_far.vel_l = Vec3(0.0, 600.0, 0.0);
    s_far.quat_lb = Quat::Identity();
    s_far.mass_kg = sc.vehicle.dry_mass_kg;
    plant_sph.set_state(s_far);

    const double z_cg = sc.vehicle.cg_z_from_nozzle(s_far.mass_kg, 0.0);
    const auto t_far = plant_sph.telemetry();
    // Earth curvature over 40 km horizontal range adds ~40000^2 / (2 * R_e) ~ +125 m to geodetic altitude
    EXPECT_GT(t_far.geodetic_alt_m, (70000.0 - z_cg) + 100.0);

    // Isolate pure Coriolis deflection directly over pad (x=0 -> horizontal central gravity = 0)
    plant::RigidBodyState s0 = s_far;
    s0.pos_l = Vec3(0.0, 0.0, 70000.0);
    plant_sph.set_state(s0);
    EXPECT_GT(plant_sph.telemetry().coriolis_accel_m_s2, 0.03); // 2 * Omega * sin(28.56 deg) * 600 ~ 0.042 m/s^2

    icd::ActuatorCommand cmd;
    for (int i = 0; i < 1600; ++i) { // 4.0 s coast
        plant_sph.step(0.0025, cmd);
    }
    // Rightward (Eastward, +X) Coriolis deflection in Northern Hemisphere: ~0.5 * 0.042 * 16 ~ +0.33 m
    EXPECT_GT(plant_sph.state().pos_l.x(), 0.25);
}

TEST(PlantPhysics, HighFidelitySensorsImuMisalignmentRadarPlumeAndPlasmaBlackout) {
    // 1. IMU 3x3 scale-factor & axis non-orthogonality matrix
    icd::SensorConfig scfg;
    scfg.perfect_sensors = false;
    scfg.enable_high_fidelity_sensors = true;
    scfg.imu_scale_factor_ppm = 500.0;
    scfg.imu_misalign_deg = 0.25;
    plant::SensorSuite sensors_imu(scfg, 41);
    const double accel_dev = (sensors_imu.imu_accel_matrix() - Mat3::Identity()).norm();
    const double gyro_dev = (sensors_imu.imu_gyro_matrix() - Mat3::Identity()).norm();
    EXPECT_GT(accel_dev, 1e-4);
    EXPECT_GT(gyro_dev, 1e-4);

    // 2. Supersonic RF/plasma GNSS blackout at Mach > 3.6 & high aero heating
    auto sc = sil::make_default_orbital_scenario();
    sc.wind.mean_wind_ground_l.setZero();
    sc.wind.turbulence_intensity = 0.0;
    plant::RigidBody6DoF plant_hyp(sc.vehicle, sc.wind, 42);
    plant::RigidBodyState s_hyp;
    s_hyp.pos_l = Vec3(0.0, 0.0, 16000.0);
    s_hyp.vel_l = Vec3(0.0, 0.0, -1350.0); // Mach ~ 4.5 at 16 km -> strong plasma sheath
    s_hyp.quat_lb = Quat::Identity();
    s_hyp.mass_kg = sc.vehicle.dry_mass_kg + 4000.0;
    plant_hyp.set_state(s_hyp);

    icd::SensorConfig scfg_plasma = scfg;
    scfg_plasma.enable_plasma_blackout = true;
    plant::SensorSuite sens_plasma(scfg_plasma, 43);
    const auto pkt_blackout = sens_plasma.sample(0, 0.01, plant_hyp);
    EXPECT_TRUE(sens_plasma.last_plasma_blackout());
    EXPECT_FALSE(pkt_blackout.gnss.valid);

    scfg_plasma.enable_plasma_blackout = false;
    plant::SensorSuite sens_no_plasma(scfg_plasma, 43);
    const auto pkt_clear = sens_no_plasma.sample(0, 0.01, plant_hyp);
    EXPECT_FALSE(sens_no_plasma.last_plasma_blackout());
    EXPECT_TRUE(pkt_clear.gnss.valid);

    // 3. Exhaust plume interference on Radar Altimeter below 180 m AGL
    plant::RigidBody6DoF plant_burn(sc.vehicle, sc.wind, 44);
    const double m = sc.vehicle.dry_mass_kg + 3000.0;
    const double z_cg = sc.vehicle.cg_z_from_nozzle(m, 0.0);
    plant::RigidBodyState s_burn;
    s_burn.pos_l = Vec3(0.0, 0.0, z_cg + 35.0);
    s_burn.vel_l = Vec3(0.0, 0.0, -10.0);
    s_burn.quat_lb = Quat::Identity();
    s_burn.mass_kg = m;
    plant_burn.set_state(s_burn);

    icd::ActuatorCommand cmd_burn;
    cmd_burn.engine_ignition = true;
    cmd_burn.engine_cmd_mask = 0x001u;
    cmd_burn.throttle = 0.90;
    for (int i = 0; i < 160; ++i) {
        plant_burn.step(0.0025, cmd_burn);
        auto st = plant_burn.state();
        st.pos_l.z() = sc.vehicle.cg_z_from_nozzle(st.mass_kg, 0.0) + 35.0;
        st.vel_l = Vec3(0.0, 0.0, -2.0);
        plant_burn.set_state(st);
    }

    icd::SensorConfig scfg_plume = scfg;
    scfg_plume.enable_radar_plume_interference = true;
    plant::SensorSuite sens_plume(scfg_plume, 45);
    double max_plume_noise = 0.0;
    for (int k = 0; k < 25; ++k) {
        plant_burn.step(0.02, cmd_burn);
        auto st = plant_burn.state();
        st.pos_l.z() = sc.vehicle.cg_z_from_nozzle(st.mass_kg, 0.0) + 35.0;
        st.vel_l = Vec3(0.0, 0.0, -2.0);
        plant_burn.set_state(st);
        const auto pkt = sens_plume.sample(static_cast<uint64_t>(k), 0.02, plant_burn);
        if (pkt.radar.valid) {
            max_plume_noise = std::max(max_plume_noise, std::abs(sens_plume.last_radar_plume_noise_m()));
        }
    }
    EXPECT_GT(max_plume_noise, 0.04);
}
