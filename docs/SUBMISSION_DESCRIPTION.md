# SONOPHASE — Submission Description

**SONOPHASE** is a browser-local optical vibration inspection and metrology workstation built around the frozen **Sonophase 0.3.0** TypeScript engine. Rather than sending raw video to remote servers or wrapping generic LLM prose around unverified charts, SONOPHASE performs presentation-timestamp-exact decoding, sub-pixel displacement tracking, spectral and relative-phase uncertainty quantification, acoustic correlation checks, and motion amplification directly inside the browser.

## Seven Integrated Capabilities

1. **Media Import** — Local container ingestion (WebM/MP4 via Mediabunny and WebCodecs) and timestamped image sequences with resolution, frame count, timing-origin provenance, and audio-stream detection.
2. **Precision Inspection** — PTS-exact frame stepping, synchronized timeline scrubbing, zoom/pan viewport tools, up to 8 normalized tracking probes, and a stabilization anchor.
3. **Motion Reveal** — Side-by-side synchronized original and phase-amplified monitors that cap effective magnification by local tracking support and separate requested gain from effective gain.
4. **Scientific Analysis** — Optical displacement time series (in explicit analysis pixels), spectral magnitude plots, relative phase with nominal 95% intervals (`EXACT_TIME_OU` irregular-time resampling), separate rolling-shutter systematic bounds, guarded secondary optical mode detection, and reference-aligned spatial field overlays.
5. **Acoustic Intelligence** — Native-time PCM waveform and dBFS spectrogram with gap validity, conditional optical-acoustic frequency recovery, and strict withholding of unsupported coherence claims.
6. **Comparison** — Linked two-take playback with explicit millisecond alignment offsets, a contrast-enhanced pixel-difference diagnostic, and descriptive vs. inferential comparison gating based on declared acquisition assumptions.
7. **AI Intelligence & Evidence** — Revision-bound metric citations, reproducible JSON/CSV/Markdown evidence exports, audio-preserving WebM + `.sidecar.json` video exports, offline deterministic guidance, and dual Hybrid AI boundaries (network-denied `srcdoc` iframe for Chrome's `LanguageModel` API and opt-in Firebase AI Logic with App Check + single-use SHA-256 payload consent).

## Sample Observations and Honest Verification Scope

The built-in **Load sample session** loads a reproducible simulated 640 × 360 mechanical specimen pair (120 decoded-PTS frames per take) with synthesized 48 kHz audio. In verified browser-engine runs on this fixture, Probe A measures ~8.271 Hz (Take A) and ~11.429 Hz (Take B), with A-to-B relative phase ~40.98° (nominal 95% interval ~39.89°–42.06°, separate rolling-shutter systematic bound ±27.65°) and a conditional stationary-tone acoustic match.

All deterministic engine calculations, adapters, and production preview routes are verified locally. Live Chrome on-device inference and live Firebase AI Logic cloud inference remain explicitly marked unverified until executed in an eligible hardware/Chrome profile and an owner-authorized Firebase project with App Check and authentication.
