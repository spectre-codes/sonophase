# Irregular timing significance and interval coverage

## Verified detection repair

The original failure fixture is a 17.41 Hz, 0.5 analysis-px tone sampled at 60 Hz nominal, with 240 scheduled observations, 24% timing jitter, 12% missing observations and Gaussian noise of standard deviation 0.06 analysis-px. The original full holdout detected 29/40 and the independent diagnostic detected 28/40. Their failed detections split into model-support abstentions and two genuine sampling-gap abstentions each.

The failure was the residual covariance fit. It discarded intervals outside 90–110% of a nominal period, then applied a fixed negative-correlation gate to the small subset left. The hardened spectral path uses a stationary exact-time Ornstein–Uhlenbeck transition on irregular residuals. Its normalized transition over elapsed time (d) is (a=\rho^d), with conditional noise variance (sigma^2(1-a^2)). It profiles stationary (sigma^2) out of the Gaussian likelihood, includes every actual elapsed interval and tests innovations through lag one. The effectively regular sampling path keeps its signed discrete AR(1) fit. Its conditional Monte Carlo screen retains trend handling, the maximum across the discovery grid, the 0.01 nuisance allowance and the 0.05 significance cutoff. The five-period detection support gate is unchanged. No observations are synthesized.

| Evaluation | Checkpoint | Hardened |
|---|---|---|
| Original seeded holdout, 17.41 Hz cell | 29/40 | 38/40, with two timing abstentions |
| Independently reproduced diagnostic | 28/40 | 38/40, with two timing abstentions |
| Fresh blind holdout, 17.41 Hz cell | — | 40/40, Wilson 95% interval 91.2–100% |
| Fresh full matrix | — | 22/22 positive cells met target, 14/14 null cells met target and all 40 deliberate outages abstained |

The largest observed null detection rate was 7/200 on strongly colored regularly sampled noise. Its 95% Wilson interval was 1.7–7.0%. Across the tested irregular classes the maximum was 5/200, with a 95% Wilson interval of 1.1–5.7%. These are finite, model-conditional empirical checks. The three-point nuisance sensitivity calculation gives a practical envelope and does not establish a distribution-free false-alarm proof.

Run the production-calibration and unit entry points from the Sonophase root:

```sh
node --experimental-strip-types scripts/calibrate-statistics.mjs independent-diagnostic /tmp/sonophase-diagnostic.json
node --experimental-strip-types scripts/calibrate-statistics.mjs hardening-holdout /tmp/sonophase-fresh-holdout.json
node --experimental-strip-types scripts/calibrate-statistics.mjs hardening-uncertainty /tmp/sonophase-uncertainty.json
npm test -- test/statistics.test.ts
```

Predeclared seeds, exact source hashes, signed frequency errors and abstentions are recorded in `evidence/hardening-statistics-*.json`. Preserve the checkpoint reports under `evidence/statistics-*.json` as historical evidence.

## Historical interval limit at checkpoint 02f3e41

The earlier detection correction retained the conservative three-period support gate of `jointBootstrap`. In the fresh 17.41 Hz irregular pair, detection passed on 159/160 trials, but only 54/160 produced intervals. Frequency coverage was 48/54 when available and 48/160 overall. Phase coverage was 53/54 when available and 53/160 overall. In the irregular colored pair, both intervals covered 75/78 when available and 75/160 overall. The existing interval product must continue to withhold estimates outside its support.

The smallest complete reproducer is the `hardening-uncertainty` matrix above, rows `independent-reproduction-irregular-pair` and `irregular-colored-pair`. The owning code is `src/dsp/statistics/index.ts` with noise modeling in `src/dsp/spectral/index.ts`. An exact-time innovation bootstrap is a candidate next step. It should preserve irregular observation gaps, time-varying transition variances, the paired probes' contemporaneous covariance, frequency re-estimation and circular phase. Separate aperture and rolling-shutter uncertainty from statistical inference. Compare existing guarded bootstrap and proposed methods on preregistered white, colored, alternating, mixed-coupling and outage controls at new development and held-out seeds. Report both conditional and unconditional interval coverage. Preserve the primary detection acceptance results and strong gap abstentions, and require a dedicated mathematical/bootstrap specialist before expanding the interval support.


