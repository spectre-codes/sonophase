# Sonophase build status

**30 November 2026.** Headless engine 0.3.0 continues and completes the hardened `02f3e41` checkpoint. Visual UI/UX is owner-reserved.

| Workstream | State |
|---|---|
| Ordered phase pairs, comparison provenance and bounded frontend contract | Verified with exact-PTS frame queries, paginated timelines, aligned region plots, gap-preserving native waveforms, contours/directions, durable operation IDs, and availability queries. |
| Irregular-time spectral significance & uncertainty | Verified on predeclared holdouts: primary detection 40/40 on 17.41 Hz irregular cell; `EXACT_TIME_OU` paired intervals 159–160/160 availability with 91.2–96.9% conditional frequency/phase coverage and 160/160 negative/outage abstentions. |
| Secondary optical modes | Verified on predeclared 23-cell holdout (`80/80` accurate detections and `91.25–95.0%` joint coverage on positive cells; `<= 2.5%` false promotions on 19 controls), integrated with `secondaryOpticalRegionId`, `NESTED_JOINT` metrics, candidate catalog (`fieldEligible: false`), and strict `validate.ts` guards. |
| Memory and export | Direct `VideoFrame.copyTo` pixel extraction (`src/media/pixels.ts`), warm `AnalysisWorker` with immediate input buffer release, and `ExportWarpWorkspace` reduced matched incremental browser-process PSS from 578.5 MiB (`02f3e41`) to **246.42 MiB** (below the 450 MiB provisional budget). 300-frame 1080p VFR VP9/Opus export and Canvas2D parity passed. |
| Evidence, history and AI | Strict `sonophase.evidence.product.v2` validators cover `0.2.0`, `0.3.0`, `uncertaintyMethod`, and `secondaryOptical`. Live native Nano and Firebase cloud inference remain external gates. |
| Physical accuracy | External gate. Generated and encoded controls supply functional and numerical evidence. |

Final verification passed typecheck, production build, built-module smoke test, **128/128 unit tests** (12 files), **18/18 Brave browser tests**, all **5 preserved scientific reference experiments**, primary/uncertainty/secondary holdouts, and measured **246.42 MiB** incremental PSS.

See [hardening report](docs/ENGINE_HARDENING_REPORT.md), [open gates](docs/OPEN_GATES.md), and [owner integration handoff](docs/FRONTEND_INTEGRATION_HANDOFF.md). Earlier evidence and the original source archive are preserved.
