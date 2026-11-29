"""Reproduce the unchanged Ref04 significance defect using independent positive and negative data."""
import argparse
import hashlib
import importlib.util
import json
import sys
from pathlib import Path

import numpy as np

sys.dont_write_bytecode = True
parser = argparse.ArgumentParser()
parser.add_argument("--out-json", default="evidence/statistics-reference-defect.json")
args = parser.parse_args()
reference = Path(__file__).resolve().parents[1] / "reference/reference-tests/ref04_uq_bootstrap_and_surrogate_gate.py"
spec = importlib.util.spec_from_file_location("preserved_ref04", reference)
ref = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ref)
seed = 0x91AC2D04
rng = np.random.default_rng(seed)
n = 240
fs = 60
t = np.arange(n) / fs
amplitude = 0.5


def summary(values):
    accepted = sum(p <= 0.05 for p in values)
    return {
        "accepted": accepted, "trials": len(values), "rate": accepted / len(values),
        "wilson95Percent": ref.wilson_95_ci_pct(accepted, len(values)),
    }


positive = []
for f in (10.0, 10.25, 12.103, 14.2, 23.5):
    for rho, sigma in ((0.0, 0.035), (0.0, 0.09), (0.60, 0.065)):
        p_values = []
        for _ in range(30):
            y = amplitude * np.cos(2 * np.pi * f * t + rng.uniform(0, 2 * np.pi))
            p_values.append(ref.fourier_surrogate_p_value(rng, y + ref.gen_ar1(rng, n, rho, sigma)))
        positive.append({
            "frequencyHz": f, "innovationSigmaPx": sigma, "rho": rho,
            "rmsSnrDb": float(20 * np.log10(amplitude * np.sqrt(1 - rho * rho) / (np.sqrt(2) * sigma))),
            **summary(p_values),
        })
negative = []
for rho, amp in ((0.35, 0.0), (0.82, 0.25)):
    p_values = []
    fixed_accepted = 0
    for _ in range(400):
        y = ref.gen_ar1(rng, n, rho, 0.04) + amp * np.sin(2 * np.pi * 1.1 * t)
        p_values.append(ref.fourier_surrogate_p_value(rng, y))
        fixed_accepted += ref.peak_snr_db_single(y) >= 13.544
    negative.append({
        "rho": rho, "innovationSigmaPx": 0.04, "outOfBandDriftAmplitudePx": amp,
        "outOfBandDriftHz": 1.1, "fixedCarbonAccepted": int(fixed_accepted),
        "fixedCarbonWilson95Percent": ref.wilson_95_ci_pct(int(fixed_accepted), len(p_values)),
        **summary(p_values),
    })
out = {
    "seed": hex(seed), "preservedReferenceSha256": hashlib.sha256(reference.read_bytes()).hexdigest(),
    "signalAmplitudePx": amplitude, "frameCount": n, "sampleRateHz": fs, "surrogatesPerTrial": 199,
    "positiveControls": positive, "negativeControls": negative,
}
Path(args.out_json).write_text(json.dumps(out, indent=2) + "\n")
print("Preserved null positive acceptances:", [(r["frequencyHz"], r["accepted"]) for r in positive])
