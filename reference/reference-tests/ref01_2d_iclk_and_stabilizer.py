#!/usr/bin/env python3
"""Ref 01: 2-Level Coarse-to-Fine Pyramidal 2D Photometric IC-LK + Split-Half Stabilizer vs Legacy 1D Tracker.

Strict separation:
- Generator creates shifted/flickering/occluded/shaken synthetic frames from hidden truth.
- Estimator receives ONLY image arrays + patch geometry (ZERO ground truth).
- Evaluator compares estimator outputs (and explicit abstentions/modes) against hidden truth.
"""
import argparse
import json
import time
from pathlib import Path
import numpy as np


def eval_textured_scene(h: int, w: int, seed: int, dx: float, dy: float, gain: float = 1.0, offset: float = 0.0,
                        isotropic: bool = True, stripe_axis: str = "y", add_noise_std: float = 0.0,
                        noise_seed: int = 0) -> np.ndarray:
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float64)
    xs = xx - dx
    ys = yy - dy
    field = np.zeros((h, w), dtype=np.float64)
    if isotropic:
        # Balanced multi-orientation sinusoids ensuring isotropic 2D gradient conditioning
        for idx_w in range(28):
            ang_w = (idx_w / 28.0) * np.pi + rng.uniform(-0.08, 0.08)
            freq_w = rng.uniform(0.22, 0.68)
            kx = freq_w * np.cos(ang_w)
            ky = freq_w * np.sin(ang_w)
            ph = rng.uniform(0, 2 * np.pi)
            amp = rng.uniform(5.0, 11.0)
            field += amp * np.sin(kx * xs + ky * ys + ph)
    else:
        # Pure 1D directional texture (aperture singularity along orthogonal axis)
        coord = ys if stripe_axis == "y" else xs
        for _ in range(10):
            k = rng.uniform(0.20, 0.65)
            ph = rng.uniform(0, 2 * np.pi)
            amp = rng.uniform(6.0, 14.0)
            field += amp * np.sin(k * coord + ph)
    field = 128.0 + 36.0 * (field - field.mean()) / (field.std() + 1e-9)
    out = gain * field + offset
    if add_noise_std > 0:
        nrng = np.random.default_rng(noise_seed)
        out = out + nrng.normal(0.0, add_noise_std, size=out.shape)
    return np.clip(np.round(out), 0, 255).astype(np.float64)


def legacy_1d_tracker(R: np.ndarray, I: np.ndarray, axis=(0.0, -1.0), margin=12):
    sl = slice(margin, R.shape[0] - margin)
    sc = slice(margin, R.shape[1] - margin)
    dx = (R[sl, margin - 2:-margin - 2] - 8 * R[sl, margin - 1:-margin - 1]
          + 8 * R[sl, margin + 1:-margin + 1] - R[sl, margin + 2:-margin + 2]) / 12.0
    dy = (R[margin - 2:-margin - 2, sc] - 8 * R[margin - 1:-margin - 1, sc]
          + 8 * R[margin + 1:-margin + 1, sc] - R[margin + 2:-margin + 2, sc]) / 12.0
    g_raw = axis[0] * dx + axis[1] * dy
    r0 = R[sl, sc] - R[sl, sc].mean()
    g0 = g_raw - g_raw.mean()
    r_en = float(np.sum(r0 * r0))
    if r_en < 1e-9:
        return None, "low-texture"
    k = float(np.sum(g0 * r0)) / r_en
    g_perp = g0 - k * r0
    g_en = float(np.sum(g_perp * g_perp))
    contrast = np.sqrt(r_en / r0.size)
    if contrast < 4.0 or np.sqrt(g_en / r0.size) < 1.25:
        return None, "low-texture"
    ip = I[sl, sc]
    b = float(np.sum(ip * r0)) / r_en
    c = float(np.sum(ip * g_perp)) / g_en
    gain = b - c * k
    if gain < 0.4 or gain > 2.5:
        return None, "unstable-contrast"
    u = -c / gain
    if abs(u) > 1.0:
        return None, "displacement-outside-local-fit"
    pred = ip.mean() + b * r0 + c * g_perp
    rms = np.sqrt(np.mean((ip - pred) ** 2))
    if rms > max(3.0, 0.18 * contrast):
        return None, "high-image-residual"
    return float(u), None


