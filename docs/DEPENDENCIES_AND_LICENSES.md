# Dependencies and licenses

Original Sonophase application and test code is under Apache-2.0. The copied V3 contract files and historical reference test sources retain their handoff bytes and provenance. No PhaseWitness application source was ported. Test videos are generated from mathematical textures or FFmpeg test patterns and tones. No third-party recordings are bundled.

| Component | Pinned version | Usage and license notes |
|---|---|---|
| Mediabunny | 1.66.5 | Unmodified MPL-2.0 browser container demux and mux with runtime WebCodecs. Keep upstream notices and source availability obligations when distributing a bundled build. |
| Firebase JS SDK | 13.4.0 | Optional official AI Logic cloud adapter. The installed `@firebase/ai` is 3.1.0. Apache-2.0 upstream. |
| TypeScript | 5.9.3 | Type checking and declarations. Apache-2.0 upstream. |
| Vite and Vitest | 7.3.8 and 4.1.0 | Build and tests. MIT upstream. |
| Playwright Test | 1.65.1 | Browser automation. Apache-2.0 upstream. |

`package-lock.json` pins the installed dependency graph. Project-only npm configuration disables auto-installation of optional peer trees after npm 10.9.9 failed with an internal `edgesOut` error. FFmpeg and browser executables are verification tools, supplied separately. The test generator's tagged x264-enabled FFmpeg package was used only to produce a fixture with observed B-frames.

Verified the official SDK package's `getAI`, `getGenerativeModel`, `GoogleAIBackend`, `Schema`, `InferenceMode.ONLY_IN_CLOUD` and lowercase provenance values on 29 November 2026. Project/model access is runtime-specific. Use an owner-configured Firebase project, App Check, auth and usage limits for live evaluation. The built-in browser prompt API is an isolated native route and has independent provenance. [Firebase hybrid API](https://firebase.google.com/docs/ai-logic/hybrid-on-device-inference) · [Firebase model availability](https://firebase.google.com/docs/ai-logic/models) · [Mediabunny](https://mediabunny.dev/)
