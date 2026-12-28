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
    last_num_engines_ = 1;
    last_thrust_eff_ = 1.0;
}

GuidanceLCvx::PlanSolution GuidanceLCvx::solve_fixed_tf(const Vec3& r0,
                                                        const Vec3& v0,
                                                        double m0,
                                                        const Vec3& rf,
                                                        const Vec3& vf,
                                                        double tf,
                                                        double max_tilt_rad,
                                                        double glideslope_deg,
                                                        int num_engines_active,
                                                        double thrust_eff_est,
                                                        const Vec3& wind_est_l,
                                                        const PlanSolution* scp_ref) const {
    PlanSolution sol;
    sol.tf_s = tf;
    if (tf < 1.2) return sol;

    const auto t_start = std::chrono::steady_clock::now();

    const int N = kNodes;
    const double dt = tf / static_cast<double>(N);
    const double alpha = 1.0 / (vp_.isp_sl_s * kGravity0);
    const int n_eng = std::max(1, num_engines_active);
    const double eta_t = clamp(thrust_eff_est, 0.65, 1.10);

    // Reserve 16% upper & 6% lower throttle margin for closed-loop engine lag, tilt & gusts.
    // Scaled online by adaptive ESKF thrust efficiency eta_t!
    const double t_max_1 = 0.84 * std::max(10000.0, eta_t * vp_.max_thrust_vac_n - 101325.0 * vp_.nozzle_exit_area_m2);
    const double t_min_1 = 1.06 * std::max(5000.0, eta_t * vp_.min_throttle * vp_.max_thrust_vac_n - 101325.0 * vp_.nozzle_exit_area_m2);
    const double t_max_3 = std::min(3.0 * t_max_1, 4.6 * m0 * kGravity0);
    const double t_min_3 = std::min(0.92 * t_max_3, 3.0 * t_min_1);
    const double frac_3eng = clamp((std::max(0.0, -v0.z()) - 85.0) / 260.0, 0.16, 0.36);
    const int k_3eng_end = (n_eng >= 3) ? std::max(1, static_cast<int>(frac_3eng * N)) : 0;

    const double z_dry = std::log(vp_.dry_mass_kg);
    const double z0 = std::log(std::max(m0, vp_.dry_mass_kg + 10.0));
    const double cot_gs = 1.0 / std::tan(glideslope_deg * kDeg2Rad);

    const bool use_scp = (scp_ref != nullptr && scp_ref->feasible &&
                          static_cast<int>(scp_ref->r_nodes.size()) == N + 1 &&
                          static_cast<int>(scp_ref->v_nodes.size()) == N + 1 &&
                          static_cast<int>(scp_ref->z_nodes.size()) == N + 1);

    const int n_state = 7 * (N + 1);
    const int n_ctrl = 4 * N;
    const int n_vars = n_state + n_ctrl;

    auto idx_r = [](int k) { return 7 * k; };
    auto idx_v = [](int k) { return 7 * k + 3; };
    auto idx_z = [](int k) { return 7 * k + 6; };
    auto idx_u = [n_state](int k) { return n_state + 4 * k; };
    auto idx_s = [n_state](int k) { return n_state + 4 * k + 3; };

    std::vector<pfloat> c(n_vars, 0.0);
    c[idx_z(N)] = -1.0;

    const int p_eq = 7 + 6 + 7 * N;
    std::vector<Eigen::Triplet<double>> A_trips;
    A_trips.reserve(p_eq * 6);
    std::vector<pfloat> b(p_eq, 0.0);
    int row = 0;

    for (int i = 0; i < 3; ++i) { A_trips.emplace_back(row, idx_r(0) + i, 1.0); b[row++] = r0(i); }
    for (int i = 0; i < 3; ++i) { A_trips.emplace_back(row, idx_v(0) + i, 1.0); b[row++] = v0(i); }
    A_trips.emplace_back(row, idx_z(0), 1.0); b[row++] = z0;

    for (int i = 0; i < 3; ++i) { A_trips.emplace_back(row, idx_r(N) + i, 1.0); b[row++] = rf(i); }
    for (int i = 0; i < 3; ++i) { A_trips.emplace_back(row, idx_v(N) + i, 1.0); b[row++] = vf(i); }

    // Precompute SCP linearized aerodynamic drag + wind + q*alpha envelope per node
    std::vector<double> q_node_pa(N, 0.0);
    double drag_dv_credit = 0.0;
    const double alt0_ref = std::max(100.0, r0.z());
    const double fin_area_eq = vp_.has_grid_fins ? (4.0 * 0.22 * vp_.grid_fin_area_m2) : 0.0;

    for (int k = 0; k < N; ++k) {
        Vec3 g_eff(0.0, 0.0, -kGravity0);
        double d_lin = 0.0;

        if (use_scp) {
            const Vec3 r_bar = 0.5 * (scp_ref->r_nodes[k] + scp_ref->r_nodes[k + 1]);
            const Vec3 v_bar = scp_ref->v_nodes[k];
            const double m_bar = std::max(vp_.dry_mass_kg, std::exp(scp_ref->z_nodes[k]));
            const double alt_k = std::max(0.0, r_bar.z() - rf.z());

            double rho_k = 1.225, p_k = 101325.0, a_snd_k = 340.3;
            icd::isa_atmosphere_simple(alt_k, rho_k, p_k, a_snd_k);
            const double w_scale = clamp((alt_k + 1500.0) / (alt0_ref + 1500.0), 0.35, 1.0);
            const Vec3 v_rel = v_bar - wind_est_l * w_scale;
            const double spd = v_rel.norm();
            q_node_pa[k] = 0.5 * rho_k * spd * spd;

            if (spd > 2.0 && rho_k > 1e-4) {
                const double mach_k = spd / std::max(a_snd_k, 1.0);
                const double trans = 0.55 * std::exp(-std::pow((mach_k - 1.05) / 0.25, 2));
                const double cd_k = vp_.cd_axial_base * (1.0 + trans);
                // Conservative SRP-attenuated axial/vertical drag credit (~0.38x accounts for exhaust plume shielding!)
                const double c_drag = 0.38 * 0.5 * rho_k * (vp_.ref_area_m2 * cd_k + fin_area_eq) / m_bar;
                Vec3 a_drag_bar = -(c_drag * spd) * v_rel;
                // Keep horizontal drag gentle so ECOS never over-relies on lateral drag to brake sideways speed!
                a_drag_bar.x() *= 0.25;
                a_drag_bar.y() *= 0.25;
                const double ad_n = a_drag_bar.norm();
                if (ad_n > 5.0) a_drag_bar *= (5.0 / ad_n);
                // Linearized vertical velocity Jacobian: a_drag_z(vz) ~ a_drag_bar.z - d_lin * (vz - vz_bar)
                d_lin = clamp(c_drag * std::abs(v_rel.z()), 0.0, 0.065);
                g_eff += a_drag_bar;
                g_eff.z() += d_lin * v_bar.z();
                drag_dv_credit += a_drag_bar.norm() * dt;
            }
        }

        for (int i = 0; i < 3; ++i) {
            const double d_i = (i == 2) ? d_lin : 0.0;
            const double v_r_coeff = -dt * (1.0 - 0.5 * dt * d_i);
            A_trips.emplace_back(row, idx_r(k + 1) + i, 1.0);
            A_trips.emplace_back(row, idx_r(k) + i, -1.0);
            A_trips.emplace_back(row, idx_v(k) + i, v_r_coeff);
            A_trips.emplace_back(row, idx_u(k) + i, -0.5 * dt * dt);
            b[row++] = 0.5 * dt * dt * g_eff(i);
        }
        for (int i = 0; i < 3; ++i) {
            const double d_i = (i == 2) ? d_lin : 0.0;
            const double v_v_coeff = -(1.0 - dt * d_i);
            A_trips.emplace_back(row, idx_v(k + 1) + i, 1.0);
            A_trips.emplace_back(row, idx_v(k) + i, v_v_coeff);
            A_trips.emplace_back(row, idx_u(k) + i, -dt);
            b[row++] = dt * g_eff(i);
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

    const int n_tr_lin = use_scp ? (6 * (N - 1)) : 0;
    const int n_lin = 3 * N + 2 * N + n_tr_lin;
    const int n_soc_thrust = N;
    const int n_soc_gs = N - 1;
    const int m_ineq = n_lin + 4 * n_soc_thrust + 3 * n_soc_gs;

    std::vector<Eigen::Triplet<double>> G_trips;
    G_trips.reserve(m_ineq * 3);
    std::vector<pfloat> h(m_ineq, 0.0);
    int grow = 0;

    double m_ref_run = m0;
    for (int k = 0; k < N; ++k) {
        const double t_min_k = (k < k_3eng_end) ? t_min_3 : t_min_1;
        const double t_max_k = (k < k_3eng_end) ? t_max_3 : t_max_1;
        const double z0_k = use_scp
            ? clamp(scp_ref->z_nodes[k], z_dry, z0)
            : std::log(std::max(vp_.dry_mass_kg, m_ref_run));
        m_ref_run = std::max(vp_.dry_mass_kg, m_ref_run - alpha * 0.65 * t_max_k * dt);
        const double mu1 = t_min_k * std::exp(-z0_k);
        const double mu2 = t_max_k * std::exp(-z0_k);

        G_trips.emplace_back(grow, idx_z(k), -mu1);
        G_trips.emplace_back(grow, idx_s(k), -1.0);
        h[grow++] = -mu1 * (1.0 + z0_k);

        G_trips.emplace_back(grow, idx_z(k), mu2);
        G_trips.emplace_back(grow, idx_s(k), 1.0);
        h[grow++] = mu2 * (1.0 + z0_k);

        const double frac_k = static_cast<double>(k) / std::max(1, N - 1);
        double theta_k = (frac_k < 0.56)
            ? max_tilt_rad
            : (max_tilt_rad * (1.0 - (frac_k - 0.56) / 0.44) + (1.5 * kDeg2Rad) * ((frac_k - 0.56) / 0.44));
        // SCP structural q*alpha tilt envelope constraint at high dynamic pressure
        if (use_scp && q_node_pa[k] > 18000.0) {
            const double qa_lim_rad = clamp(920000.0 / q_node_pa[k], 12.0, 26.0) * kDeg2Rad;
            theta_k = std::min(theta_k, qa_lim_rad);
        }
        const double cos_tilt_k = std::cos(clamp(theta_k, 1.5 * kDeg2Rad, max_tilt_rad));
        G_trips.emplace_back(grow, idx_s(k), cos_tilt_k);
        G_trips.emplace_back(grow, idx_u(k) + 2, -1.0);
        h[grow++] = 0.0;
    }

    for (int k = 1; k <= N; ++k) {
        G_trips.emplace_back(grow, idx_z(k), -1.0);
        h[grow++] = -z_dry;

        G_trips.emplace_back(grow, idx_r(k) + 2, -1.0);
        h[grow++] = -rf.z();
    }

    // SCP Velocity Trust-Region Box Constraints (|v_k - v_bar_k|_inf <= 28 m/s)
    if (use_scp) {
        constexpr double kDeltaVTr = 28.0;
        for (int k = 1; k < N; ++k) {
            const Vec3& vb = scp_ref->v_nodes[k];
            for (int i = 0; i < 3; ++i) {
                G_trips.emplace_back(grow, idx_v(k) + i, 1.0);
                h[grow++] = vb(i) + kDeltaVTr;
                G_trips.emplace_back(grow, idx_v(k) + i, -1.0);
                h[grow++] = -vb(i) + kDeltaVTr;
            }
        }
    }

    std::vector<idxint> q_dims;
    q_dims.reserve(n_soc_thrust + n_soc_gs);

    for (int k = 0; k < N; ++k) {
        G_trips.emplace_back(grow++, idx_s(k), -1.0);
        G_trips.emplace_back(grow++, idx_u(k) + 0, -1.0);
        G_trips.emplace_back(grow++, idx_u(k) + 1, -1.0);
        G_trips.emplace_back(grow++, idx_u(k) + 2, -1.0);
        q_dims.push_back(4);
    }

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
        0,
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
    sol.ecos_exitflag = static_cast<int>(exitflag);
    if (work->info) {
        sol.ecos_iter = static_cast<int>(work->info->iter);
        sol.ecos_pres = static_cast<double>(work->info->pres);
        sol.ecos_dres = static_cast<double>(work->info->dres);
    }

    if (exitflag == ECOS_OPTIMAL || exitflag == ECOS_OPTIMAL + ECOS_INACC_OFFSET) {
        sol.feasible = true;
        sol.final_log_mass = work->x[idx_z(N)];
        sol.scp_drag_credit_m_s = drag_dv_credit;
        sol.r_nodes.resize(N + 1);
        sol.v_nodes.resize(N + 1);
        sol.z_nodes.resize(N + 1);
        sol.u_nodes.resize(N);
        sol.sigma_nodes.resize(N);

        for (int k = 0; k <= N; ++k) {
            sol.r_nodes[k] = Vec3(work->x[idx_r(k)], work->x[idx_r(k) + 1], work->x[idx_r(k) + 2]);
            sol.v_nodes[k] = Vec3(work->x[idx_v(k)], work->x[idx_v(k) + 1], work->x[idx_v(k) + 2]);
            sol.z_nodes[k] = work->x[idx_z(k)];
        }
        double max_gap = 0.0;
        for (int k = 0; k < N; ++k) {
            sol.u_nodes[k] = Vec3(work->x[idx_u(k)], work->x[idx_u(k) + 1], work->x[idx_u(k) + 2]);
            sol.sigma_nodes[k] = work->x[idx_s(k)];
            max_gap = std::max(max_gap, std::abs(sol.sigma_nodes[k] - sol.u_nodes[k].norm()));
        }
        sol.relax_gap = max_gap;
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
                                                          double glideslope_deg,
                                                          int num_engines_active,
                                                          double thrust_eff_est,
                                                          const Vec3& wind_est_l) const {
    const double dz = std::max(1.0, r0.z() - rf.z());
    const double vz_down = std::max(1.0, -v0.z());
    const bool warm = active_plan_.feasible;
    const double t_min = warm
        ? std::max(1.8, t_guess - 2.2)
        : std::max(2.0, std::min(t_guess * 0.65, dz / (vz_down + 25.0) + 1.5));
    const double t_max = warm
        ? std::min(55.0, t_guess + 2.2)
        : clamp(std::max(t_guess * 1.45, 2.5 * dz / std::max(vz_down, 10.0) + 12.0), t_min + 3.0, 55.0);

    // Stage 1: Base LCvx Bracket + Golden-Section tf Search
    PlanSolution best;
    double total_ms = 0.0;
    double best_t = t_guess;

    const int kCoarse = warm ? 3 : 5;
    for (int i = 0; i <= kCoarse; ++i) {
        const double tf = t_min + (t_max - t_min) * (static_cast<double>(i) / kCoarse);
        auto cand = solve_fixed_tf(r0, v0, m0, rf, vf, tf, max_tilt_rad, glideslope_deg,
                                   num_engines_active, thrust_eff_est, wind_est_l, nullptr);
        total_ms += cand.solve_ms;
        if (cand.feasible && (!best.feasible || cand.final_log_mass > best.final_log_mass)) {
            best = std::move(cand);
            best_t = tf;
        }
    }

    if (best.feasible) {
        const double half_w = (t_max - t_min) / static_cast<double>(kCoarse);
        double lo = std::max(t_min, best_t - half_w);
        double hi = std::min(t_max, best_t + half_w);
        constexpr double kInvPhi = 0.6180339887498949;
        const int refine_iters = warm ? 2 : 3;
        for (int it = 0; it < refine_iters; ++it) {
            const double t1 = hi - kInvPhi * (hi - lo);
            const double t2 = lo + kInvPhi * (hi - lo);
            auto c1 = solve_fixed_tf(r0, v0, m0, rf, vf, t1, max_tilt_rad, glideslope_deg,
                                     num_engines_active, thrust_eff_est, wind_est_l, nullptr);
            auto c2 = solve_fixed_tf(r0, v0, m0, rf, vf, t2, max_tilt_rad, glideslope_deg,
                                     num_engines_active, thrust_eff_est, wind_est_l, nullptr);
            total_ms += c1.solve_ms + c2.solve_ms;

            if (c1.feasible && c1.final_log_mass > best.final_log_mass) best = c1;
            if (c2.feasible && c2.final_log_mass > best.final_log_mass) best = c2;

            if (c1.feasible && (!c2.feasible || c1.final_log_mass >= c2.final_log_mass)) {
                hi = t2;
            } else if (c2.feasible) {
                lo = t1;
            } else {
                break;
            }
        }

        // Stage 2 (Phase 3B): Sequential Convex Programming (SCP) Aero-Drag + Wind + q*alpha Refinement (2 passes)
        // With free-tf adaptation: if aero drag reduces required burn time below min-throttle at best.tf_s,
        // shorten tf slightly (0.94x) to stay strictly feasible on Hoverslam while banking the free drag Δv!
        int scp_done = 0;
        double last_step_norm = 0.0;
        for (int scp_it = 0; scp_it < 2; ++scp_it) {
            auto scp_cand = solve_fixed_tf(r0, v0, m0, rf, vf, best.tf_s, max_tilt_rad, glideslope_deg,
                                           num_engines_active, thrust_eff_est, wind_est_l, &best);
            total_ms += scp_cand.solve_ms;
            if (!scp_cand.feasible && best.tf_s > 2.4) {
                auto scp_short = solve_fixed_tf(r0, v0, m0, rf, vf, std::max(1.8, best.tf_s * 0.94), max_tilt_rad,
                                                glideslope_deg, num_engines_active, thrust_eff_est, wind_est_l, &best);
                total_ms += scp_short.solve_ms;
                if (scp_short.feasible) scp_cand = std::move(scp_short);
            }
            if (!scp_cand.feasible) break;

            double max_dr = 0.0;
            for (size_t k = 0; k < best.r_nodes.size() && k < scp_cand.r_nodes.size(); ++k) {
                max_dr = std::max(max_dr, (scp_cand.r_nodes[k] - best.r_nodes[k]).norm());
            }
            best = std::move(scp_cand);
            scp_done++;
            last_step_norm = max_dr;
            if (max_dr < 0.25) break; // Tightly converged!
        }
        best.scp_iters = scp_done;
        best.scp_step_norm = last_step_norm;
    }

    best.solve_ms = total_ms;
    return best;
}

GuidanceOutput GuidanceLCvx::compute(const NavState& nav,
                                     const Vec3& target_pad_l,
                                     icd::FlightMode mode,
                                     GuidanceZemZev& fallback_zemzev,
                                     double deck_heave_m,
                                     double deck_heave_vel_m_s,
                                     int num_engines_active) {
    const int n_eng = std::max(1, num_engines_active);
    const double z_cg = vp_.cg_z_from_nozzle(nav.mass_kg, nav.leg_deploy_progress);
    const double z_target_cg = target_pad_l.z() + deck_heave_m + z_cg - vp_.leg_touchdown_z_m;
    const Vec3 rf_pad(target_pad_l.x(), target_pad_l.y(), z_target_cg);
    const double z_agl = std::max(0.0, nav.pos_l.z() - z_target_cg);

    // Smoothly blend LCvx -> Terminal Horizontal Guidance over 95 m -> 82 m AGL while preserving
    // exact Terminal vertical braking (eliminates TVC tail-wag-dog AND preserves exact Vz touchdown!)
    if (mode == icd::FlightMode::TERMINAL_GUIDANCE && z_agl < 82.0) {
        return fallback_zemzev.compute(nav, target_pad_l, mode, deck_heave_m, deck_heave_vel_m_s, 1);
    }
    const bool in_terminal_blend = (mode == icd::FlightMode::TERMINAL_GUIDANCE && z_agl < 95.0 && active_plan_.feasible);
    const double w_term = in_terminal_blend ? clamp((95.0 - z_agl) / 13.0, 0.0, 1.0) : 0.0;

    const double eta_t = clamp(nav.thrust_eff_est, 0.65, 1.10);
    const double t_max_1 = std::max(10000.0, eta_t * vp_.max_thrust_vac_n - 101325.0 * vp_.nozzle_exit_area_m2);
    const double t_min_1 = std::max(5000.0, eta_t * vp_.min_throttle * vp_.max_thrust_vac_n - 101325.0 * vp_.nozzle_exit_area_m2);
    const double m_eff = std::max(nav.mass_kg, vp_.dry_mass_kg);
    const double a_max_raw = (static_cast<double>(n_eng) * t_max_1) / m_eff;
    const double a_max = (n_eng > 1) ? std::min(a_max_raw, 4.8 * kGravity0) : a_max_raw;
    const double a_min = std::max(0.5, (static_cast<double>(n_eng) * t_min_1) / m_eff);
    const double a_min_1 = std::max(0.5, t_min_1 / m_eff);
    const bool is_hoverslam = (a_min_1 > kGravity0 * 0.98);
    const double deck_v_ff = (z_agl < 65.0) ? clamp(deck_heave_vel_m_s, -1.1, 0.7) : 0.0;
    const double v_td = (is_hoverslam ? -1.45 : -0.75) + deck_v_ff;

    const Vec3 rf_goal = rf_pad;
    const Vec3 vf_goal(0.0, 0.0, v_td);

    const double max_tilt = clamp((6.0 + 0.10 * z_agl) * kDeg2Rad, 6.0 * kDeg2Rad, 22.0 * kDeg2Rad);
    const double glideslope_deg = 12.0;

    // Trigger immediate replan if engine count or estimated thrust efficiency shifted significantly!
    const bool engine_cfg_changed = (n_eng != last_num_engines_) || (std::abs(eta_t - last_thrust_eff_) > 0.07);
    last_num_engines_ = n_eng;

    // Receding-horizon MPC + SCP replan at 2 Hz (every 0.5 s)
    const double elapsed_since_plan = nav.time_s - last_replan_time_s_;
    if (!active_plan_.feasible || engine_cfg_changed || elapsed_since_plan >= 0.50) {
        // Always stamp last_replan_time_s_ so infeasible cases NEVER cause a 100 Hz ECOS storm!
        last_replan_time_s_ = nav.time_s;
        last_thrust_eff_ = eta_t;

        double t_guess = (active_plan_.feasible && !engine_cfg_changed)
            ? std::max(2.0, active_plan_.tf_s - (nav.time_s - active_plan_.start_time_s))
            : std::max(5.0, 1.45 * std::max(15.0, z_agl) / std::max(15.0, -nav.vel_l.z()));

        const Vec3 wind_for_scp = nav.air_data_valid ? nav.wind_est_l : Vec3::Zero();
        auto new_plan = solve_optimal_tf(nav.pos_l, nav.vel_l, nav.mass_kg,
                                         rf_goal, vf_goal, t_guess, max_tilt, glideslope_deg, n_eng,
                                         eta_t, wind_for_scp);
        if (new_plan.feasible) {
            new_plan.start_time_s = nav.time_s;
            active_plan_ = std::move(new_plan);
        } else if (!active_plan_.feasible || engine_cfg_changed || (nav.time_s - active_plan_.start_time_s) > active_plan_.tf_s - 0.5) {
            auto fb = fallback_zemzev.compute(nav, target_pad_l, mode, deck_heave_m, deck_heave_vel_m_s, n_eng);
            fb.feasible = false;
            fb.solver_time_ms = new_plan.solve_ms;
            fb.ecos_iter = new_plan.ecos_iter;
            fb.ecos_exitflag = new_plan.ecos_exitflag;
            fb.ecos_pres = new_plan.ecos_pres;
            fb.ecos_dres = new_plan.ecos_dres;
            return fb;
        }
    }

    const double tau = clamp(nav.time_s - active_plan_.start_time_s, 0.0, active_plan_.tf_s);
    const double dt_node = active_plan_.tf_s / static_cast<double>(kNodes);
    const int k = std::min(kNodes - 1, static_cast<int>(tau / dt_node));
    const double frac = clamp((tau - k * dt_node) / dt_node, 0.0, 1.0);

    const Vec3 r_ref = active_plan_.r_nodes[k] * (1.0 - frac) + active_plan_.r_nodes[k + 1] * frac;
    const Vec3 v_ref = active_plan_.v_nodes[k] * (1.0 - frac) + active_plan_.v_nodes[k + 1] * frac;
    const Vec3 u_ff = active_plan_.u_nodes[k];

    const double J_perp = vp_.inertia_body(nav.mass_kg, nav.leg_deploy_progress)(0, 0);
    const double l_tvc = std::max(0.5, vp_.tvc_lever_arm_m(nav.mass_kg, nav.leg_deploy_progress));
    const double alpha_nom = std::max(0.12, (l_tvc * 0.65 * t_max_1 * std::sin(vp_.tvc_max_angle_rad)) / std::max(J_perp, 100.0));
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

    if (in_terminal_blend && w_term > 1e-3) {
        const auto term_out = fallback_zemzev.compute(nav, target_pad_l, mode, deck_heave_m, deck_heave_vel_m_s, 1);
        a_cmd.x() = (1.0 - w_term) * a_cmd.x() + w_term * term_out.accel_cmd_l.x();
        a_cmd.y() = (1.0 - w_term) * a_cmd.y() + w_term * term_out.accel_cmd_l.y();
        a_cmd.z() = term_out.accel_cmd_l.z();
    } else {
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
    }

    GuidanceOutput out;
    out.accel_cmd_l = a_cmd;
    out.t_go_s = std::max(0.2, active_plan_.tf_s - tau);
    out.max_tilt_rad = max_tilt;
    out.request_ignition = true;
    out.feasible = true;
    out.solver_time_ms = active_plan_.solve_ms;
    out.ecos_iter = active_plan_.ecos_iter;
    out.ecos_exitflag = active_plan_.ecos_exitflag;
    out.ecos_pres = active_plan_.ecos_pres;
    out.ecos_dres = active_plan_.ecos_dres;
    out.lcvx_relax_gap = active_plan_.relax_gap;
    out.scp_iters = active_plan_.scp_iters;
    out.scp_step_norm = active_plan_.scp_step_norm;
    out.scp_drag_credit_m_s = active_plan_.scp_drag_credit_m_s;
    out.planned_path_l = active_plan_.r_nodes;
    return out;
}

} // namespace rocket::fsw
