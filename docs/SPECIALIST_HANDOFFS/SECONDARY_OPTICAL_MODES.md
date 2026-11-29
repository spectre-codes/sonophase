# Secondary optical modes

The production detector reports a calibrated maximum across an exact-time search. Its significant result applies to the strongest candidate. Other peaks are discovery evidence, including when a true secondary tone exists. Reusing the strongest-tone probability for secondary modes would invalidate the scientific claim.

Run `npm test -- test/statistics.test.ts` for discovery controls and `node --experimental-strip-types scripts/calibrate-statistics.mjs holdout` for the frozen significance matrix. Start with `src/dsp/spectral/index.ts` and `src/engine/analyze.ts`. Candidate selection, measurements and spatial render must consume the same per-mode validity.

A future implementation needs a nested multi-tone null that retains the established primary signal. Simulate nuisance noise without preserving an unverified secondary line. Repeat primary estimation and residual discovery on each replicate or justify an independent split. Include closely spaced true tones, pure-tone leakage, offsets, aperture, color-noise models, irregular PTS, and varying phase and amplitude. Preserve the current primary-tone pass rates and family-wise rejection targets on fresh seeds. Expose newly verified secondary modes to the existing bounded render and evidence API only after calibration.
