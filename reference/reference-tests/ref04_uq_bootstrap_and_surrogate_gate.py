#!/usr/bin/env python3
"""Ref 04: Joint Frequency+Phase Circular Block-Bootstrap UQ & Clip-Adaptive Fourier Surrogate Null Gate.

Fixes Carbon exp04 flaws:
1. Estimator NEVER receives hidden f_true — frequency is estimated from noisy traces in every trial AND
   re-estimated per bootstrap replicate (propagating joint frequency+phase uncertainty!).
2. Tests phase wrap boundary (+179.2 deg) and near-zero amplitude circular concentration abstention (R_bar < 0.70).
3. Tests distribution shift on negative controls (AR(1) rho=0.35 vs rho=0.80 colored drift), proving fixed
   AR(1)-calibrated thresholds fail under shift while clip-adaptive Fourier phase-randomization surrogates hold <=5%.
"""
import argparse
import json
import math
import time
from pathlib import Path
import numpy as np


def wrap_deg(a):
    return (a + 180.0) % 360.0 - 180.0


def wilson_95_ci_pct(k: int, n: int):
    z = 1.959963984540054
    p = k / n
    denom = 1.0 + z * z / n
    center = (p + z * z / (2.0 * n)) / denom
    half = (z * math.sqrt((p * (1.0 - p) + z * z / (4.0 * n)) / n)) / denom
    return [round(100.0 * max(0.0, center - half), 2), round(100.0 * min(1.0, center + half), 2)]


def estimate_peak_freq_batch(traces: np.ndarray, fs: float, min_hz: float = 4.0, max_hz: float = 28.0) -> np.ndarray:
    """Estimate peak frequency per row in traces[M, N] via Hann-windowed FFT + parabolic log-power interpolation."""
    m, n = traces.shape
    win = np.hanning(n)
    centered = traces - np.mean(traces, axis=1, keepdims=True)
    spec = np.abs(np.fft.rfft(centered * win[None, :], axis=1))
    pwr = spec ** 2
    df = fs / n
    lo = max(2, int(np.ceil(min_hz / df)))
    hi = min(pwr.shape[1] - 2, int(np.floor(max_hz / df)))
    sub = pwr[:, lo:hi + 1]
    rel_idx = np.argmax(sub, axis=1) + lo
    rows = np.arange(m)
    l0 = np.log(np.maximum(1e-24, pwr[rows, rel_idx - 1]))
    c0 = np.log(np.maximum(1e-24, pwr[rows, rel_idx]))
    r0 = np.log(np.maximum(1e-24, pwr[rows, rel_idx + 1]))
    denom = l0 - 2.0 * c0 + r0
    delta = np.where(denom < -1e-12, 0.5 * (l0 - r0) / denom, 0.0)
    delta = np.clip(delta, -0.5, 0.5)
    return (rel_idx + delta) * df


def fit_pair_phase_single(t: np.ndarray, uA: np.ndarray, uB: np.ndarray, f_hz: float):
    dur = float(t[-1] - t[0])
    w = 2.0 * np.pi * f_hz
    X = np.column_stack([np.ones_like(t), t / dur - 0.5, np.cos(w * t), np.sin(w * t)])
    pinv = np.linalg.pinv(X)
    cA = pinv @ uA
    cB = pinv @ uB
    fitA = X @ cA
    fitB = X @ cB
    phA = np.arctan2(-cA[3], cA[2])
    phB = np.arctan2(-cB[3], cB[2])
    dphi = float(wrap_deg(np.rad2deg(phB - phA)))
    ampA = float(np.hypot(cA[2], cA[3]))
    ampB = float(np.hypot(cB[2], cB[3]))
    return dphi, fitA, fitB, uA - fitA, uB - fitB, ampA, ampB


