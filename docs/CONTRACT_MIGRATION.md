# Contract migration

`src/contracts.v3.ts` and `reference/contracts/` retain the corrected V3 bytes. New client code uses `sonophase.product.v1`, exported from `src/index.ts`. The original V3 interfaces remain reference types. This application has no existing V3 stored records and performs no automatic storage migration.

| Reference contract | Product seam |
|---|---|
| Media batch and admission | `MediaMetadata`, `Timeline`, `ColorFrame`, `NativeAudio`, and `MediaError`. Exact oriented frame retrieval is separate from typed decode or admission failure. |
| A/B/R probes | Stable normalized region IDs with up to eight probes and one static anchor. A/B remains the inter-probe phase pair. |
| Analysis | `AnalysisSummary` provides the revision, source interval, settings, typed metrics and limitations. `SolvedAnalysis` exposes raw and corrected range-limited traces, field and masks, null test diagnostics, and audio. |
| Legacy Fourier surrogates | Exact-time, trend-adjusted maximum-statistic Monte Carlo under fitted residual AR(1) sensitivity. Secondary spectral maxima remain discovery evidence. |
| Comparison | `Comparison` records both revisions. Baseband frequency comparisons require distinct recordings, matching region IDs, compatible sample envelopes and available uncertainty. Phase changes use the same A/B projection and wrap-safe independent resampling when supported. |
| Magnified frame and events | `ProcessedFrame` preserves source RGBA, dimensions and PTS. Distinct state, seeking, frame-ready metadata, progress, error and cancellation events. |
| AI | `AiPreview` and single-use revision-bound consent. `AiResult` retains the validation status, requested route, actual source where confirmed, model, evidence IDs and structured claims. |
| Evidence and history | `sonophase.evidence.product.v1` JSON, CSV, and Markdown. History stores compact revision snapshots. Media bytes are supplied again and checked by content hash and presentation stamps. |

Trace offsets are oriented analysis pixels. Frequencies are Hz. Relative phase is degrees, wrapped around ±180°. A/B interval endpoints describe a continuous arc around the reported center and may cross the wrap boundary. Rolling shutter produces a separate systematic bound. Fields preserve exposure-observed vector phasors for actual-time rendering and return deskewed projected phase separately when calibration is valid.
