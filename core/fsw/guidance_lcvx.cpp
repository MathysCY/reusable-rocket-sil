#include "guidance_lcvx.hpp"
#include <ecos.h>
#include <Eigen/Sparse>
#include <chrono>
#include <cmath>
#include <limits>
#include <vector>

namespace rocket::fsw {

namespace {
constexpr int kNodes = 20; // N intervals, N+1 state nodes

struct CscMatrix {
    std::vector<idxint> jc;
    std::vector<idxint> ir;
    std::vector<pfloat> pr;
};

CscMatrix to_csc(const Eigen::SparseMatrix<double, Eigen::ColMajor>& sp) {
    CscMatrix out;
    out.jc.resize(sp.cols() + 1);
    out.ir.resize(sp.nonZeros());
    out.pr.resize(sp.nonZeros());
    for (int j = 0; j <= sp.cols(); ++j) {
        out.jc[j] = static_cast<idxint>(sp.outerIndexPtr()[j]);
    }
    for (int k = 0; k < sp.nonZeros(); ++k) {
        out.ir[k] = static_cast<idxint>(sp.innerIndexPtr()[k]);
        out.pr[k] = static_cast<pfloat>(sp.valuePtr()[k]);
    }
    return out;
}
} // namespace

GuidanceLCvx::GuidanceLCvx(const icd::VehicleParams& vp) : vp_(vp) {}

void GuidanceLCvx::reset() {
    active_plan_ = PlanSolution{};
    last_replan_time_s_ = -100.0;
}

GuidanceLCvx::PlanSolution GuidanceLCvx::solve_fixed_tf(const Vec3& r0,
                                                        const Vec3& v0,
                                                        double m0,
                                                        const Vec3& rf,
                                                        const Vec3& vf,
                                                        double tf,
                                                        double max_tilt_rad,
                                                        double glideslope_deg) const {
    PlanSolution sol;
    sol.tf_s = tf;
    if (tf < 1.2) return sol;

    const auto t_start = std::chrono::steady_clock::now();

    const int N = kNodes;
    const double dt = tf / static_cast<double>(N);
    const double alpha = 1.0 / (vp_.isp_sl_s * kGravity0);
    // Reserve 16% upper & 6% lower throttle margin for closed-loop engine lag, tilt & gusts!
    const double t_max = 0.84 * (vp_.max_thrust_vac_n - 101325.0 * vp_.nozzle_exit_area_m2);
    const double t_min = 1.06 * (vp_.min_throttle * vp_.max_thrust_vac_n - 101325.0 * vp_.nozzle_exit_area_m2);
    const double z_dry = std::log(vp_.dry_mass_kg);
    const double z0 = std::log(std::max(m0, vp_.dry_mass_kg + 10.0));
    const double cot_gs = 1.0 / std::tan(glideslope_deg * kDeg2Rad);

    // Decision vector layout:
    //   For k = 0..N:   r_k (3), v_k (3), z_k (1)  -> offset 7*k
    //   For k = 0..N-1: u_k (3), sigma_k (1)       -> offset 7*(N+1) + 4*k
    const int n_state = 7 * (N + 1);
    const int n_ctrl = 4 * N;
    const int n_vars = n_state + n_ctrl;

    auto idx_r = [](int k) { return 7 * k; };
    auto idx_v = [](int k) { return 7 * k + 3; };
    auto idx_z = [](int k) { return 7 * k + 6; };
    auto idx_u = [n_state](int k) { return n_state + 4 * k; };
    auto idx_s = [n_state](int k) { return n_state + 4 * k + 3; };

    // Objective: minimize -z_N (fuel optimal = maximize final log-mass)
    std::vector<pfloat> c(n_vars, 0.0);
    c[idx_z(N)] = -1.0;

    // =========================================================================
    // Equality constraints A*x = b:
    //   1. Initial state r_0 = r0, v_0 = v0, z_0 = z0         (7 rows)
    //   2. Final state   r_N = rf, v_N = vf                   (6 rows)
    //   3. Dynamics k = 0..N-1 (ZOH on u_k, sigma_k)          (7*N rows)
    // =========================================================================
    const int p_eq = 7 + 6 + 7 * N;
    std::vector<Eigen::Triplet<double>> A_trips;
    A_trips.reserve(p_eq * 5);
    std::vector<pfloat> b(p_eq, 0.0);
    int row = 0;

    // Initial conditions
    for (int i = 0; i < 3; ++i) { A_trips.emplace_back(row, idx_r(0) + i, 1.0); b[row++] = r0(i); }
    for (int i = 0; i < 3; ++i) { A_trips.emplace_back(row, idx_v(0) + i, 1.0); b[row++] = v0(i); }
    A_trips.emplace_back(row, idx_z(0), 1.0); b[row++] = z0;

    // Final conditions
    for (int i = 0; i < 3; ++i) { A_trips.emplace_back(row, idx_r(N) + i, 1.0); b[row++] = rf(i); }
    for (int i = 0; i < 3; ++i) { A_trips.emplace_back(row, idx_v(N) + i, 1.0); b[row++] = vf(i); }

    // Dynamics:
    //   r_{k+1} - r_k - dt*v_k - 0.5*dt^2*u_k = 0.5*dt^2*g
    //   v_{k+1} - v_k - dt*u_k                = dt*g
    //   z_{k+1} - z_k + alpha*dt*sigma_k      = 0
    const Vec3 g(0.0, 0.0, -kGravity0);
    for (int k = 0; k < N; ++k) {
        for (int i = 0; i < 3; ++i) {
            A_trips.emplace_back(row, idx_r(k + 1) + i, 1.0);
            A_trips.emplace_back(row, idx_r(k) + i, -1.0);
            A_trips.emplace_back(row, idx_v(k) + i, -dt);
            A_trips.emplace_back(row, idx_u(k) + i, -0.5 * dt * dt);
            b[row++] = 0.5 * dt * dt * g(i);
        }
        for (int i = 0; i < 3; ++i) {
            A_trips.emplace_back(row, idx_v(k + 1) + i, 1.0);
            A_trips.emplace_back(row, idx_v(k) + i, -1.0);
            A_trips.emplace_back(row, idx_u(k) + i, -dt);
            b[row++] = dt * g(i);
        }
        A_trips.emplace_back(row, idx_z(k + 1), 1.0);
        A_trips.emplace_back(row, idx_z(k), -1.0);
        A_trips.emplace_back(row, idx_s(k), alpha * dt);
        b[row++] = 0.0;
    }

    Eigen::SparseMatrix<double, Eigen::ColMajor> A_sp(p_eq, n_vars);
    A_sp.setFromTriplets(A_trips.begin(), A_trips.end());
    A_sp.makeCompressed();
    CscMatrix A_csc = to_csc(A_sp);

    // =========================================================================
    // Conic inequalities G*x + s = h, s in K (linear orthant + SOCs)
    //   Linear inequalities (l rows):
    //     For k = 0..N-1:
    //       1. Lower thrust bound: mu1*(1 - (z_k - z0_k)) - sigma_k <= 0
    //          => -mu1*z_k - sigma_k <= -mu1*(1 + z0_k)
    //       2. Upper thrust bound: sigma_k - mu2*(1 - (z_k - z0_k)) <= 0
    //          =>  mu2*z_k + sigma_k <=  mu2*(1 + z0_k)
    //       3. Pointing cone:      cos(theta_max)*sigma_k - u_{z,k} <= 0
    //     For k = 1..N:
    //       4. Dry mass bound:     -z_k <= -z_dry
    //       5. Ground clearance:   -r_{z,k} <= -rf.z()
    //   Second-Order Cones (ncones = N + (N-1)):
    //     1. Thrust norm cones (N cones of dim 4):
    //        (sigma_k, u_{x,k}, u_{y,k}, u_{z,k}) in Q_4
    //        In ECOS format G*x + s = h => h - G*x in Q => G = -diag(1,1,1,1), h = 0
    //     2. Glideslope cones (N-1 cones of dim 3 for k = 1..N-1):
    //        (cot_gs*(r_{z,k} - rf_z), r_{x,k} - rf_x, r_{y,k} - rf_y) in Q_3
    // =========================================================================
    const int n_lin = 3 * N + 2 * N;
    const int n_soc_thrust = N;
    const int n_soc_gs = N - 1;
    const int m_ineq = n_lin + 4 * n_soc_thrust + 3 * n_soc_gs;

    std::vector<Eigen::Triplet<double>> G_trips;
    G_trips.reserve(m_ineq * 3);
    std::vector<pfloat> h(m_ineq, 0.0);
    int grow = 0;

    // Reference mass trajectory z0_k for lossless linearization
    for (int k = 0; k < N; ++k) {
        const double tk = k * dt;
        const double m_ref = std::max(vp_.dry_mass_kg, m0 - alpha * 0.65 * t_max * tk);
        const double z0_k = std::log(m_ref);
        const double mu1 = t_min * std::exp(-z0_k);
        const double mu2 = t_max * std::exp(-z0_k);

        // 1. Lower thrust bound: -mu1*z_k - sigma_k <= -mu1*(1 + z0_k)
        G_trips.emplace_back(grow, idx_z(k), -mu1);
        G_trips.emplace_back(grow, idx_s(k), -1.0);
        h[grow++] = -mu1 * (1.0 + z0_k);

        // 2. Upper thrust bound: mu2*z_k + sigma_k <= mu2*(1 + z0_k)
        G_trips.emplace_back(grow, idx_z(k), mu2);
        G_trips.emplace_back(grow, idx_s(k), 1.0);
        h[grow++] = mu2 * (1.0 + z0_k);

        // 3. Tapered max tilt pointing cone: forces SOCP to finish divert early
        //    and straighten upright (< 1.5 deg) during the final 42% of descent!
        const double frac_k = static_cast<double>(k) / std::max(1, N - 1);
        const double theta_k = (frac_k < 0.56)
            ? max_tilt_rad
            : (max_tilt_rad * (1.0 - (frac_k - 0.56) / 0.44) + (1.5 * kDeg2Rad) * ((frac_k - 0.56) / 0.44));
        const double cos_tilt_k = std::cos(clamp(theta_k, 1.5 * kDeg2Rad, max_tilt_rad));
        G_trips.emplace_back(grow, idx_s(k), cos_tilt_k);
        G_trips.emplace_back(grow, idx_u(k) + 2, -1.0);
        h[grow++] = 0.0;
    }

    for (int k = 1; k <= N; ++k) {
        // 4. Dry mass bound: -z_k <= -z_dry
        G_trips.emplace_back(grow, idx_z(k), -1.0);
        h[grow++] = -z_dry;

        // 5. Stay above target altitude: -r_{z,k} <= -rf.z()
        G_trips.emplace_back(grow, idx_r(k) + 2, -1.0);
        h[grow++] = -rf.z();
    }

    std::vector<idxint> q_dims;
    q_dims.reserve(n_soc_thrust + n_soc_gs);

    // Thrust norm SOCs: h - G*x = [sigma_k, u_x, u_y, u_z] in Q_4
    for (int k = 0; k < N; ++k) {
        G_trips.emplace_back(grow++, idx_s(k), -1.0);
        G_trips.emplace_back(grow++, idx_u(k) + 0, -1.0);
        G_trips.emplace_back(grow++, idx_u(k) + 1, -1.0);
        G_trips.emplace_back(grow++, idx_u(k) + 2, -1.0);
        q_dims.push_back(4);
    }

    // Glideslope SOCs: [cot_gs*(r_z - rf_z) + 1.5, r_x - rf_x, r_y - rf_y] in Q_3
    // (+1.5 m buffer prevents infeasibility if initial state is slightly outside cone)
    for (int k = 1; k < N; ++k) {
        G_trips.emplace_back(grow, idx_r(k) + 2, -cot_gs);
        h[grow++] = -cot_gs * rf.z() + 2.0;

        G_trips.emplace_back(grow, idx_r(k) + 0, -1.0);
        h[grow++] = -rf.x();

        G_trips.emplace_back(grow, idx_r(k) + 1, -1.0);
        h[grow++] = -rf.y();
        q_dims.push_back(3);
    }

    Eigen::SparseMatrix<double, Eigen::ColMajor> G_sp(m_ineq, n_vars);
    G_sp.setFromTriplets(G_trips.begin(), G_trips.end());
    G_sp.makeCompressed();
    CscMatrix G_csc = to_csc(G_sp);

    pwork* work = ECOS_setup(
        n_vars,
        m_ineq,
        p_eq,
        n_lin,
        static_cast<idxint>(q_dims.size()),
        q_dims.data(),
        0, // no exponential cones
        G_csc.pr.data(), G_csc.jc.data(), G_csc.ir.data(),
        A_csc.pr.data(), A_csc.jc.data(), A_csc.ir.data(),
        c.data(), h.data(), b.data()
    );

    if (!work) return sol;

    work->stgs->verbose = 0;
    work->stgs->maxit = 60;
    work->stgs->feastol = 1e-5;
    work->stgs->abstol = 1e-5;
    work->stgs->reltol = 1e-5;

    const idxint exitflag = ECOS_solve(work);
    const auto t_end = std::chrono::steady_clock::now();
    sol.solve_ms = std::chrono::duration<double, std::milli>(t_end - t_start).count();

    if (exitflag == ECOS_OPTIMAL || exitflag == ECOS_OPTIMAL + ECOS_INACC_OFFSET) {
        sol.feasible = true;
        sol.final_log_mass = work->x[idx_z(N)];
        sol.r_nodes.resize(N + 1);
        sol.v_nodes.resize(N + 1);
        sol.u_nodes.resize(N);
        sol.sigma_nodes.resize(N);

        for (int k = 0; k <= N; ++k) {
            sol.r_nodes[k] = Vec3(work->x[idx_r(k)], work->x[idx_r(k) + 1], work->x[idx_r(k) + 2]);
            sol.v_nodes[k] = Vec3(work->x[idx_v(k)], work->x[idx_v(k) + 1], work->x[idx_v(k) + 2]);
        }
        for (int k = 0; k < N; ++k) {
            sol.u_nodes[k] = Vec3(work->x[idx_u(k)], work->x[idx_u(k) + 1], work->x[idx_u(k) + 2]);
            sol.sigma_nodes[k] = work->x[idx_s(k)];
        }
    }

    ECOS_cleanup(work, 0);
    return sol;
}

GuidanceLCvx::PlanSolution GuidanceLCvx::solve_optimal_tf(const Vec3& r0,
                                                          const Vec3& v0,
                                                          double m0,
                                                          const Vec3& rf,
                                                          const Vec3& vf,
                                                          double t_guess,
                                                          double max_tilt_rad,
                                                          double glideslope_deg) const {
    const double dz = std::max(1.0, r0.z() - rf.z());
    const double vz_down = std::max(1.0, -v0.z());
    const bool warm = active_plan_.feasible;
    const double t_min = warm
        ? std::max(1.8, t_guess - 2.5)
        : std::max(2.0, std::min(t_guess * 0.65, dz / (vz_down + 25.0) + 1.5));
    const double t_max = warm
        ? std::min(55.0, t_guess + 2.5)
        : clamp(std::max(t_guess * 1.45, 2.5 * dz / std::max(vz_down, 10.0) + 12.0), t_min + 3.0, 55.0);

    // Coarse bracket + local refinement maximizing final_log_mass (minimizing propellant)
    PlanSolution best;
    double total_ms = 0.0;
    double best_t = t_guess;

    const int kCoarse = warm ? 3 : 5;
    for (int i = 0; i <= kCoarse; ++i) {
        const double tf = t_min + (t_max - t_min) * (static_cast<double>(i) / kCoarse);
        auto cand = solve_fixed_tf(r0, v0, m0, rf, vf, tf, max_tilt_rad, glideslope_deg);
        total_ms += cand.solve_ms;
        if (cand.feasible && (!best.feasible || cand.final_log_mass > best.final_log_mass)) {
            best = std::move(cand);
            best_t = tf;
        }
    }

    if (best.feasible && !warm) {
        // Local refinement around best_t on cold start
        const double step = (t_max - t_min) / (2.0 * kCoarse);
        for (double delta : {-0.5 * step, 0.5 * step}) {
            const double tf = clamp(best_t + delta, t_min, t_max);
            auto cand = solve_fixed_tf(r0, v0, m0, rf, vf, tf, max_tilt_rad, glideslope_deg);
            total_ms += cand.solve_ms;
            if (cand.feasible && cand.final_log_mass > best.final_log_mass) {
                best = std::move(cand);
            }
        }
    }

    best.solve_ms = total_ms;
    return best;
}

GuidanceOutput GuidanceLCvx::compute(const NavState& nav,
                                     const Vec3& target_pad_l,
                                     icd::FlightMode mode,
                                     GuidanceZemZev& fallback_zemzev) {
    const double z_cg = vp_.cg_z_from_nozzle(nav.mass_kg);
    const double z_target_cg = target_pad_l.z() + z_cg - vp_.leg_touchdown_z_m;
    const Vec3 rf_pad(target_pad_l.x(), target_pad_l.y(), z_target_cg);
    const double z_agl = std::max(0.0, nav.pos_l.z() - z_target_cg);

    // Hand off cleanly to terminal vertical touchdown controller in final 38 m AGL
    if (mode == icd::FlightMode::TERMINAL_GUIDANCE && z_agl < 42.0) {
        return fallback_zemzev.compute(nav, target_pad_l, mode);
    }

    const double t_max_sl = vp_.max_thrust_vac_n - 101325.0 * vp_.nozzle_exit_area_m2;
    const double t_min_sl = vp_.min_throttle * vp_.max_thrust_vac_n - 101325.0 * vp_.nozzle_exit_area_m2;
    const double a_max = t_max_sl / std::max(nav.mass_kg, vp_.dry_mass_kg);
    const double a_min = std::max(0.5, t_min_sl / std::max(nav.mass_kg, vp_.dry_mass_kg));
    const bool is_hoverslam = (a_min > kGravity0 * 0.98);
    const double v_td = is_hoverslam ? -1.45 : -0.75;

    // Plan directly to the landing pad with fuel-optimal convex SOCP!
    const Vec3 rf_goal = rf_pad;
    const Vec3 vf_goal(0.0, 0.0, v_td);

    const double max_tilt = clamp((6.0 + 0.10 * z_agl) * kDeg2Rad, 6.0 * kDeg2Rad, 22.0 * kDeg2Rad);
    const double glideslope_deg = 12.0;

    // Receding-horizon MPC replan at 2 Hz (every 0.5 s) or if no valid plan yet
    const double elapsed_since_plan = nav.time_s - last_replan_time_s_;
    if (!active_plan_.feasible || elapsed_since_plan >= 0.50) {
        double t_guess = active_plan_.feasible
            ? std::max(2.0, active_plan_.tf_s - (nav.time_s - active_plan_.start_time_s))
            : std::max(6.0, 1.5 * std::max(15.0, z_agl) / std::max(15.0, -nav.vel_l.z()));

        auto new_plan = solve_optimal_tf(nav.pos_l, nav.vel_l, nav.mass_kg,
                                         rf_goal, vf_goal, t_guess, max_tilt, glideslope_deg);
        if (new_plan.feasible) {
            new_plan.start_time_s = nav.time_s;
            active_plan_ = std::move(new_plan);
            last_replan_time_s_ = nav.time_s;
        } else if (!active_plan_.feasible || (nav.time_s - active_plan_.start_time_s) > active_plan_.tf_s - 0.5) {
            auto fb = fallback_zemzev.compute(nav, target_pad_l, mode);
            fb.feasible = false;
            return fb;
        }
    }

    // Interpolate active optimal SOCP plan + disturbance-compensated trajectory tracking!
    const double tau = clamp(nav.time_s - active_plan_.start_time_s, 0.0, active_plan_.tf_s);
    const double dt_node = active_plan_.tf_s / static_cast<double>(kNodes);
    const int k = std::min(kNodes - 1, static_cast<int>(tau / dt_node));
    const double frac = clamp((tau - k * dt_node) / dt_node, 0.0, 1.0);

    const Vec3 r_ref = active_plan_.r_nodes[k] * (1.0 - frac) + active_plan_.r_nodes[k + 1] * frac;
    const Vec3 v_ref = active_plan_.v_nodes[k] * (1.0 - frac) + active_plan_.v_nodes[k + 1] * frac;
    const Vec3 u_ff = active_plan_.u_nodes[k];

    // 3rd-Order Butterworth tracking gains matched to inner attitude lag tau_att
    const double J_perp = vp_.inertia_body(nav.mass_kg)(0, 0);
    const double l_tvc = std::max(0.5, vp_.tvc_lever_arm_m(nav.mass_kg));
    const double alpha_nom = std::max(0.12, (l_tvc * 0.65 * t_max_sl * std::sin(vp_.tvc_max_angle_rad)) / std::max(J_perp, 100.0));
    const double rate_bw_cap = 0.40 * (vp_.tvc_max_rate_rad_s / std::max(vp_.tvc_max_angle_rad, 0.05));
    const double wc_att = clamp(std::min(std::sqrt(alpha_nom / 0.035), rate_bw_cap), 1.4, 3.6);
    const double tau_att = (2.0 * 0.90) / wc_att;
    const double tau_eff = std::max(tau_att, 0.23 / alpha_nom);
    const double kv_tr = 0.52 / tau_eff;
    const double kp_tr = kv_tr * (0.24 / tau_eff);

    const double low_speed_wind_gain = clamp(1.0 - std::abs(nav.vel_l.z()) / 30.0, 0.0, 1.0) * 0.35;
    const Vec3 a_dist_comp(low_speed_wind_gain * nav.a_dist_est_l.x(),
                           low_speed_wind_gain * nav.a_dist_est_l.y(),
                           0.40 * clamp(nav.a_dist_est_l.z(), -1.5, 3.0));
    Vec3 a_cmd = u_ff;
    a_cmd.x() += kp_tr * (r_ref.x() - nav.pos_l.x()) + kv_tr * (v_ref.x() - nav.vel_l.x()) - a_dist_comp.x();
    a_cmd.y() += kp_tr * (r_ref.y() - nav.pos_l.y()) + kv_tr * (v_ref.y() - nav.vel_l.y()) - a_dist_comp.y();
    a_cmd.z() += 0.35 * (r_ref.z() - nav.pos_l.z()) + 1.10 * (v_ref.z() - nav.vel_l.z()) - a_dist_comp.z();

    // Enforce smooth thrust & tilt cone envelope
    if (a_cmd.z() < a_min * 0.88) a_cmd.z() = a_min * 0.88;
    const double xy_mag = std::hypot(a_cmd.x(), a_cmd.y());
    const double max_xy = a_cmd.z() * std::tan(max_tilt);
    if (xy_mag > max_xy && xy_mag > 1e-6) {
        a_cmd.x() *= (max_xy / xy_mag);
        a_cmd.y() *= (max_xy / xy_mag);
    }
    const double mag = a_cmd.norm();
    if (mag > a_max) a_cmd *= (a_max / mag);
    else if (mag < a_min) a_cmd *= (a_min / std::max(mag, 1e-3));

    GuidanceOutput out;
    out.accel_cmd_l = a_cmd;
    out.t_go_s = std::max(0.2, active_plan_.tf_s - tau);
    out.max_tilt_rad = max_tilt;
    out.request_ignition = true;
    out.feasible = true;
    out.solver_time_ms = active_plan_.solve_ms;
    out.planned_path_l = active_plan_.r_nodes;
    return out;
}

} // namespace rocket::fsw
