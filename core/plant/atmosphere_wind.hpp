#pragma once

#include "icd_packets.hpp"
#include <random>
#include <vector>

namespace rocket::plant {

struct AtmoState {
    double density_kg_m3 = 1.225;
    double pressure_pa = 101325.0;
    double temperature_k = 288.15;
    double speed_of_sound_m_s = 340.294;
    double gravity_m_s2 = kGravity0;
};

struct GustEvent {
    double start_s = 0.0;
    double duration_s = 3.0;
    Vec3 peak_l = Vec3::Zero();
};

class AtmosphereWind {
public:
    explicit AtmosphereWind(const icd::WindConfig& cfg, uint64_t seed = 12345);

    /// ISA Standard Atmosphere + inverse-square gravity at altitude z [m]
    AtmoState sample_atmosphere(double altitude_m) const;

    /// Advance Dryden/OU turbulence filter by dt [s]
    void step_turbulence(double dt, double vehicle_speed_m_s);

    /// Total wind velocity in Local Pad frame L [m/s] at time t and altitude z
    Vec3 wind_velocity_l(double time_s, double altitude_m) const;

    /// Inject a discrete 1-cosine gust at runtime (for live SIL testing)
    void inject_gust(double start_s, double duration_s, const Vec3& peak_l);

    void reset(const icd::WindConfig& cfg, uint64_t seed);

private:
    icd::WindConfig cfg_;
    std::mt19937_64 rng_;
    std::normal_distribution<double> normal_{0.0, 1.0};
    Vec3 turb_l_ = Vec3::Zero();
    std::vector<GustEvent> runtime_gusts_;
};

} // namespace rocket::plant
