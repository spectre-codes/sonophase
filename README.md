# Sonophase

Sonophase is a browser-local TypeScript engine for inspecting recordings, measuring image-plane motion and producing amplified video at observed presentation times. The visual product interface is owner-reserved. The HTML page included here is an unstyled engineering harness.

## Run locally

Use Node.js 22, npm and a browser with WebCodecs and OffscreenCanvas. Chromium-family Playwright tests can use an installed executable. FFmpeg is needed to regenerate encoded test fixtures and rerun the historical container reference.

```sh
npm ci
npm run typecheck
npm run build
npm test
npx playwright install chromium
npm run browser
```

With Brave already installed, run `SONOPHASE_CHROMIUM=/opt/brave.com/brave/brave npm run browser`. The browser runtime and available codecs determine admission and export support. For the loopback engineering harness, run `npm run dev -- --port 4173 --strictPort` and visit <http://127.0.0.1:4173/harness/>.

The owner-designed client imports `SonophaseEngine` from `src/index.ts` or the build's `dist/engine.js`, with declarations in `dist/types/`. Integration examples and the contract migration are below.

- [Engine 0.2 hardening and verification](docs/ENGINE_HARDENING_REPORT.md)
- [Frontend integration](docs/FRONTEND_INTEGRATION_HANDOFF.md)
- [Requirements and test mapping](docs/PRODUCT_REQUIREMENTS_TRACEABILITY.md)
- [Contract migration](docs/CONTRACT_MIGRATION.md)
- [Demonstration and verification evidence](docs/DEMONSTRATION_EVIDENCE.md)
- [Open gates](docs/OPEN_GATES.md)
- [Dependencies and licenses](docs/DEPENDENCIES_AND_LICENSES.md)

Browser fixtures are generated signals encoded as actual media. Sonophase reports image-plane motion in analysis pixels. Physical metrology and live provider validation have separate acceptance gates.
