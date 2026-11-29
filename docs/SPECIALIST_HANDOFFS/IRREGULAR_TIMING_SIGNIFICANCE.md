# Irregular timing significance sensitivity

The failing holdout cell combines a 17.41 Hz, 0.5 analysis-px tone, 60 Hz nominal sampling, 240 scheduled observations, 24% timestamp jitter, 12% missing observations and Gaussian noise with 0.06 analysis-px standard deviation. The frozen experiment detected 29 of 40 trials. Nine abstained on the fitted-noise assumptions and two on timestamp gaps. The 95% Wilson interval is 57.2% to 83.9%. The target was at least 90%.

Reproduce from the staged implementation checkout with:

```sh
node --experimental-strip-types scripts/calibrate-statistics.mjs holdout
```

The original held-out seed, production hashes and all cell outcomes are recorded in `evidence/statistics-holdout.json`. The implementation lives in `src/dsp/spectral/index.ts` and `tone.ts`. The failing cell exercises the irregular timing admissibility gates and the Gaussian AR(1) innovation diagnostics. Keep disclosure and abstention for invalid timing and unsuitable residual models. Use separately seeded development and holdout trials when testing a wider noise model or a different policy for gaps. Retain the maximum-statistic correction for candidate search and measure power and false acceptance over the full predeclared matrix. The release uses the frozen method and keeps raw traces when the frequency is withheld.
