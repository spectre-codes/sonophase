# Owner-designed client integration

Status `OWNER_RESERVED_NOT_DESIGNED`.

```ts
import { SonophaseEngine, viewerTransform } from './src/index'

const engine = new SonophaseEngine()
const unsubscribe = engine.subscribe(event => {
  if (event.type === 'state') publishState(event.snapshot)
  if (event.type === 'progress') publishProgress(event.slot, event.stage, event.fraction)
})
const metadata = await engine.load('before', selectedFile)
const first = await engine.seekIndex('before', 0)
const summary = await engine.analyze('before', {
  window: { startIndex: 0, endIndex: Math.min(metadata.timeline.frames.length - 1, 299) },
  regions: [
    { id: 'A', role: 'probe', rect: { x: 0.16, y: 0.12, width: 0.44, height: 0.29 } }
  ]
})
const detail = engine.getAnalysis('before')
const frame = await engine.processedFrame('before', first.index, 4)
const saved = await engine.saveHistory('before')
const report = engine.exportEvidence('json')
unsubscribe()
engine.dispose()
```

The integration owns `publishState`, `publishProgress` and all display choices. The example explicitly limits its demonstration window and reports the actual analyzed timestamps. Let the user choose a window before measuring a longer clip.

## Media and coordinate contract

Use `loadSequence` for ordered images with explicit timestamp array or user-supplied period. The latter retains assumed timing provenance. A static image can be inspected and returns `STATIC_ONLY` on analysis. Rectangles in settings use fractions of the oriented source. `viewerTransform` maps viewport pan/zoom to the cropped oriented source and analysis axes. The render pipeline maps pixel centers internally. View zoom changes viewport coordinates. Motion gain controls inverse warp.

`metadata` contains source timing and codec capability observables. Use `seekIndex`, `seekTime`, or `step` for a decoded frame. The first and last frames have indices zero and frame count minus one. For playback, call `setPlayback` and advance `tick(slot, monotonicMilliseconds)`. Decode or request processed pixels for returned indices. The engine never generates intermediate frame observations. `linkedTime(relativeUs, afterOffsetUs)` applies a user alignment to the second take and returns null outside an interval.

`frame` returns source-sized sRGB RGBA. `processedFrame` preserves index and PTS, reports actual gain and mask, and returns identical pixels at 1×. A preview beyond the measured interval returns a reason and effective 1×. Use `exportVideo` with an explicit codec, inclusive indices, and `audio: 'preserve'` or `'silent'`. The returned Blob is downloadable through the owner's client. Release client-created object URLs after use. Save the sidecar with the export to retain relative and source timing, settings and gain.

## Data, states and lifecycle

- Subscribe for state snapshots and phase-specific progress. Use operation rejection and typed error codes for file or settings failures. Use scientific reason fields for withheld quantities. A new main job cancels an active one, and a new seek supersedes an earlier seek for that take.
- Use `getAnalysis` for typed plots or fields. Plot timestamps in µs and spectrum bins in Hz. Use per-observation validity, mask and `null` measurement. Separate nominal statistical intervals from rolling-shutter bounds. Use acquisition-time audio blocks for waveforms, with gaps visible and channels selectable.
- Retain the source handles in memory for the two active slots. Use `unload` to free the slot, and `dispose` to stop jobs and listeners. Public state and analysis snapshots are copies. Avoid retaining full field snapshots in component state when a summary is sufficient.
- Use `compare(regionId)` after analyzing independent takes. If supported, the result includes frequency difference and its nominal interval. `INCOMPARABLE` gives a reason.
- Use `listHistory`, `saveHistory`, `restore` and `deleteHistory`. A browser stores compact settings and measurements in IndexedDB. Reattach the matching media if required. Original bytes are owned separately from history.
- Use `assist('deterministic')` offline. To integrate a local provider, use `createNativeLocalProvider` and pass it to an `EvidenceAssistant`. Unsupported or isolated-context capability failures return deterministic fallback. To use authorized cloud configuration, construct the Firebase provider explicitly. Display the exact `previewCloud()` JSON and pass back the confirmed SHA-256 with `allow: true`. A validated suggestion remains a hypothesis or analytical question. Render it as text and keep numerical evidence from the engine.
- Use `exportEvidence` for JSON, CSV or Markdown. [The saved browser workflow](../evidence/browser-workflow.json) provides an actual typed payload and measured output.
