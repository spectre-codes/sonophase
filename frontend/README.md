# Sonophase frontend integration

The browser-side TypeScript adapters connect the workstation to the frozen Sonophase 0.3.0 engine. The workstation is served at the root route. The engineering harness remains available at `/harness/`.

## Capability coverage

| Capability | Integration available | Workstation controls |
| --- | --- | --- |
| Media Import | Two recording slots, source metadata, average observation rate, source thumbnails, image and ordered sequence imports | media library, source preview, and drag-and-drop treatment |
| Precision Inspection | Observed frame timing, indexed and time-based seeks, frame stepping, rate-controlled playback, viewport-to-source selection, probe and anchor drafts | source monitor, timeline, transport, and probe controls |
| Motion Reveal | Source and warped frames at the same presentation timestamp, optional probe restriction, effective gain, support mask, and withholding reason | comparison geometry, amplification controls, and overlay treatment |
| Scientific Analysis | Revision-bound displacement, fitted response, spectra, relative phase, candidate and tracking status, bounded field tiles and masks | plots, phase and uncertainty readouts, and field layout |
| Acoustic Intelligence | Native-time waveform, display spectrogram, engine spectrum, association and conditional recovery status | audio panels, scales, and timeline links |
| Comparison | Shared relative clock, explicit second-take offset, paired observed frames, engine comparison and uncertainty | dual viewport, temporal alignment controls, and difference readouts |
| AI Intelligence & Evidence | Revision-bound citations, deterministic guidance, local capability routing, exact cloud payload preview and consent, evidence and video sidecar downloads | finding, citation, consent, and report interactions |

See the [reference mapping](workstation/REFERENCE_MAP.md) for the shared shell and visual review of each capability.

## Use the adapters

Import from `frontend/index.ts` in the workstation entry point. Use one `FrontendSession` per workstation and dispose it when the workstation closes. Keep source imports and unloads on the session so it can cancel stale previews and clear that take’s probe draft. The underlying engine exposes operation and progress events and revision-bound results.

- Pass a picker or dropped `File` to `importFile`. For sequences pass the explicitly ordered blobs and the corresponding timestamp array or frame period to `importSequence`. Keep the reported timing origin with every rate and PTS display. A static image has no frame rate.
- Keep thumbnail object URLs only while their corresponding elements are present. Drive `tick` with a monotonic clock and draw each returned frame with its paired timing. The adapter allows at most one preview decode in flight per take. Use a visible original frame from the session as the optional final argument to `reveal` to reuse it. The frozen engine performs the processed-frame decode.
- Use `viewportRegion` for a normalized selection on the visible source and `setProbe` to save the draft. Analyze an explicit window of at most 300 frames. Render completed graphs and results with the probe geometry from that analysis revision. Draft edits take effect on the next analysis.
- Render optical numbers with analysis-pixel or source-time units as supplied. Display validity masks and withholding reasons alongside plots. The audio spectrogram uses decoded native PCM for display. Relative phase, association, conditional recovery, and comparison are engine results. The spectrogram carries gap validity and dBFS units. Comparison is descriptive unless the acquisition and phase-reference declarations support inference.
- Use `evidenceView` to navigate measured claims by slot, revision, probe and interval. Underlying provider results supply the provenance shown with interpretations. The default session configures the isolated browser provider, whose availability remains runtime-dependent. Live cloud inference requires owner-provided Firebase authorization, App Check and explicit consent bound to the preview hash. Local browser model availability and live Firebase inference require separate runtime checks.
- Use `videoDownloads` to keep encoded media and its timing sidecar together. Consult the engine’s export capabilities before showing an enabled codec or audio option.

## Local verification

Run these commands from the Sonophase checkout.

```sh
npm run typecheck
npm run build
npm test
SONOPHASE_CHROMIUM=/opt/brave.com/brave/brave npm run browser
npm run dev -- --port 4173 --strictPort
```

Open the [workstation](http://127.0.0.1:4173/) for visual use and the [engineering harness](http://127.0.0.1:4173/harness/) for headless adapter verification. The Playwright tests use labeled synthetic data and encoded fixture recordings.