## Exact-time paired interval acceptance

The production irregular branch now uses one scalar continuous-time OU transition with a fitted stationary covariance across the observed probes. For elapsed intervals of `d` nominal median periods, the state coefficient is `rho^d` and the conditional innovation covariance is `(1 - rho^(2d)) * Sigma`. The initial draw has covariance `Sigma`. The sampling model estimates the covariance jointly, including its sign. Missing observations contribute only to the actual elapsed time between retained samples. Frequency and relative circular phase are re-estimated for each of 200 replicates. Systematic bounds remain separate. The regular branch retains the previous circular block bootstrap.

For irregular samples the interval method requires at least 72 observed points, the existing global 70% data fraction, at least 12 observations per elapsed-time quartile, a shortest period of 0.25 nominal periods and the existing five-period detection envelope. A four-period observed transition can be handled directly by the time-scaled innovation model. Genuine longer outages still abstain. Residual variance partition, autocorrelation, tail and paired residual cross-lag diagnostics preserve model abstention. A nearly singular covariance and an extrapolated boundary frequency also withhold intervals.

The paired analysis exposes `JointUncertainty.method` as `EXACT_TIME_OU` or `CIRCULAR_BLOCK` for available results. `noiseTimeCorrelation` is the dimensionless one-median-period fitted correlation for the OU branch. `UNSUPPORTED_TIMING` and `UNSUPPORTED_NOISE_MODEL` distinguish earlier interval abstentions without changing spectral detection. Read these fields from the scoped region analysis accessor or the raw ordered-pair result.

| Fresh matched condition | Checkpoint intervals | Exact-time intervals | Frequency covered | Phase covered |
|---|---:|---:|---:|---:|
| White 17.41 Hz with timing jitter and missing observations | 49/160 | 160/160 | 155/160 | 149/160 |
| Colored 13.83 Hz near the circular phase wrap | 72/160 | 160/160 | 151/160 | 147/160 |
| Correlated colored probes with unequal amplitudes and variances | 58/160 | 159/160 | 145/159 | 153/159 |
| Near-Nyquist pair with negatively correlated innovations | 97/160 | 160/160 | 150/160 | 151/160 |

The frequency and phase entries in the table are conditional on having an interval. Unconditional denominators were 160 in every cell. On the matched subset where both methods returned intervals, median frequency and phase width ratios ranged from 0.938 to 0.997. All three negative cells abstained on all 160 trials each, including when the branch was supplied directly to test the interval guard. A development white-noise cell had 42/47 phase coverage, just below its empirical threshold. The fitted method and width rules were frozen without adapting to that result. The fresh holdout passed the predeclared availability, coverage, width and abstention checks. [Preregistered plan](../../evidence/advanced-uncertainty-plan.json) · [Freeze record](../../evidence/advanced-uncertainty-freeze.json) · [Development data](../../evidence/advanced-uncertainty-development.json) · [Holdout data](../../evidence/advanced-uncertainty-holdout.json)

Run the matched experiment from the Sonophase root using the old engine for the comparator.

```sh
baseline=$(mktemp -d)
git archive 02f3e41 src/dsp/spectral src/dsp/statistics | tar -x -C "$baseline"
node --experimental-strip-types scripts/calibrate-advanced-uncertainty.mjs holdout /tmp/sonophase-interval-holdout.json "$baseline/src/dsp/statistics/index.ts"
npm test -- test/irregular-uncertainty.test.ts test/statistics.test.ts test/phase.test.ts
```

Finite simulated coverage applies to these tested timing and residual conditions. General colored, rough, nonstationary or time-lagged paired noise needs separate statistical and physical validation before extending the available result.
