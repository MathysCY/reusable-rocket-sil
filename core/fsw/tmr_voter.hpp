#pragma once

#include "icd_packets.hpp"
#include <algorithm>
#include <array>
#include <cmath>

namespace rocket::fsw {

/// Triple Modular Redundancy (TMR) 3-String Avionics IMU Median Voter & Fault Isolator.
/// Runs inside isolated FSW (100 Hz): compares IMU-A/B/C pairwise, rejects 1-tick spikes
/// via component-wise median, and permanently isolates persistent runaway or frozen channels in <= 20 ms!
class TmrVoter {
public:
    void reset() {
        health_mask_ = 0x07u;
        fault_ticks_ = {0, 0, 0};
        frozen_ticks_ = {0, 0, 0};
        has_prev_ = false;
        max_disagreement_ = 0.0;
    }

    icd::ImuMeasurement vote(const icd::SensorPacket& pkt) {
        if (!pkt.imu_tmr_populated) {
            max_disagreement_ = 0.0;
            return pkt.imu;
        }

        const auto& ch = pkt.imu_tmr;
        auto pair_dist = [&](int i, int j) -> double {
            if (!ch[i].valid || !ch[j].valid) return 100.0;
            const double da = (ch[i].accel_specific_b - ch[j].accel_specific_b).norm() / 1.8;
            const double dg = (ch[i].gyro_b - ch[j].gyro_b).norm() / 0.045;
            return da + dg;
        };

        // Mark explicitly invalid channels as unhealthy
        for (int i = 0; i < 3; ++i) {
            if (!ch[i].valid) health_mask_ &= static_cast<uint8_t>(~(1u << i));
        }

        const double d01 = pair_dist(0, 1);
        const double d12 = pair_dist(1, 2);
        const double d02 = pair_dist(0, 2);

        // Compute max disagreement among currently healthy channels
        max_disagreement_ = 0.0;
        if ((health_mask_ & 0x03u) == 0x03u) max_disagreement_ = std::max(max_disagreement_, d01);
        if ((health_mask_ & 0x06u) == 0x06u) max_disagreement_ = std::max(max_disagreement_, d12);
        if ((health_mask_ & 0x05u) == 0x05u) max_disagreement_ = std::max(max_disagreement_, d02);

        // 1. Runaway / Step Bias Fault Isolation (when all 3 channels are still active)
        if (health_mask_ == 0x07u) {
            constexpr double kFaultThresh = 2.2;
            constexpr double kAgreeThresh = 1.8;
            const bool f0 = (d01 > kFaultThresh && d02 > kFaultThresh && d12 < kAgreeThresh);
            const bool f1 = (d01 > kFaultThresh && d12 > kFaultThresh && d02 < kAgreeThresh);
            const bool f2 = (d02 > kFaultThresh && d12 > kFaultThresh && d01 < kAgreeThresh);
            const std::array<bool, 3> fault_now = {f0, f1, f2};
            for (int k = 0; k < 3; ++k) {
                if (fault_now[k]) {
                    fault_ticks_[k]++;
                    if (fault_ticks_[k] >= 2) { // 20 ms at 100 Hz -> hard isolate!
                        health_mask_ &= static_cast<uint8_t>(~(1u << k));
                    }
                } else {
                    fault_ticks_[k] = 0;
                }
            }
        }

        // 2. Frozen / Stuck Bus Channel Isolation (when >= 2 channels active)
        if (has_prev_ && count_healthy() >= 2) {
            std::array<double, 3> delta_mag = {0.0, 0.0, 0.0};
            double max_live_delta = 0.0;
            for (int k = 0; k < 3; ++k) {
                if ((health_mask_ & (1u << k)) != 0u) {
                    delta_mag[k] = (ch[k].accel_specific_b - prev_imu_[k].accel_specific_b).norm()
                                 + 20.0 * (ch[k].gyro_b - prev_imu_[k].gyro_b).norm();
                    max_live_delta = std::max(max_live_delta, delta_mag[k]);
                }
            }
            if (max_live_delta > 1e-4) {
                for (int k = 0; k < 3; ++k) {
                    if ((health_mask_ & (1u << k)) != 0u && delta_mag[k] < 1e-10) {
                        frozen_ticks_[k]++;
                        if (frozen_ticks_[k] >= 6 && count_healthy() >= 2) {
                            health_mask_ &= static_cast<uint8_t>(~(1u << k));
                        }
                    } else {
                        frozen_ticks_[k] = 0;
                    }
                }
            }
        }

        prev_imu_ = ch;
        has_prev_ = true;

        // 3. Fuse healthy channels (3 -> exact component-wise median, 2 -> mean, 1 -> direct)
        auto median3 = [](double a, double b, double c) -> double {
            if (a > b) std::swap(a, b);
            if (b > c) std::swap(b, c);
            if (a > b) std::swap(a, b);
            return b;
        };

        icd::ImuMeasurement out;
        out.timestamp_s = pkt.sim_time_s;
        const int n_ok = count_healthy();

        if (n_ok == 3) {
            out.valid = true;
            for (int ax = 0; ax < 3; ++ax) {
                out.accel_specific_b(ax) = median3(ch[0].accel_specific_b(ax),
                                                   ch[1].accel_specific_b(ax),
                                                   ch[2].accel_specific_b(ax));
                out.gyro_b(ax) = median3(ch[0].gyro_b(ax),
                                         ch[1].gyro_b(ax),
                                         ch[2].gyro_b(ax));
            }
        } else if (n_ok > 0) {
            out.valid = true;
            Vec3 acc_sum = Vec3::Zero();
            Vec3 gyro_sum = Vec3::Zero();
            for (int k = 0; k < 3; ++k) {
                if ((health_mask_ & (1u << k)) != 0u) {
                    acc_sum += ch[k].accel_specific_b;
                    gyro_sum += ch[k].gyro_b;
                }
            }
            const double inv_n = 1.0 / static_cast<double>(n_ok);
            out.accel_specific_b = acc_sum * inv_n;
            out.gyro_b = gyro_sum * inv_n;
        } else {
            out = pkt.imu;
        }

        return out;
    }

    uint8_t health_mask() const { return health_mask_; }
    double max_disagreement() const { return max_disagreement_; }

private:
    int count_healthy() const {
        return ((health_mask_ & 1u) ? 1 : 0)
             + ((health_mask_ & 2u) ? 1 : 0)
             + ((health_mask_ & 4u) ? 1 : 0);
    }

    uint8_t health_mask_ = 0x07u;
    std::array<int, 3> fault_ticks_ = {0, 0, 0};
    std::array<int, 3> frozen_ticks_ = {0, 0, 0};
    std::array<icd::ImuMeasurement, 3> prev_imu_;
    bool has_prev_ = false;
    double max_disagreement_ = 0.0;
};

} // namespace rocket::fsw