def joint_circular_bootstrap(rng: np.random.Generator, t: np.ndarray, uA: np.ndarray, uB: np.ndarray,
                             fs: float, B: int = 200, min_hz: float = 4.0, max_hz: float = 28.0):
    """Estimator without f_true: estimates joint frequency from combined spectrum, then runs paired
    residual circular block-bootstrap re-estimating f_b and phase_b in every replicate."""
    n = len(t)
    # Joint normalized frequency discovery from uA + uB power spectrum
    win = np.hanning(n)
    pA = np.abs(np.fft.rfft((uA - uA.mean()) * win)) ** 2
    pB = np.abs(np.fft.rfft((uB - uB.mean()) * win)) ** 2
    p_tot = pA / (np.sum(pA) + 1e-18) + pB / (np.sum(pB) + 1e-18)
    df = fs / n
    lo = max(2, int(np.ceil(min_hz / df)))
    hi = min(len(p_tot) - 2, int(np.floor(max_hz / df)))
    pk = int(np.argmax(p_tot[lo:hi + 1])) + lo
    l0 = np.log(max(1e-24, p_tot[pk - 1]))
    c0 = np.log(max(1e-24, p_tot[pk]))
    r0 = np.log(max(1e-24, p_tot[pk + 1]))
    den = l0 - 2.0 * c0 + r0
    f_hat = float((pk + (0.5 * (l0 - r0) / den if den < -1e-12 else 0.0)) * df)

    dphi_hat, fitA, fitB, resA, resB, ampA, ampB = fit_pair_phase_single(t, uA, uB, f_hat)

    # Adaptive block length >= max(8, ceil(2 * fs / f_hat)), capped at N//4
    block_len = max(8, min(n // 4, int(math.ceil(2.0 * fs / max(f_hat, 1.0)))))
    n_blocks = int(math.ceil(n / block_len))

    # Build paired circular block indices [B, n]
    starts = rng.integers(0, n, size=(B, n_blocks))
    offsets = np.arange(block_len)[None, None, :]
    idx = ((starts[:, :, None] + offsets) % n).reshape(B, n_blocks * block_len)[:, :n]
    uA_b = fitA[None, :] + resA[idx]
    uB_b = fitB[None, :] + resB[idx]

    # Re-estimate frequency per bootstrap replicate on summed normalized power
    cA_b = uA_b - np.mean(uA_b, axis=1, keepdims=True)
    cB_b = uB_b - np.mean(uB_b, axis=1, keepdims=True)
    PA_b = np.abs(np.fft.rfft(cA_b * win[None, :], axis=1)) ** 2
    PB_b = np.abs(np.fft.rfft(cB_b * win[None, :], axis=1)) ** 2
    Ptot_b = PA_b / (np.sum(PA_b, axis=1, keepdims=True) + 1e-18) + PB_b / (np.sum(PB_b, axis=1, keepdims=True) + 1e-18)
    sub_b = Ptot_b[:, lo:hi + 1]
    pk_b = np.argmax(sub_b, axis=1) + lo
    rows = np.arange(B)
    l_b = np.log(np.maximum(1e-24, Ptot_b[rows, pk_b - 1]))
    c_b = np.log(np.maximum(1e-24, Ptot_b[rows, pk_b]))
    r_b = np.log(np.maximum(1e-24, Ptot_b[rows, pk_b + 1]))
    den_b = l_b - 2.0 * c_b + r_b
    f_b = (pk_b + np.where(den_b < -1e-12, np.clip(0.5 * (l_b - r_b) / den_b, -0.5, 0.5), 0.0)) * df

    # Fit phase for each bootstrap replicate at its own f_b
    dur = float(t[-1] - t[0])
    t_norm = t / dur - 0.5
    deltas = np.empty(B, dtype=np.float64)
    dphi_rads = np.empty(B, dtype=np.float64)
    for b in range(B):
        wb = 2.0 * np.pi * f_b[b]
        Xb = np.column_stack([np.ones(n), t_norm, np.cos(wb * t), np.sin(wb * t)])
        pinv_b = np.linalg.pinv(Xb)
        ca = pinv_b @ uA_b[b]
        cb = pinv_b @ uB_b[b]
        rad_b = float(np.arctan2(-cb[3], cb[2]) - np.arctan2(-ca[3], ca[2]))
        dphi_rads[b] = rad_b
        deltas[b] = wrap_deg(np.rad2deg(rad_b) - dphi_hat)

    # Circular concentration R_bar checks whether phase estimates collapse on the circle
    r_bar = float(np.hypot(np.mean(np.cos(dphi_rads)), np.mean(np.sin(dphi_rads))))
    # Finite-sample rank quantile ceil((B+1)*0.95)/B + degrees-of-freedom inflation sqrt(n/(n-4))
    q_prob = min(1.0, math.ceil((B + 1) * 0.95) / B)
    hw95 = float(np.quantile(np.abs(deltas), q_prob) * math.sqrt(n / max(1, n - 4)))
    abstain = (r_bar < 0.70) or (hw95 > 45.0)
    return {
        "f_hat": f_hat, "dphi_hat": dphi_hat, "hw95_deg": hw95, "r_bar": r_bar,
        "abstained": abstain, "amp_min": min(ampA, ampB), "block_len": block_len,
    }


def peak_snr_db_single(u: np.ndarray, lo: int = 4, hi: int = 115) -> float:
    win = np.hanning(len(u))
    amp = 2.0 * np.abs(np.fft.rfft((u - u.mean()) * win)) / win.sum()
    pwr = amp ** 2
    sub = pwr[lo:hi + 1]
    p_idx = int(np.argmax(sub)) + lo
    mask = np.ones(len(pwr), dtype=bool)
    mask[:lo] = False
    mask[hi + 1:] = False
    mask[max(0, p_idx - 2):min(len(pwr), p_idx + 3)] = False
    med = float(np.median(pwr[mask]))
    return float(10.0 * np.log10(pwr[p_idx] / (med + 1e-18)))


def fourier_surrogate_p_value(rng: np.random.Generator, u: np.ndarray, m_surr: int = 199, lo: int = 4, hi: int = 115) -> float:
    """Clip-adaptive Fourier phase-randomization null test (preserves exact empirical PSD of trace u)."""
    n = len(u)
    obs_snr = peak_snr_db_single(u, lo=lo, hi=hi)
    U_fft = np.fft.rfft(u - np.mean(u))
    mags = np.abs(U_fft)
    n_pos = len(mags) - 2  # interior frequencies excluding DC and Nyquist
    phases = rng.uniform(0.0, 2.0 * np.pi, size=(m_surr, n_pos))
    S_fft = np.zeros((m_surr, len(mags)), dtype=np.complex128)
    S_fft[:, 0] = 0.0
    S_fft[:, 1:-1] = mags[None, 1:-1] * np.exp(1j * phases)
    if n % 2 == 0:
        S_fft[:, -1] = mags[-1] * rng.choice([-1.0, 1.0], size=m_surr)
    surr = np.fft.irfft(S_fft, n=n, axis=1)

    win = np.hanning(n)
    amp_s = 2.0 * np.abs(np.fft.rfft((surr - surr.mean(axis=1, keepdims=True)) * win[None, :], axis=1)) / win.sum()
    pwr_s = amp_s ** 2
    # Compute vectorized SNR for each surrogate
    ge_count = 0
    for j in range(m_surr):
        p = pwr_s[j]
        p_idx = int(np.argmax(p[lo:hi + 1])) + lo
        mask = np.ones(len(p), dtype=bool)
        mask[:lo] = False; mask[hi + 1:] = False
        mask[max(0, p_idx - 2):min(len(p), p_idx + 3)] = False
        snr_j = 10.0 * np.log10(p[p_idx] / (np.median(p[mask]) + 1e-18))
        if snr_j >= obs_snr:
            ge_count += 1
    return float((1 + ge_count) / (m_surr + 1))


def gen_ar1(rng: np.random.Generator, n: int, rho: float, sigma: float = 0.04) -> np.ndarray:
    e = rng.normal(0.0, sigma, n)
    out = np.zeros(n)
    out[0] = e[0]
    for i in range(1, n):
        out[i] = rho * out[i - 1] + e[i]
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-json", required=True)
    args = ap.parse_args()
    t0 = time.perf_counter()
    rng = np.random.default_rng(20261129)

    n = 240
    fs = 60.0
    t = np.arange(n) / fs
    f_true = 14.37  # off-bin!
    amp_true = 0.22

    # 1. Joint Frequency+Phase Circular Bootstrap Coverage across SNRs (400 held-out trials per SNR)
    n_trials = 400
    snr_sweep = []
    for snr_db in [6, 9, 12, 18, 24]:
        dphi_true = 57.0
        sig_A = amp_true * np.cos(2.0 * np.pi * f_true * t)
        sig_B = amp_true * np.cos(2.0 * np.pi * f_true * t + np.deg2rad(dphi_true))
        noise_std = (amp_true / np.sqrt(2.0)) / (10.0 ** (snr_db / 20.0))
        covered = 0
        abstained = 0
        widths = []
        errs = []
        for _ in range(n_trials):
            uA = sig_A + rng.normal(0.0, noise_std, n)
            uB = sig_B + rng.normal(0.0, noise_std, n)
            res = joint_circular_bootstrap(rng, t, uA, uB, fs, B=200)
            if res["abstained"]:
                abstained += 1
                continue
            err = abs(float(wrap_deg(res["dphi_hat"] - dphi_true)))
            if err <= res["hw95_deg"]:
                covered += 1
            widths.append(res["hw95_deg"])
            errs.append(err)
        n_eff = n_trials - abstained
        cov_pct = round(100.0 * covered / max(1, n_eff), 2)
        snr_sweep.append({
            "snr_db": snr_db, "trials": n_trials, "abstained": abstained,
            "empirical_95_coverage_pct": cov_pct,
            "wilson_95_ci_pct": wilson_95_ci_pct(covered, max(1, n_eff)),
            "mean_ci95_halfwidth_deg": round(float(np.mean(widths)), 3),
            "mean_abs_phase_err_deg": round(float(np.mean(errs)), 3),
        })

    # 2. Wrap boundary (+179.2 deg) at 15 dB + Near-zero amplitude abstention (0.015 px)
    wrap_trials = 200
    wrap_cov = 0
    for _ in range(wrap_trials):
        sA = amp_true * np.cos(2.0 * np.pi * f_true * t)
        sB = amp_true * np.cos(2.0 * np.pi * f_true * t + np.deg2rad(179.2))
        ns = (amp_true / np.sqrt(2.0)) / (10.0 ** (15.0 / 20.0))
        res = joint_circular_bootstrap(rng, t, sA + rng.normal(0, ns, n), sB + rng.normal(0, ns, n), fs, B=200)
        if (not res["abstained"]) and abs(float(wrap_deg(res["dphi_hat"] - 179.2))) <= res["hw95_deg"]:
            wrap_cov += 1

    near_zero_trials = 100
    near_zero_abstained = 0
    for _ in range(near_zero_trials):
        sA = 0.003 * np.cos(2.0 * np.pi * f_true * t)
        sB = 0.003 * np.cos(2.0 * np.pi * f_true * t + np.deg2rad(45.0))
        res = joint_circular_bootstrap(rng, t, sA + rng.normal(0, 0.03, n), sB + rng.normal(0, 0.03, n), fs, B=200)
        if res["abstained"]:
            near_zero_abstained += 1

    # 3. Distribution-shift stress test on negative controls (400 trials each):
    # Compare Carbon's fixed AR(1)-calibrated 13.544 dB threshold vs Clip-Adaptive Fourier Surrogate Gate (alpha=0.05)
    n_neg = 400
    shift_results = {}
    for label, rho, drift_amp in [("in_dist_ar1_rho035", 0.35, 0.0), ("shifted_colored_ar1_rho082_plus_drift", 0.82, 0.25)]:
        fa_carbon = 0
        fa_surrogate = 0
        for _ in range(n_neg):
            noise = gen_ar1(rng, n, rho, sigma=0.04) + drift_amp * np.sin(2.0 * np.pi * 1.1 * t)
            snr = peak_snr_db_single(noise)
            if snr >= 13.544:
                fa_carbon += 1
            pv = fourier_surrogate_p_value(rng, noise, m_surr=199)
            if pv <= 0.05:
                fa_surrogate += 1
        shift_results[label] = {
            "trials": n_neg,
            "carbon_fixed_13_544db_fa_pct": round(100.0 * fa_carbon / n_neg, 2),
            "carbon_fa_wilson_95_ci": wilson_95_ci_pct(fa_carbon, n_neg),
            "adaptive_surrogate_fa_pct": round(100.0 * fa_surrogate / n_neg, 2),
            "adaptive_fa_wilson_95_ci": wilson_95_ci_pct(fa_surrogate, n_neg),
        }

    out = {
        "reference_test": "ref04_uq_bootstrap_and_surrogate_gate",
        "wall_ms": round((time.perf_counter() - t0) * 1000, 2),
        "joint_bootstrap_snr_sweep": snr_sweep,
        "phase_wrap_boundary_179_2deg": {
            "trials": wrap_trials,
            "empirical_95_coverage_pct": round(100.0 * wrap_cov / wrap_trials, 2),
            "wilson_95_ci_pct": wilson_95_ci_pct(wrap_cov, wrap_trials),
        },
        "near_zero_amplitude_0_003px_subnoise_abstention": {
            "trials": near_zero_trials,
            "abstained_pct": round(100.0 * near_zero_abstained / near_zero_trials, 2),
        },
        "distribution_shift_negative_controls": shift_results,
    }
    Path(args.out_json).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out_json).write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")
    print("REF04_DONE", json.dumps({
        "cov_12db": snr_sweep[2]["empirical_95_coverage_pct"],
        "cov_24db": snr_sweep[4]["empirical_95_coverage_pct"],
        "wrap_cov": out["phase_wrap_boundary_179_2deg"]["empirical_95_coverage_pct"],
        "near0_abstain": out["near_zero_amplitude_0_003px_subnoise_abstention"]["abstained_pct"],
        "shift_carbon_fa": shift_results["shifted_colored_ar1_rho082_plus_drift"]["carbon_fixed_13_544db_fa_pct"],
        "shift_surr_fa": shift_results["shifted_colored_ar1_rho082_plus_drift"]["adaptive_surrogate_fa_pct"],
    }))


if __name__ == "__main__":
    main()