def bilinear_sample(img: np.ndarray, xs: np.ndarray, ys: np.ndarray) -> np.ndarray:
    h, w = img.shape
    x0 = np.clip(np.floor(xs).astype(int), 0, w - 2)
    y0 = np.clip(np.floor(ys).astype(int), 0, h - 2)
    fx = np.clip(xs - x0, 0.0, 1.0)
    fy = np.clip(ys - y0, 0.0, 1.0)
    return (
        (1.0 - fx) * (1.0 - fy) * img[y0, x0]
        + fx * (1.0 - fy) * img[y0, x0 + 1]
        + (1.0 - fx) * fy * img[y0 + 1, x0]
        + fx * fy * img[y0 + 1, x0 + 1]
    )


def gauss_downsample_2x(img: np.ndarray) -> np.ndarray:
    p = np.pad(img, 1, mode="edge")
    sm = (
        p[:-2, :-2] + 2 * p[:-2, 1:-1] + p[:-2, 2:]
        + 2 * p[1:-1, :-2] + 4 * p[1:-1, 1:-1] + 2 * p[1:-1, 2:]
        + p[2:, :-2] + 2 * p[2:, 1:-1] + p[2:, 2:]
    ) / 16.0
    return sm[::2, ::2]


def _iclk_single_level(R: np.ndarray, I: np.ndarray, bounds, init_ux: float, init_uy: float, iters: int = 12):
    top, bottom, left, right = bounds
    h, w = R.shape
    if top < 2 or left < 2 or bottom > h - 2 or right > w - 2 or (bottom - top) < 4 or (right - left) < 4:
        return None, None, "PATCH_OUTSIDE_BOUNDS", 0.0, 0.0, 0.0, 999.0

    T = R[top:bottom, left:right]
    n_px = T.size
    T_mean = float(T.mean())
    T_cent = T - T_mean
    T_energy = float(np.sum(T_cent ** 2))
    contrast = float(np.sqrt(T_energy / n_px))
    if contrast < 4.0:
        return None, None, "LOW_TEXTURE_CONTRAST", 0.0, 0.0, 0.0, 999.0

    gx = (R[top:bottom, left - 2:right - 2] - 8.0 * R[top:bottom, left - 1:right - 1]
          + 8.0 * R[top:bottom, left + 1:right + 1] - R[top:bottom, left + 2:right + 2]) / 12.0
    gy = (R[top - 2:bottom - 2, left:right] - 8.0 * R[top - 1:bottom - 1, left:right]
          + 8.0 * R[top + 1:bottom + 1, left:right] - R[top + 2:bottom + 2, left:right]) / 12.0
    gx = gx - gx.mean()
    gy = gy - gy.mean()
    # Orthogonalize gradients against centered template T_cent (exact gain invariance)
    kx = float(np.sum(gx * T_cent)) / T_energy
    ky = float(np.sum(gy * T_cent)) / T_energy
    gx_p = gx - kx * T_cent
    gy_p = gy - ky * T_cent

    Hxx = float(np.sum(gx_p * gx_p))
    Hxy = float(np.sum(gx_p * gy_p))
    Hyy = float(np.sum(gy_p * gy_p))
    tr = Hxx + Hyy
    disc = float(np.hypot(Hxx - Hyy, 2.0 * Hxy))
    lam_max = 0.5 * (tr + disc)
    lam_min = 0.5 * (tr - disc)
    min_grad_var = 1.25 ** 2
    if lam_max / n_px < min_grad_var:
        return None, None, "LOW_TEXTURE_CONTRAST", 0.0, 0.0, 0.0, 999.0

    cond_ratio = lam_min / max(lam_max, 1e-12)
    is_1d_aperture = (cond_ratio < 0.04) or (lam_min / n_px < min_grad_var)

    # Principal eigenvector of H
    if abs(Hxy) > 1e-12 or abs(Hxx - Hyy) > 1e-12:
        ang = 0.5 * np.arctan2(2.0 * Hxy, Hxx - Hyy)
        v_max = np.array([np.cos(ang), np.sin(ang)])
    else:
        v_max = np.array([1.0, 0.0])

    yy, xx = np.mgrid[top:bottom, left:right].astype(np.float64)
    ux, uy = float(init_ux), float(init_uy)
    gain = 1.0
    rms_err = 999.0
    for _ in range(iters):
        if np.hypot(ux, uy) > min(left, top, w - right, h - bottom) + 4.0:
            return None, None, "DISPLACEMENT_OUT_OF_RANGE", cond_ratio, gain, 0.0, 999.0
        Iw = bilinear_sample(I, xx + ux, yy + uy)
        Iw_mean = float(Iw.mean())
        Iw_cent = Iw - Iw_mean
        std_ratio = float(np.sqrt(np.sum(Iw_cent ** 2) / max(T_energy, 1e-12)))
        if not np.isfinite(std_ratio) or std_ratio < 0.35 or std_ratio > 2.8:
            return None, None, "UNSTABLE_CONTRAST", cond_ratio, float(std_ratio), 0.0, 999.0
        b_gain = float(np.sum(Iw_cent * T_cent)) / T_energy
        scale_use = b_gain if abs(b_gain) >= 0.35 else std_ratio
        # Normalized error relative to aligned template contrast
        err = (Iw_cent / scale_use) - T_cent
        bx = float(np.sum(gx_p * err))
        by = float(np.sum(gy_p * err))
        if is_1d_aperture:
            # Solve strictly along strong eigenvector (1D aperture constraint)
            proj_b = v_max[0] * bx + v_max[1] * by
            step_1d = proj_b / max(lam_max, 1e-12)
            dux, duy = step_1d * v_max[0], step_1d * v_max[1]
        else:
            det = Hxx * Hyy - Hxy * Hxy
            dux = (Hyy * bx - Hxy * by) / det
            duy = (-Hxy * bx + Hxx * by) / det
        ux -= dux
        uy -= duy
        gain = b_gain
        if np.hypot(dux, duy) < 1e-4:
            break

    Iw_final = bilinear_sample(I, xx + ux, yy + uy)
    Iw_fc = Iw_final - float(Iw_final.mean())
    gain = float(np.sum(Iw_fc * T_cent)) / T_energy
    if gain < 0.4 or gain > 2.5:
        return None, None, "UNSTABLE_CONTRAST", cond_ratio, gain, 0.0, 999.0
    rms_err = float(np.sqrt(np.mean(((Iw_fc / gain) - T_cent) ** 2)))
    res_limit = max(3.5, 0.25 * contrast)
    if rms_err > res_limit:
        return None, None, "HIGH_IMAGE_RESIDUAL", cond_ratio, gain, rms_err, res_limit
    mode = "1D_APERTURE_NORMAL" if is_1d_aperture else "2D_FULL"
    return float(ux), float(uy), mode, float(cond_ratio), float(gain), float(rms_err), float(res_limit)


