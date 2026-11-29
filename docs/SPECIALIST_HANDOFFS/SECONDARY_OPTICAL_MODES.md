# Conditional secondary optical modes

## Checkpoint and method

Sonophase 0.2 exposed exploratory secondary peaks and correctly withheld measurements. The preserved development reproducer failed before the primary-only significance test. A real second tone left structured residuals where the one-line solver required stationary Gaussian noise. See the [original development result](../../evidence/hardening-statistics-secondary-development.json) and [reproducer](../../scripts/calibrate-secondary-experiment.mjs).

The advanced assessment in `src/dsp/spectral/secondary.ts` has a separate entry point and preserves the existing primary analyzer. It uses the actual retained presentation timestamps for a global detrended carrier search and an unrestricted residual-peak search. It fits both sinusoids simultaneously by Schur complement and refines both selected frequency coordinates. It fits signed AR(1) noise on a regular grid or stationary exact-time OU noise on irregular timestamps. Diagnostics run on the joint-fit innovations, where a genuine second line has been modeled.

Both significance screens must pass at 0.05. The no-tone null repeats the global maximum search. The carrier-only null regenerates the fitted carrier, refits its frequency and repeats the full residual search. This latter simulation estimates noise scale from the carrier-only residual, including unexplained energy, to avoid treating the exploratory second fit as known under the null. The correlation-envelope p-value and 0.01 allowance are conservative design choices validated on the declared controls. They do not establish size across arbitrary physical scenes or all noise processes.

The two fitted frequencies share a nominal 95% simultaneous radius from the maximum bootstrap error across both coordinates. Each simulation reselects and refines both tones. Instability, an interval reaching the frequency search boundary, overlapping support or a wide interval yields discovery-only status. The mode phasors retain signed real and imaginary components referenced to the original presentation-time origin.

## Limits and interpretation

The estimator requires 120 to 300 observed samples spanning at least two seconds, at least 70% retained observations, gaps within five inferred sample periods, and resolvable values in the sampled baseband. It withholds separations below the larger of 2 Hz and four inverse record spans, direct and regularly folded harmonics, and candidates with strong mirrored carrier sidebands or an unobserved mirror. The joint model describes stationary optical recurrence. A second line alone cannot identify an independent physical cause or distinguish an exactly observationally equivalent single-sideband process.

The frozen [validation plan](../../evidence/advanced-secondary-plan.json) records new independent seeds and finite-trial acceptance requirements. None of these controls establishes real-camera accuracy. Integrate secondary measurements and rendering only within the evidence supported by the held-out controls. The earlier primary-only solver remains unchanged.

## Reproduction and module boundaries

```sh
npm test -- test/secondary.test.ts
node --experimental-strip-types scripts/calibrate-secondary-advanced.mjs development /tmp/advanced-secondary-development.json
node --experimental-strip-types scripts/calibrate-secondary-advanced.mjs holdout /tmp/advanced-secondary-holdout.json
```

Statistical ownership is limited to `src/dsp/spectral/secondary*.ts`, calibration scripts, unit tests and evidence. Production routing, public candidate IDs, evidence/history and selected-mode field processing belong to the integrator. Preserve the primary significance path, existing sampling limits and usual scientific abstention. If a holdout cell fails, retain discovery-only behavior and investigate the exact reported cell and reason on a new development seed. A further independent holdout is required for any changed thresholds.
