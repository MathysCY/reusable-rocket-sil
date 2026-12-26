#pragma once

#include <Eigen/Core>
#include <Eigen/Geometry>
#include <algorithm>
#include <cmath>
#include <numbers>

namespace rocket {

using Vec2 = Eigen::Vector2d;
using Vec3 = Eigen::Vector3d;
using Vec4 = Eigen::Vector4d;
using Mat3 = Eigen::Matrix3d;
using Mat4 = Eigen::Matrix4d;
using Quat = Eigen::Quaterniond;

constexpr double kPi = std::numbers::pi;
constexpr double kDeg2Rad = kPi / 180.0;
constexpr double kRad2Deg = 180.0 / kPi;
constexpr double kGravity0 = 9.80665; // Standard sea-level gravity [m/s^2]

inline double clamp(double v, double lo, double hi) {
    return std::max(lo, std::min(v, hi));
}

inline Mat3 skew(const Vec3& v) {
    Mat3 m;
    m << 0.0, -v.z(), v.y(),
         v.z(), 0.0, -v.x(),
        -v.y(), v.x(), 0.0;
    return m;
}

/// SO(3) exponential map: rotation vector dtheta [rad] -> unit quaternion (Hamilton, B->L)
inline Quat exp_so3_quat(const Vec3& dtheta) {
    const double angle = dtheta.norm();
    if (angle < 1e-8) {
        Quat q(1.0, 0.5 * dtheta.x(), 0.5 * dtheta.y(), 0.5 * dtheta.z());
        return q.normalized();
    }
    const double half = 0.5 * angle;
    const Vec3 axis = dtheta / angle;
    return Quat(std::cos(half), axis.x() * std::sin(half), axis.y() * std::sin(half), axis.z() * std::sin(half)).normalized();
}

/// SO(3) logarithm map: unit quaternion -> rotation vector [rad] in [-pi, pi]
inline Vec3 log_so3_quat(const Quat& q_in) {
    Quat q = q_in.normalized();
    if (q.w() < 0.0) {
        q.coeffs() = -q.coeffs();
    }
    const Vec3 v = q.vec();
    const double v_norm = v.norm();
    if (v_norm < 1e-8) {
        return 2.0 * v;
    }
    const double angle = 2.0 * std::atan2(v_norm, q.w());
    return (angle / v_norm) * v;
}

/// Ensure unit norm and positive scalar part (optional hemisphere canonicalization)
inline Quat canonicalize_quat(const Quat& q_in) {
    Quat q = q_in.normalized();
    if (q.w() < 0.0) {
        q.coeffs() = -q.coeffs();
    }
    return q;
}

/// Compute rocket tilt angle [rad] between body longitudinal axis (+Zb) and vertical (+Zl)
inline double tilt_angle_rad(const Quat& q_lb) {
    const Vec3 zb_in_l = q_lb.toRotationMatrix().col(2);
    return std::acos(clamp(zb_in_l.z(), -1.0, 1.0));
}

/// Quaternion derivative dq/dt = 0.5 * q * [0, omega_b] (Hamilton convention)
inline Vec4 quat_derivative_wxyz(const Quat& q, const Vec3& omega_b) {
    const Quat q_omega(0.0, omega_b.x(), omega_b.y(), omega_b.z());
    const Quat dq = q * q_omega;
    return Vec4(0.5 * dq.w(), 0.5 * dq.x(), 0.5 * dq.y(), 0.5 * dq.z());
}

/// ZYX Euler angles (roll around X, pitch around Y, yaw around Z) in radians
inline Vec3 quat_to_rpy(const Quat& q_lb) {
    const Mat3 R = q_lb.toRotationMatrix();
    const double roll  = std::atan2(R(2, 1), R(2, 2));
    const double pitch = std::asin(clamp(-R(2, 0), -1.0, 1.0));
    const double yaw   = std::atan2(R(1, 0), R(0, 0));
    return Vec3(roll, pitch, yaw);
}

/// Construct quaternion from RPY (roll-X, pitch-Y, yaw-Z intrinsic = Z*Y*X)
inline Quat rpy_to_quat(double roll, double pitch, double yaw) {
    const Eigen::AngleAxisd rx(roll, Vec3::UnitX());
    const Eigen::AngleAxisd ry(pitch, Vec3::UnitY());
    const Eigen::AngleAxisd rz(yaw, Vec3::UnitZ());
    return Quat(rz * ry * rx).normalized();
}

} // namespace rocket
