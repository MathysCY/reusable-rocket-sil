#include "atmosphere_wind.hpp"
#include <cmath>

namespace rocket::plant {

namespace {
constexpr double kEarthRadiusM = 6371000.0;
constexpr double kGasConstAir = 287.05287;
constexpr double kGammaAir = 1.4;
} // namespace

AtmosphereWind::AtmosphereWind(const icd::WindConfig& cfg, uint64_t seed)
    : cfg_(cfg), rng_(seed) {}

void AtmosphereWind::reset(const icd::WindConfig& cfg, uint64_t seed) {
    cfg_ = cfg;
    rng_.seed(seed);
    turb_l_.setZero();
    runtime_gusts_.clear();
}

AtmoState AtmosphereWind::sample_atmosphere(double altitude_m) const {
    const double h = std::max(0.0, altitude_m);
    double T = 288.15;
    double P = 101325.0;

    // Multi-layer ISA standard atmosphere (0 to 50 km)
    if (h <= 11000.0) {
        constexpr double L = -0.0065;
        T = 288.15 + L * h;
        P = 101325.0 * std::pow(T / 288.15, -kGravity0 / (L * kGasConstAir));
    } else if (h <= 20000.0) {
        T = 216.65;
        constexpr double P11 = 22632.06;
        P = P11 * std::exp(-kGravity0 * (h - 11000.0) / (kGasConstAir * T));
    } else if (h <= 32000.0) {
        constexpr double L = 0.001;
        constexpr double P20 = 5474.889;
        T = 216.65 + L * (h - 20000.0);
        P = P20 * std::pow(T / 216.65, -kGravity0 / (L * kGasConstAir));
    } else if (h <= 47000.0) {
        constexpr double L = 0.0028;
        constexpr double P32 = 868.0187;
        T = 228.65 + L * (h - 32000.0);
        P = P32 * std::pow(T / 228.65, -kGravity0 / (L * kGasConstAir));
    } else {
        T = 270.65;
        constexpr double P47 = 110.9063;
        P = P47 * std::exp(-kGravity0 * (h - 47000.0) / (kGasConstAir * T));
    }

    AtmoState out;
    out.temperature_k = T;
    out.pressure_pa = P;
    out.density_kg_m3 = (P / (kGasConstAir * T)) * cfg_.air_density_scale;
    out.speed_of_sound_m_s = std::sqrt(kGammaAir * kGasConstAir * T);
    const double r_ratio = kEarthRadiusM / (kEarthRadiusM + h);
    out.gravity_m_s2 = kGravity0 * r_ratio * r_ratio;
    return out;
}

void AtmosphereWind::step_turbulence(double dt, double vehicle_speed_m_s) {
    if (cfg_.turbulence_intensity <= 1e-6 || dt <= 0.0) {
        turb_l_.setZero();
        return;
    }
    // Dryden-style 1st-order correlated turbulence (scale length L_w = 150 m)
    constexpr double L_w = 150.0;
    const double tau = L_w / std::max(vehicle_speed_m_s, 15.0);
    const double alpha = std::exp(-dt / tau);
    const double sigma_step = cfg_.turbulence_intensity * std::sqrt(std::max(0.0, 1.0 - alpha * alpha));

    turb_l_.x() = alpha * turb_l_.x() + sigma_step * normal_(rng_);
    turb_l_.y() = alpha * turb_l_.y() + sigma_step * normal_(rng_);
    turb_l_.z() = alpha * turb_l_.z() + 0.35 * sigma_step * normal_(rng_);
}

Vec3 AtmosphereWind::wind_velocity_l(double time_s, double altitude_m) const {
    const double h_km = std::max(0.0, altitude_m) * 1e-3;
    // Boundary layer taper very close to ground (0 to 15 m)
    const double bl_factor = clamp(0.35 + 0.65 * std::pow(clamp(altitude_m / 15.0, 0.0, 1.0), 0.3), 0.35, 1.0);

    // Mean wind + altitude shear magnitude + wind direction rotation
    const Vec2 w0(cfg_.mean_wind_ground_l.x(), cfg_.mean_wind_ground_l.y());
    const double w0_mag = w0.norm();
    const double base_ang = (w0_mag > 1e-6) ? std::atan2(w0.y(), w0.x()) : 0.0;
    const double ang = base_ang + (cfg_.wind_direction_shear_deg_per_km * kDeg2Rad) * h_km;
    const double mag = (w0_mag + cfg_.wind_shear_per_km * h_km) * bl_factor;

    Vec3 wind(mag * std::cos(ang), mag * std::sin(ang), cfg_.mean_wind_ground_l.z());

    // Configured discrete 1-cosine gust
    if (cfg_.gust_start_s >= 0.0 && cfg_.gust_duration_s > 1e-3) {
        const double tau = time_s - cfg_.gust_start_s;
        if (tau >= 0.0 && tau <= cfg_.gust_duration_s) {
            const double shape = 0.5 * (1.0 - std::cos(2.0 * kPi * tau / cfg_.gust_duration_s));
            wind += shape * cfg_.gust_peak_l;
        }
    }

    // Runtime-injected gusts
    for (const auto& g : runtime_gusts_) {
        const double tau = time_s - g.start_s;
        if (tau >= 0.0 && tau <= g.duration_s && g.duration_s > 1e-3) {
            const double shape = 0.5 * (1.0 - std::cos(2.0 * kPi * tau / g.duration_s));
            wind += shape * g.peak_l;
        }
    }

    // Add correlated turbulence (tapered near ground)
    wind += bl_factor * turb_l_;
    return wind;
}

void AtmosphereWind::inject_gust(double start_s, double duration_s, const Vec3& peak_l) {
    runtime_gusts_.push_back(GustEvent{start_s, duration_s, peak_l});
}

} // namespace rocket::plant
