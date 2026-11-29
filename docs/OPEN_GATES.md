# Open gates

| Gate | State | Evidence needed to close |
|---|---|---|
| Physical recording and calibrated accuracy | External | Lawful, passively collected real-camera clips plus synchronized independent displacement or frequency/phase reference. Record the camera setup and positive and negative controls. |
| Browser coverage | Verified for listed Brave fixtures | Verify additional browsers, audio codecs, longer timestamp windows, device memory and encoded timeline precision as those environments become available. |
| Browser memory budget | Partial | Matched 240-frame incremental browser PSS fell from 651.0 to 595.5 MiB. The renderer accounts for most remaining memory. See the [memory handoff](SPECIALIST_HANDOFFS/BROWSER_MEMORY.md). |
| MP4 AAC-preserving export | Runtime-gated | This Brave runtime decodes AAC and does not provide a compatible AAC encoder. VP9/Opus audio-preserving export passed. |
| Native on-device model | External | An eligible browser with available isolated-context LanguageModel. Capture its actual validated response and receiver-observed network audit. The tested browser transport used a deliberately hostile test double. |
| Authorized cloud model | External | Owner-provided eligible Firebase project, approved model, App Check and authentication with project quotas. Capture a real response with the SDK's verified in-cloud source and its accepted evidence IDs. |
| Secondary optical modes | Partial | Production currently exposes secondary discovery peaks. A multiple-tone candidate-specific calibrated significance procedure must precede independent measurement/reveal of secondary peaks in the same region. See the [focused handoff](SPECIALIST_HANDOFFS/SECONDARY_OPTICAL_MODES.md). |
| Irregular-timing detection | Verified on the predeclared controls | Historical-seed detection rose from 29/40 to 38/40. The fresh irregular holdout detected 40/40 and all other applicable cells met their observed targets. |
| Irregular-timing nominal intervals | Partial | Existing bootstrap support produced intervals in 54/160 fresh irregular pairs. Use the [interval handoff](SPECIALIST_HANDOFFS/IRREGULAR_TIMING_SIGNIFICANCE.md) to reproduce conditional and unconditional coverage. |
| Acquisition settings | External | Independently known exposure and calibration are required for conditional deconvolution or physical interpretation. Sensor and scene ambiguities persist even with a working browser. |
| Owner UI/UX | Owner-reserved | Integrate the owner-approved design with the product contract. |
| Publication and competition | Outside assignment | Separate owner decision and applicable eligibility and publication review. |

Current media limits include 64 MiB per admitted source, visible dimensions within 1920 × 1080 in either orientation, 300 frames per analyzed or exported window, two active sources, eight probes plus one anchor, and a 30-second or 32 MiB native PCM window. Mediabunny's pinned decoder sink limits queue submission to four pending entries. Its browser-internal decoder surfaces are covered only indirectly by sampled memory. Video encoder availability and timestamp quantization vary by format. The WebM verification allows an observed 1 ms muxing tolerance while retaining exact source PTS in the sidecar.
