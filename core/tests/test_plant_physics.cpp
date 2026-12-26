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