def pyramidal_2d_iclk(R: np.ndarray, I: np.ndarray, bounds=None, margin=12, init_ux=0.0, init_uy=0.0):
    h, w = R.shape
    if bounds is None:
        bounds = (margin, h - margin, margin, w - margin)
    top, bottom, left, right = bounds
    # Level 1 (2x downsampled coarse alignment if patch >= 16x16)
    ux_init, uy_init = float(init_ux), float(init_uy)
    if (bottom - top) >= 16 and (right - left) >= 16:
        R1 = gauss_downsample_2x(R)
        I1 = gauss_downsample_2x(I)
        b1 = (max(2, top // 2), min(R1.shape[0] - 2, bottom // 2),
              max(2, left // 2), min(R1.shape[1] - 2, right // 2))
        c_ux, c_uy, c_mode, _, _, _, _ = _iclk_single_level(R1, I1, b1, ux_init * 0.5, uy_init * 0.5, iters=12)
        if c_mode in ("2D_FULL", "1D_APERTURE_NORMAL") and c_ux is not None:
            ux_init, uy_init = 2.0 * c_ux, 2.0 * c_uy
    ux, uy, mode, cond_ratio, gain, rms_err, res_limit = _iclk_single_level(R, I, bounds, ux_init, uy_init, iters=12)
    return {
        "ux": ux, "uy": uy, "mode": mode, "condition_ratio": round(cond_ratio, 5),
        "gain": round(gain, 4), "rms_err": round(rms_err, 4), "res_limit": round(res_limit, 4)
    }


def split_half_anchor_stabilizer(frames: np.ndarray, ref_bounds, max_disagreement_px: float = 0.15):
    """Split-half self-validated 2D anchor R stabilizer (no ground truth access)."""
    top, bottom, left, right = ref_bounds
    if (right - left) >= (bottom - top):
        mid = (left + right) // 2
        b1 = (top, bottom, left, mid)
        b2 = (top, bottom, mid, right)
    else:
        mid = (top + bottom) // 2
        b1 = (top, mid, left, right)
        b2 = (mid, bottom, left, right)

    R0 = frames[0]
    dx_arr = np.zeros(len(frames), dtype=np.float64)
    dy_arr = np.zeros(len(frames), dtype=np.float64)
    disagreements = []
    prev1 = (0.0, 0.0)
    prev2 = (0.0, 0.0)
    for k in range(1, len(frames)):
        r1 = pyramidal_2d_iclk(R0, frames[k], bounds=b1, init_ux=prev1[0], init_uy=prev1[1])
        r2 = pyramidal_2d_iclk(R0, frames[k], bounds=b2, init_ux=prev2[0], init_uy=prev2[1])
        if r1["mode"] != "2D_FULL" or r2["mode"] != "2D_FULL":
            return {"ok": False, "reason": "ANCHOR_TRACKING_FAILED", "failed_frame": k}
        dis = float(np.hypot(r1["ux"] - r2["ux"], r1["uy"] - r2["uy"]))
        disagreements.append(dis)
        if dis > max_disagreement_px:
            return {"ok": False, "reason": "STATIC_ANCHOR_CONTAMINATED", "failed_frame": k, "disagreement_px": round(dis, 4)}
        dx_arr[k] = 0.5 * (r1["ux"] + r2["ux"])
        dy_arr[k] = 0.5 * (r1["uy"] + r2["uy"])
        prev1 = (r1["ux"], r1["uy"])
        prev2 = (r2["ux"], r2["uy"])
    return {
        "ok": True, "dx": dx_arr, "dy": dy_arr,
        "rms_disagreement_px": round(float(np.sqrt(np.mean(np.square(disagreements)))), 5),
        "max_disagreement_px": round(float(np.max(disagreements)), 5),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-json", required=True)
    args = ap.parse_args()

    t0 = time.perf_counter()
    seed = 5107
    R = eval_textured_scene(96, 96, seed, 0.0, 0.0)

    # 1. Full 0..330 deg orientation sweep at 0.35 px and 1.80 px
    orient_035 = []
    orient_180 = []
    for deg in range(0, 360, 30):
        rad = np.deg2rad(deg)
        for amp, bucket in [(0.35, orient_035), (1.80, orient_180)]:
            dx_t = amp * np.sin(rad)
            dy_t = -amp * np.cos(rad)
            I = eval_textured_scene(96, 96, seed, dx_t, dy_t)
            u_old, r_old = legacy_1d_tracker(R, I, axis=(0.0, -1.0))
            res_2d = pyramidal_2d_iclk(R, I)
            vec_err_pct = float(np.hypot(res_2d["ux"] - dx_t, res_2d["uy"] - dy_t) / amp * 100.0)
            bucket.append({
                "angle_deg": deg, "true_dx": round(dx_t, 5), "true_dy": round(dy_t, 5),
                "legacy_1d_scalar": u_old, "legacy_1d_reason": r_old,
                "pyr_2d_mode": res_2d["mode"], "pyr_2d_dx": round(res_2d["ux"], 5),
                "pyr_2d_dy": round(res_2d["uy"], 5), "pyr_2d_vec_err_pct": round(vec_err_pct, 3),
            })

    # 2. Large amplitude sweep 0.05..4.00 px comparing single-level IC-LK vs 2-level pyramidal IC-LK
    amp_sweep = []
    for amp in [0.05, 0.25, 0.60, 0.95, 1.50, 2.20, 2.80, 3.40, 4.00]:
        I = eval_textured_scene(96, 96, seed, 0.0, -amp)
        u_old, r_old = legacy_1d_tracker(R, I, axis=(0.0, -1.0))
        res_single = _iclk_single_level(R, I, (12, 84, 12, 84), 0.0, 0.0, iters=12)
        res_pyr = pyramidal_2d_iclk(R, I)
        err_single = None if res_single[0] is None else round(float(np.hypot(res_single[0], res_single[1] + amp)), 5)
        err_pyr = None if res_pyr["ux"] is None else round(float(np.hypot(res_pyr["ux"], res_pyr["uy"] + amp)), 5)
        amp_sweep.append({
            "true_amp_px": amp,
            "legacy_1d_est": u_old, "legacy_1d_reason": r_old,
            "single_level_iclk_mode": res_single[2], "single_level_err_px": err_single,
            "pyramidal_2d_iclk_mode": res_pyr["mode"], "pyramidal_2d_err_px": err_pyr,
        })

    # 3. Illumination flicker (+35% gain, +25 offset) at 45 deg (0.35 px and 1.50 px)
    flicker_cases = []
    for amp in [0.35, 1.50]:
        dx_f, dy_f = amp * np.sin(np.pi / 4), -amp * np.cos(np.pi / 4)
        I_fl = eval_textured_scene(96, 96, seed, dx_f, dy_f, gain=1.35, offset=25.0)
        res_2d = pyramidal_2d_iclk(R, I_fl)
        vec_err_pct = float(np.hypot(res_2d["ux"] - dx_f, res_2d["uy"] - dy_f) / amp * 100.0)
        flicker_cases.append({
            "true_amp_px": amp, "gain": 1.35, "offset": 25.0,
            "pyr_2d_mode": res_2d["mode"], "estimated_gain": res_2d["gain"],
            "vec_err_pct": round(vec_err_pct, 3),
        })

    # 4. Edge/Aperture, Low-Texture, and Occlusion negative controls
    R_1d = eval_textured_scene(96, 96, seed, 0.0, 0.0, isotropic=False, stripe_axis="y")
    I_1d = eval_textured_scene(96, 96, seed, 0.45, -0.60, isotropic=False, stripe_axis="y")
    res_1d_edge = pyramidal_2d_iclk(R_1d, I_1d)

    R_flat = np.full((96, 96), 120.0, dtype=np.float64) + np.random.default_rng(11).normal(0, 1.2, (96, 96))
    I_flat = np.full((96, 96), 122.0, dtype=np.float64)
    res_flat = pyramidal_2d_iclk(R_flat, I_flat)

    I_occ = eval_textured_scene(96, 96, seed, 0.0, -0.40)
    I_occ[20:65, 20:60] = 20.0  # dark 45x40 occluder inside patch
    res_occ = pyramidal_2d_iclk(R, I_occ)

    # 5. Camera Shake + Split-Half Anchor R Stabilizer (clean vs contaminated)
    n_f = 48
    t_f = np.arange(n_f) / 60.0
    shake_x = 1.65 * np.sin(2 * np.pi * 2.3 * t_f) + 0.45 * np.cos(2 * np.pi * 5.1 * t_f)
    shake_y = -1.40 * np.cos(2 * np.pi * 1.9 * t_f)
    shake_x[0] = 0.0
    shake_y[0] = 0.0
    clean_frames = np.stack([eval_textured_scene(96, 96, seed, shake_x[k], shake_y[k]) for k in range(n_f)], axis=0)
    stab_clean = split_half_anchor_stabilizer(clean_frames, (14, 82, 14, 82))
    dx_mae = float(np.mean(np.abs(stab_clean["dx"] - shake_x))) if stab_clean["ok"] else None
    dy_mae = float(np.mean(np.abs(stab_clean["dy"] - shake_y))) if stab_clean["ok"] else None

    # Contaminated anchor: right half moves +0.35 px independently of left half on frames >= 5
    contam_frames = clean_frames.copy()
    for k in range(5, n_f):
        shifted_half = eval_textured_scene(96, 96, seed, shake_x[k] + 0.35, shake_y[k] - 0.20)
        contam_frames[k, :, 48:] = shifted_half[:, 48:]
    stab_contam = split_half_anchor_stabilizer(contam_frames, (14, 82, 14, 82))

    out = {
        "reference_test": "ref01_2d_iclk_and_stabilizer",
        "wall_ms": round((time.perf_counter() - t0) * 1000, 2),
        "orientation_035_max_err_pct": round(max(r["pyr_2d_vec_err_pct"] for r in orient_035), 3),
        "orientation_180_max_err_pct": round(max(r["pyr_2d_vec_err_pct"] for r in orient_180), 3),
        "orientation_035_sample": orient_035,
        "orientation_180_sample": orient_180,
        "amplitude_sweep": amp_sweep,
        "flicker_cases": flicker_cases,
        "out_of_range_and_abstention": {
            "pure_1d_edge_mode": res_1d_edge["mode"],
            "pure_1d_edge_cond_ratio": res_1d_edge["condition_ratio"],
            "pure_1d_edge_dy_est": None if res_1d_edge["uy"] is None else round(res_1d_edge["uy"], 4),
            "pure_1d_edge_dy_true": -0.60,
            "flat_low_texture_mode": res_flat["mode"],
            "occluded_patch_mode": res_occ["mode"],
            "occluded_patch_rms_vs_limit": [res_occ["rms_err"], res_occ["res_limit"]],
        },
        "anchor_stabilizer": {
            "clean_ok": stab_clean["ok"],
            "clean_max_disagreement_px": stab_clean.get("max_disagreement_px"),
            "clean_dx_mae_px": None if dx_mae is None else round(dx_mae, 5),
            "clean_dy_mae_px": None if dy_mae is None else round(dy_mae, 5),
            "contaminated_ok": stab_contam["ok"],
            "contaminated_reason": stab_contam.get("reason"),
            "contaminated_failed_frame": stab_contam.get("failed_frame"),
            "contaminated_disagreement_px": stab_contam.get("disagreement_px"),
        },
    }
    Path(args.out_json).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out_json).write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")
    print("REF01_DONE", json.dumps({
        "orient035_max_pct": out["orientation_035_max_err_pct"],
        "orient180_max_pct": out["orientation_180_max_err_pct"],
        "amp4_pyr_err_px": amp_sweep[-1]["pyramidal_2d_err_px"],
        "amp4_single_mode": amp_sweep[-1]["single_level_iclk_mode"],
        "edge1d": out["out_of_range_and_abstention"]["pure_1d_edge_mode"],
        "flat": out["out_of_range_and_abstention"]["flat_low_texture_mode"],
        "occ": out["out_of_range_and_abstention"]["occluded_patch_mode"],
        "stab_clean_ok": out["anchor_stabilizer"]["clean_ok"],
        "stab_contam_reason": out["anchor_stabilizer"]["contaminated_reason"],
    }))


if __name__ == "__main__":
    main()
