# Browser renderer memory

The provisional workbench target is 450 MiB incremental browser-process PSS on the comparable two-take, 240-frame benchmark.

## Root-cause diagnosis and verified fix

Chromium `disabled-by-default-memory-infra` tracing revealed that **497.18 MiB** out of ~622 MiB renderer PSS came from `discardable` shared memory (`338.59 MiB` in `cc/image_memory/at_raster`) allocated whenever `VideoSample.draw(OffscreenCanvas)` rendered decoded WebCodecs frames through Canvas2D.

1. **Direct coded pixel extraction (`src/media/pixels.ts`, `src/media/video.ts`)**: `openVideo` now extracts visible sRGB RGBA pixels directly via WebCodecs `VideoSample.copyTo(..., { format: 'RGBA', rect, colorSpace: 'srgb' })` into a single reusable typed-array scratch buffer per window/stream, performs dihedral orientation (`0°/90°/180°/270°`, `flipped`) and Rec.709 luma conversion/area-box downscaling in typed arrays, and falls back to `OffscreenCanvas` only if `copyTo` is unsupported.
2. **Reusable warm analysis worker & immediate buffer release (`src/workers/transport.ts`, `src/workers/analysis.worker.ts`)**: `AnalysisWorker` reuses one worker per engine (retiring immediately on abort or error), and the worker `finally` block releases consumed transferred `lumaPixels` and `audio` channel buffers via `ArrayBuffer.prototype.transfer(0)`.
3. **Export workspace reuse (`src/render/warp.ts`)**: `ExportWarpWorkspace` reuses output RGBA and `supportedMask` buffers across streaming video export frames while preserving caller-owned single-frame outputs.

## Matched Brave benchmark progression

| Stage / Checkpoint | Baseline PSS (KiB) | Peak PSS (KiB) | Incremental PSS (MiB) | Renderer Peak (KiB) | Baseline Median / p95 (ms) | Detail Median / p95 (ms) |
|---|---:|---:|---:|---:|---:|---:|
| Fresh baseline (`422b578`) | 231,128 | 897,795 | 651.0 | — | — | — |
| Hardened (`0.2.0`) | 229,732 | 839,574 | 595.5 | 619,859 | 1,738.7 / 1,886.2 | 2,580.9 / 2,831.9 |
| Hardening checkpoint (`02f3e41`) | 218,512 | 810,917 | 578.5 | 605,685 | 1,481.5 / 1,531.2 | 2,371.1 / 2,454.0 |
| Warm worker + `ExportWarpWorkspace` | 215,435 | 697,447 | 470.7 | 576,327 | 1,768.5 / 1,829.6 | 2,545.7 / 2,905.2 |
| **Final `0.3.0` (`VideoFrame.copyTo` + buffer release)** | **252,489** | **504,825** | **246.42** | **284,054** | **1,476.0 / 1,532.2** | **2,386.2 / 2,405.4** |

Post-dispose total PSS in the final run was `361,088 KiB` (`149,083 KiB` renderer, `5,597,300` bytes page heap, `20,655,199` bytes CDP backing storage). The 300-frame, 8-probe `1920 × 1080` VFR VP9/Opus export round-trip (`evidence/advanced-memory-current-long-vfr.json`) and Canvas2D orientation/downscale pixel-parity checks (`test/verification.browser.ts`, `test/media-pixels.test.ts`) all passed with `meanRgbDiff < 0.5` and `meanLumaDiff < 1.5`. [Matched current evidence](../../evidence/advanced-memory-current.json) · [Long VFR evidence](../../evidence/advanced-memory-current-long-vfr.json)

## Reproduction

```sh
SONOPHASE_CHROMIUM=/opt/brave.com/brave/brave PLAYWRIGHT_JSON_OUTPUT_FILE=/tmp/sonophase-memory.json npm run benchmark -- --reporter=json
node scripts/extract-advanced-memory-evidence.mjs current /tmp/sonophase-memory.json
```
