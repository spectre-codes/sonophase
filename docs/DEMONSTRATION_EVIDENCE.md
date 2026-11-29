# Demonstration evidence

The browser workflow imports two generated VP9 recordings and estimates the dominant motion frequency from decoded pixels. It then seeks and plays at half speed, reveals within a measured region, encodes ten frames, re-decodes their timestamps, compares the two takes, exports evidence, and restores the first take from IndexedDB using its original Blob. The original hash remains unchanged.

- [Two-take workflow and actual values](../evidence/browser-workflow.json)
- [Rotated MP4 decoded timing](../evidence/browser-decoded-av-rotated-mp4.json)
- [VFR WebM decoded timing](../evidence/browser-decoded-vfr-vp9-opus-webm.json)
- [Statistical holdout](../evidence/statistics-holdout.json) and [nominal interval coverage](../evidence/statistics-uncertainty.json)
- [Browser production benchmark](../evidence/production-benchmark.json)
- [Pre-transmission network isolation audit](../evidence/browser-transport-audit.json)

C4 regressions use generated sources with real VP9/Opus and H.264/AAC encoding. The independent FFmpeg references distinguish decoded presentation time from container packet order. The audio path retains channel choice and presentation timing and measures narrowband association. Shared excitation can produce that association. The workflow has no independent physical reference and no live model inference.

Reproduce with the commands in [README](../README.md). To regenerate the test inputs, run `node scripts/generate-engine-fixtures.mjs` and `SONOPHASE_X264_FFMPEG=/path/to/ffmpeg-with-x264 bash scripts/verification-fixtures.sh`. To rerun timing only, run `npm run benchmark` with the same browser. To rerun the preserved references, use `npm run references` with Python and NumPy, plus the FFmpeg build described in the dependency notes.

The fixture workflow measured 8.271 Hz and 11.428 Hz, with a 3.157 Hz estimated shift. The saved amplified VP9 file contains ten re-decoded frames at 160 × 96. Its settings and presentation timestamps are in the workflow sidecar. [Source fixture](../test/fixtures/engine/before.webm) · [Amplified export](../evidence/sonophase-amplified.webm)

In the final benchmark, the repeated complete workflow took a median 1.58 s at 320 × 180 and 2.38 s at 480 × 270, with 240 analysis frames in the first take. Three repeats per size make the nearest-rank p95 the largest measured repeat. Incremental browser-process PSS reached about 677 MiB above the initial browser sample. The 450 MiB provisional target remains open. [Benchmark](../evidence/production-benchmark.json)


## Engine 0.2 sample

The hardening workflow selects an ordered pair of arbitrary probe IDs with a separate render region. The source clips are generated fixtures. The new export binds the amplified frames to the measured field candidate, source PTS and analysis revision. The report includes the frequency comparison and the reason for withholding a cross-take phase difference. [Source fixture](../test/fixtures/engine/before.webm) · [Amplified WebM](../evidence/hardening-sonophase-amplified.webm) · [Validated evidence JSON](../evidence/hardening-sample-evidence.json) · [Browser workflow](../evidence/hardening-browser-workflow.json)

## Engine 0.3 advanced completion

Engine 0.3 adds `EXACT_TIME_OU` irregular paired intervals, guarded two-line secondary optical frequency assessment with strict `sonophase.evidence.product.v2` validation, bounded inspection/plot/waveform endpoints, reusable worker buffer release, and direct `VideoFrame.copyTo` pixel extraction. Matched incremental browser-process PSS fell to **246.42 MiB** (baseline repeat median 1.48 s, detail repeat median 2.39 s). [Matched memory benchmark](../evidence/advanced-memory-current.json) · [Long 1080p VFR round-trip](../evidence/advanced-memory-current-long-vfr.json) · [Bounded API audit](../evidence/advanced-browser-integration-api.json) · [Irregular uncertainty holdout](../evidence/advanced-uncertainty-holdout.json) · [Secondary holdout](../evidence/advanced-secondary-holdout.json) · [Amplified WebM](../evidence/advanced-sonophase-amplified.webm) · [Validated evidence JSON](../evidence/advanced-sample-evidence.json)
