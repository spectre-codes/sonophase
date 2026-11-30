# Sonophase technical architecture

Sonophase `0.3.0` is an origin-root browser workstation built on a frozen headless TypeScript optical-vibration engine. All seven capabilities share one recording session, decoded presentation-timestamp (PTS) clock, probe geometry, and revision-indexed analysis state. Media never leaves the browser unless the user explicitly inspects and approves a canonical, sanitized metric payload for cloud interpretation.

## Layer structure

1. **Frozen Scientific Engine (`src/`)** — Checkpoint `d3d091f46c766693344fd77c5af13828159deba4`
   - **Media & timing (`src/media/`):** Admits local video containers (via Mediabunny `1.66.5` + WebCodecs) and timed image sequences, extracts pixels via `VideoFrame.copyTo`, and preserves exact observed presentation timestamps (`decoded-pts`, `explicit-timestamps`, or `assumed-period`). Limits: 64 MiB per source, up to 1920 × 1080, 300 frames per analysis/export window, 2 active slots (`before`, `after`), 8 probes + 1 stabilization anchor, 30 s / 32 MiB native PCM window.
   - **DSP & statistics (`src/dsp/`, `src/engine/`):** Computes 2D inverse-compositional Lucas-Kanade sub-pixel tracking, stabilization, irregular-time spectral estimation with `EXACT_TIME_OU` resampling and nominal 95% intervals, guarded secondary optical modes (`fieldEligible: false`), paired-probe relative phase with separate rolling-shutter systematic bounds, and cross-take comparisons that withhold inferential claims when independent acquisition or axis orientation is unverified.
   - **Off-thread execution (`src/workers/`):** `analysis.worker.ts` isolates tracking, spectral analysis, and motion amplification from the main thread with immediate input buffer release and cancelable operation IDs.
   - **Rendering & export (`src/render/`, `src/export/`):** Generates phase-weighted amplified video frames bounded by tracking support (distinguishing requested vs. effective gain) and encodes audio-preserving or silent video alongside a `.sidecar.json` timing/measurement manifest.
   - **Evidence & persistence (`src/evidence/`, `src/history/`):** Enforces `sonophase.evidence.product.v2` schemas for JSON/CSV/Markdown evidence exports and stores analysis metadata/settings locally in IndexedDB.

2. **Frontend Adapter Layer (`frontend/`)**
   - `frontend/session.ts` wraps `SonophaseEngine` in `FrontendSession`, bounding concurrent preview decodes to at most one in flight per slot, managing object URLs for thumbnails, mapping viewport selections to normalized source coordinates (`viewportRegion`), and wiring `EvidenceAssistant(undefined, createNativeLocalProvider())` at startup.
   - `frontend/analysis.ts` and `frontend/analysis-spectrogram.ts` expose signed displacement, optical spectra, relative phase, support masks, spatial field tiles, and gap-preserving native PCM spectrograms in dBFS.
   - `frontend/evidence.ts` binds AI findings and deterministic guidance strictly to current analysis revisions, probe IDs, and time intervals (`evidenceView`), preventing stale or mismatched citations.

3. **Seven-Capability Workstation (`frontend/workstation/`)**
   - Unified three-pane dark workstation shell with inset dual-track filmstrip timeline (`main.ts`, `timeline.ts`, `monitors.ts`, `inspector.ts`, `visual-media.ts`, `science.ts`, `evidence-screen.ts`).
   - Capabilities share live selection across **Media Import**, **Precision Inspection**, **Motion Reveal**, **Scientific Analysis**, **Acoustic Intelligence**, **Comparison**, and **AI Intelligence & Evidence**.

4. **Hybrid AI & Consent Boundaries (`src/ai/`)**
   - **Deterministic (`src/ai/assistant.ts`, `src/ai/guidance.ts`):** Always available offline; emits metric-grounded templates and deterministic analytical guidance without network calls.
   - **On-device (`src/ai/local.ts`):** `createNativeLocalProvider()` launches `LanguageModel` inside a sandboxed `srcdoc` iframe with `LOCAL_PROMPT_CSP` (`default-src 'none'; connect-src 'none' ...`), enforcing zero network egress and returning `on_device` provenance only when the browser exposes an available model and returns schema-valid structured claims.
   - **Cloud (`src/ai/firebase.ts`):** `createFirebaseCloudProvider()` is explicit opt-in via the official Firebase AI Logic SDK (`firebase/ai` `getAI`, `getGenerativeModel`, `GoogleAIBackend`, `InferenceMode.ONLY_IN_CLOUD`, structured `Schema`) paired with `firebase/app-check` limited-use tokens and a caller authorization check. `EvidenceAssistant` requires single-use user consent bound to the SHA-256 digest of a canonical ≤ 1,536-byte numeric/quality JSON payload; raw video frames, filenames, notes, and paths are rejected before transport.

## Build outputs (`dist/`)

Vite (`vite.config.ts`) and `tsc -p tsconfig.build.json` emit origin-root artifacts:
- `dist/index.html` and `dist/workstation.js` (workstation entry)
- `dist/harness/index.html` (engineering verification harness)
- `dist/engine.js` and `dist/types/` (importable library entry and `.d.ts` declarations)
- `dist/assets/` (hashed JS bundles, CSS, worker chunk, and bundled simulated `.webm` demo clips)
