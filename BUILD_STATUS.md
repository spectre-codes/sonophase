# Sonophase build status

**29 November 2026.** The headless engine runs in this isolated repository. The owner reserves visual design. The archived test source is entirely generated or preserved research reference material.

| Workstream | Status | Evidence |
|---|---|---|
| W0 Contracts and build | Verified | Typecheck, build, built browser import and exact V3 reference hashes |
| W1 Media and inspection | Verified on selected Brave fixtures | PNG, JPEG, sequence, VP9/Opus, rotated H.264 B-frames/AAC, VFR and exact seeking |
| W2 Tracking and stabilization | Verified on production synthetic controls | Two-dimensional and aperture paths, occlusion, signed motion and anchor contamination |
| W3 Statistics and acoustics | Partial acceptance | Ten declared null classes and 15 core strong cells passed. One extra irregular-timing cell failed. Secondary candidate significance remains open. |
| W4 Field, rendering and encode | Verified in supported WebM browser runtime | Spatial and per-region association, source-color warp and masks, output re-decode and WebM audio preservation. MP4 AAC encoding was unavailable in Brave. |
| W5 AI and privacy | Contract and isolation verified | Deterministic output, structured validation, revision-bound consent and zero canary requests at the receiving server. Genuine native and Firebase inference remain external. |
| W6 Evidence and history | Verified | JSON/CSV/Markdown, trace/mask evidence, bounded IndexedDB records and matching content/timestamp restore |
| W7 Engine and worker lifecycle | Verified | Two-take comparison, cancellation, restart and five consecutive load/analyze/unload operations |
| W8 Verification and performance | Tests passed. Memory target open. | 53 unit tests, 11 Brave tests, five historical references, generated source/video round trips and measured workload distributions |

The sampled incremental browser-process PSS was about 677 MiB above the initial browser sample. That exceeds the provisional 450 MiB workload target. It includes browser and codec overhead. The recorded page heap and backing-store numbers describe a narrower scope. The benchmark reports three repeated trials per resolution and records the initial trial separately.

Verified the 54 extracted handoff manifest entries, 40 entries of the original corrected package, and 11 immutable reference copies. PhaseWitness retained its original HEAD and worktree status. See [requirements](docs/PRODUCT_REQUIREMENTS_TRACEABILITY.md), [open gates](docs/OPEN_GATES.md) and [evidence](docs/DEMONSTRATION_EVIDENCE.md).
