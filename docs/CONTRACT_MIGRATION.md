# Contract migration

`src/contracts.v3.ts` and `reference/contracts/` retain the corrected V3 bytes. New client code uses `sonophase.product.v1`, exported from `src/index.ts`. The original V3 interfaces remain reference types. This application has no existing V3 stored records and performs no automatic storage migration.

| Reference contract | Product seam |
|---|---|
| Media batch and admission | `MediaMetadata`, `Timeline`, `ColorFrame`, `NativeAudio`, and `MediaError`. Exact oriented frame retrieval is separate from typed decode or admission failure. |
| A/B/R probes | Stable normalized region IDs with up to eight probes and one static anchor. A/B remains supported for legacy inputs. |
| Analysis | `AnalysisSummary` provides the revision, source interval, settings, typed metrics and limitations. `SolvedAnalysis` exposes raw and corrected range-limited traces, field and masks, null test diagnostics, and audio. |
| Legacy Fourier surrogates | Exact-time, trend-adjusted maximum-statistic Monte Carlo under fitted residual AR(1) sensitivity. Secondary spectral maxima remain discovery evidence. |
| Comparison | `Comparison` records both revisions. Baseband frequency comparisons require distinct recordings, matching region IDs, compatible sample envelopes and available uncertainty. Phase changes use the same A/B projection and wrap-safe independent resampling when supported. |
| Magnified frame and events | `ProcessedFrame` preserves source RGBA, dimensions and PTS. Distinct state, seeking, frame-ready metadata, progress, error and cancellation events. |
| AI | `AiPreview` and single-use revision-bound consent. `AiResult` retains the validation status, requested route, actual source where confirmed, model, evidence IDs and structured claims. |
| Evidence and history | `sonophase.evidence.product.v1` JSON, CSV, and Markdown. History stores compact revision snapshots. Media bytes are supplied again and checked by content hash and presentation stamps. |

Trace offsets are oriented analysis pixels. Frequencies are Hz. Relative phase is degrees, wrapped around ±180°. Phase interval endpoints describe a continuous arc around the reported center and may cross the wrap boundary. Rolling shutter produces a separate systematic bound. Fields preserve exposure-observed vector phasors for actual-time rendering and return deskewed projected phase separately when calibration is valid.

## Engine 0.2 hardening

- The live TypeScript contract keeps the `sonophase.product.v1` discriminator. New summaries carry engine version `0.2.0`. Evidence writes use the `sonophase.evidence.product.v2` envelope. Legacy `v1` evidence retains its original schema and engine version when read. Use `parseEvidence` for bounded validation. Restoring a recording runs a new analysis revision.
- `phasePair` accepts ordered reference and target probe IDs. Omission retains the legacy A/B pair only when both named probes exist. Use `null` for no phase measurement. The pair is independent of spatial reveal. Reported phase is target minus reference with nominal and readout uncertainty kept separate.
- `compare(regionId)` now returns a descriptive difference unless the caller supplies an independent acquisition declaration. An inferential frequency verdict uses `compare(regionId, { acquisition: 'independent' })`. Phase also requires matching pair/candidate and a common oriented phase reference declaration. Read `phaseStatus` separately from the frequency outcome.
- Use `getAnalysisSummary`, `getCandidateCatalog`, `getRegionAnalysis`, `getAcousticSpectrum`, `getFieldInfo` and `getFieldTile` for targeted reads. The aggregate `getAnalysis` remains available to existing callers. Tile limits and revision ownership apply to the new reads.
- Use `exportCapabilities(slot)` before choosing container, codec, and audio policy. Runtime configuration decides which choices are available.
- Cloud previews use the versioned, anonymous `sonophase.assist.v2` payload. The exact JSON and its single-use SHA-256 confirmation remain the consent boundary.

## Advanced integration (Engine 0.3.0)

The `sonophase.product.v1` and `sonophase.evidence.product.v2` discriminators are retained across `0.2.0` and `0.3.0`. New summaries carry engine version `0.3.0`. Additive contract features include `AnalysisSettings.secondaryOpticalRegionId`, `AnalysisSummary.secondaryOptical`, `Metric.uncertaintyMethod` (`CIRCULAR_BLOCK | EXACT_TIME_OU | NESTED_JOINT`), `CandidateInfo.fieldEligible`, `EngineSnapshot.activeOperation` (with event `operationId`), `mediaInfo`, `getTimelinePage`, `frameAt`, `processedFrameAt`, `getRegionPlots`, `getFieldContours`, `waveform`, and `getAssistantAvailability`. `parseEvidence` strictly enforces `0.3.0` secondary-mode and `uncertaintyMethod` invariants while continuing to validate archived `0.1.0` and `0.2.0` records. [Frontend integration](FRONTEND_INTEGRATION_HANDOFF.md)
