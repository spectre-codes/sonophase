# Conditional secondary optical modes

**Open scientific acceptance gate.** Current production code reports exploratory secondary peaks. Secondary peaks do not create measured frequencies, uncertainty, acoustic association or field/reveal results. The proven primary significance path remains the production path.

## Reproducible development result

```sh
node --experimental-strip-types scripts/calibrate-secondary-experiment.mjs development /tmp/sonophase-secondary-development.json
```

The development-only procedure is in `scripts/calibrate-secondary-prototype.ts`. It calibrates the residual maximum under a primary-only model, regenerating a retained primary line with AR(1) or OU residuals and repeating the full primary search/refit and residual search in 199 simulations per nuisance point. It applies separation, harmonic, mirror-support and symmetric-sideband guards. This tests one residual maximum and never reuses the global primary p-value. The development implementation is excluded from the product dependency graph.

The measured blocking failure occurs earlier than conditional significance. All 24 trials in each of the strong, moderate and irregular colored separated two-tone positive cells hit `NULL_MODEL_UNSUPPORTED` in ordinary primary-only residual diagnostics. Genuine second lines leave structured residuals where those diagnostics demand supported Gaussian AR(1) or OU noise. All ten development negative cells had zero promoted second lines. These outcomes do not establish power or complete acceptance. The fresh secondary holdout remains unused. Its predeclared seed and required controls are in `evidence/hardening-statistics-secondary-plan.json`. The result and file hashes are in `evidence/hardening-statistics-secondary-development.json`.

## Specialist scope

Own `src/dsp/spectral/`, `src/dsp/statistics/` and disjoint statistical tests or calibration scripts. Coordinate public candidate shape, selected candidate, acoustic estimation, pair comparison, field and evidence changes with the integrator. The integration checkpoint derives from `422b578` and retains the verified exact-time primary repair.

- Reproduce the concrete moderate failure with the script. Use the encoded and primary calibration suites as acceptance regressions.
- Evaluate a nested two-line model with joint nuisance estimation and full selection-aware calibration for both the no-tone and primary-only nulls. As an alternative, justify independent discovery and validation under correlated noise. Merely removing a secondary line before the original noise diagnostic risks absorbing a chance maximum into the alternative and changing primary significance.
- Freeze separation, diagnostic and null-model rules on independent development inputs before holdout. Keep 90% accurate applicable strong detections and at most 5% observed false detections per applicable null cell. Include closely spaced tones, true two-tone input, pure-tone leakage, drift, flicker, quantization, colored noise, irregular timestamps, weak signals, harmonics and carrier modulation. Report empirical outcomes and uncertainty for every cell.
- Treat independent physical cause as unidentified from a single optical time series. Distinguish eligible secondary recurrence from a supported carrier-only explanation, including unresolved or out-of-band mirror components.
- Require separate joint-frequency uncertainty, repeated fitting of both lines and calibrated actual-time input support before activating a secondary measurement. Preserve all primary-only behavior and its original/fresh calibration results.
