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

## Focused follow-up for an interval specialist

The detection correction leaves the conservative three-period support gate of `jointBootstrap` intact. In the fresh 17.41 Hz irregular pair, detection passed on 159/160 trials, but only 54/160 produced intervals. Frequency coverage was 48/54 when available and 48/160 overall. Phase coverage was 53/54 when available and 53/160 overall. In the irregular colored pair, both intervals covered 75/78 when available and 75/160 overall. The existing interval product must continue to withhold estimates outside its support.

The smallest complete reproducer is the `hardening-uncertainty` matrix above, rows `independent-reproduction-irregular-pair` and `irregular-colored-pair`. The owning code is `src/dsp/statistics/index.ts` with noise modeling in `src/dsp/spectral/index.ts`. An exact-time innovation bootstrap is a candidate next step. It should preserve irregular observation gaps, time-varying transition variances, the paired probes' contemporaneous covariance, frequency re-estimation and circular phase. Separate aperture and rolling-shutter uncertainty from statistical inference. Compare existing guarded bootstrap and proposed methods on preregistered white, colored, alternating, mixed-coupling and outage controls at new development and held-out seeds. Report both conditional and unconditional interval coverage. Preserve the primary detection acceptance results and strong gap abstentions, and require a dedicated mathematical/bootstrap specialist before expanding the interval support.
