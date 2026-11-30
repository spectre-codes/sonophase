# Sonophase

> **Live Deployed Workstation:** <https://sonophase-app-add4d.web.app>  
> **Source Repository:** <https://github.com/spectre-codes/sonophase>  
> **Verified Live Cloud AI:** Firebase AI Logic (`gemini-3.1-flash-lite`) + Google Cloud Fraud Defense (reCAPTCHA Enterprise) App Check + Anonymous Auth + single-use SHA-256 payload consent (`VALIDATED · firebase · in_cloud`).

Sonophase is a browser-local optical vibration analysis workstation for inspecting recordings, measuring image-plane motion, analyzing audio alongside optical signals, comparing takes, and exporting reproducible evidence at observed presentation times. The workstation and the engineering harness run on the same frozen Sonophase 0.3.0 engine.

## Prerequisites and dependencies

- **Node.js 22.12+** and **npm** (lockfile-pinned dependencies in `package-lock.json`; `.npmrc` keeps optional peer auto-install disabled).
- **Chromium-family browser** with **WebCodecs** (`VideoDecoder` / `VideoEncoder` / `AudioDecoder`) and **OffscreenCanvas**. Playwright tests run against Playwright Chromium or an existing Brave executable.
- **FFmpeg** (verification tool, optional at runtime) to regenerate encoded test fixtures or rerun historical container checks.
- **Python 3 with NumPy and Pillow** (optional) only for the simulated specimen generator scripts under `scripts/`.
- Runtime packages: `mediabunny` (`1.66.5`, MPL-2.0) and `firebase` (`13.4.0`, Apache-2.0). See [Dependencies and licenses](docs/DEPENDENCIES_AND_LICENSES.md).

## Run locally

```sh
npm ci
npm run dev -- --port 4173 --strictPort
```

Open <http://127.0.0.1:4173/>. Use **Import media** for local recordings or image sequences, or click **Load sample session** for the 640 × 360 simulated mechanical specimen pair with synthesized 48 kHz audio. Original small recordings remain accessible via **Load calibration fixtures** in the media pool. The engineering harness is served at <http://127.0.0.1:4173/harness/>.

## Build, test, and production preview

```sh
npm run typecheck
npm run build
npm test
npx playwright install chromium
npm run browser
```

When Brave is already installed locally, run the browser suite without downloading a separate Chromium build:

```sh
SONOPHASE_CHROMIUM=/opt/brave.com/brave/brave npm run browser
```

Preview the compiled `dist/` bundle locally at origin root:

```sh
npm exec vite -- preview --host 127.0.0.1 --port 4181 --strictPort
```

Open <http://127.0.0.1:4181/>. See [Production deployment](docs/DEPLOYMENT.md) for Hosting template headers, HTTPS/secure-context requirements, and remote deployment gates.

## Engine integration

The workstation imports `SonophaseEngine` from `src/index.ts` (or the compiled `dist/engine.js` with TypeScript declarations in `dist/types/`).

- [Final continuation handoff](FINAL_HANDOFF.md)
- [Technical architecture](docs/ARCHITECTURE.md)
- [Production deployment](docs/DEPLOYMENT.md)
- [Three-minute demonstration script](docs/DEMO_SCRIPT.md)
- [Submission description](docs/SUBMISSION_DESCRIPTION.md)
- [Hybrid AI validation](docs/HYBRID_AI_VALIDATION.md)
- [Safe Firebase setup guide](docs/FIREBASE_SAFE_SETUP_GUIDE.md)
- [Redacted secret scan](docs/SECRET_SCAN.md)
- [Workstation screens and reference mapping](frontend/workstation/REFERENCE_MAP.md)
- [Workstation integration notes](frontend/README.md)
- [Engine 0.3 hardening and verification](docs/ENGINE_HARDENING_REPORT.md)
- [Frontend integration](docs/FRONTEND_INTEGRATION_HANDOFF.md)
- [Requirements and test mapping](docs/PRODUCT_REQUIREMENTS_TRACEABILITY.md)
- [Contract migration](docs/CONTRACT_MIGRATION.md)
- [Demonstration and verification evidence](docs/DEMONSTRATION_EVIDENCE.md)
- [Open gates](docs/OPEN_GATES.md)
- [Dependencies and licenses](docs/DEPENDENCIES_AND_LICENSES.md)

## Scientific and AI boundaries

- Built-in demo and calibration clips are generated simulated signals encoded as real media files; physical camera metrology and real-world calibration remain separate external gates.
- Measured optical displacement is reported in **analysis pixels** unless external calibration is supplied; visual magnification is strictly separated from measured displacement and bounded by tracking support.
- The **AI Intelligence & Evidence** workspace generates deterministic grounded summaries offline and surfaces actual provider state honestly: Chrome on-device `LanguageModel` availability is hardware- and browser-gated, and Firebase AI Logic cloud review remains disabled until an owner-configured project, App Check, authentication, and model are connected with explicit per-payload SHA-256 consent.
