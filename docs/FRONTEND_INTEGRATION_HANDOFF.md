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
- Use `compare(regionId, { acquisition: 'independent' })` when the recording provenance supports that declaration. If supported, the result includes frequency difference and its nominal interval. `INCOMPARABLE` gives a reason.
- Use `listHistory`, `saveHistory`, `restore` and `deleteHistory`. A browser stores compact settings and measurements in IndexedDB. Reattach the matching media if required. Original bytes are owned separately from history.
- Use `assist('deterministic')` offline. To integrate a local provider, use `createNativeLocalProvider` and pass it to an `EvidenceAssistant`. Unsupported or isolated-context capability failures return deterministic fallback. To use authorized cloud configuration, construct the Firebase provider explicitly. Display the exact `previewCloud()` JSON and pass back the confirmed SHA-256 with `allow: true`. A validated suggestion remains a hypothesis or analytical question. Render it as text and keep numerical evidence from the engine.
- Use `exportEvidence` for JSON, CSV or Markdown. [The saved browser workflow](../evidence/browser-workflow.json) provides an actual typed payload and measured output.

## Phase, candidates and revision-bound inspection

Pass `phasePair: { referenceRegionId, targetRegionId, mode }` when analyzing. IDs refer to probes. The default mode is `optical-baseband`. The conditional audio mode requires a supported match for both probes. The summary returns the ordered pair, status, reason, shared axis, candidate IDs and readout metadata. Phase is target minus reference in degrees. Read its circular interval and systematic bound independently. Use `phasePair: null` to disable phase. Omission selects A/B for older integrations that define both IDs.

Use `getCandidateCatalog(slot, revision)` to obtain each candidate's support status and stable ID for that revision. Select a measured or conditional candidate by passing its ID as `spatialCandidateId` on the next analysis. Discovery-only peaks are inspectable. Only supported candidates can produce a field. `getFieldInfo` supplies candidate identity, PTS reference, size, render coverage and reason. `getFieldTile` reads a row-major rectangle of up to 128 × 128 samples in analysis coordinates. Values are copied for caller ownership. Use the validity mask alongside numeric layers. A stale revision raises `STALE_ANALYSIS_REVISION`. `getRegionAnalysis` and `getAcousticSpectrum` return copies of just those data. `getFrameTiming(slot,index)` reads one presentation record without cloning the timeline.

A comparison without an acquisition declaration is descriptive. Declare independent acquisition only when the recording provenance supports it. To compare relative phase, also declare a common oriented reference and use a matching ordered pair. Inspect `phaseStatus` separately. A readout bound can suppress the numerical phase difference while a frequency shift remains available.

`tick` expects a finite, nondecreasing millisecond clock within a playback run. Seeking or starting a new rate establishes a new clock. `exportCapabilities` returns separate support states for silent and audio-preserving exports across VP8, VP9 and AVC. Source observation and codec timing stay in the video sidecar.

## Bounded inspection and operation state

```ts
import { SonophaseEngine, type FrameQueryPolicy, type RegionPlots, type WaveformResult } from './src/index'

const engine = new SonophaseEngine()
const metadata = await engine.load('before', sourceFile)
const media = engine.mediaInfo('before')
const frames = engine.getTimelinePage('before', 0, 50)
const ptsUs = frames[0].ptsUs
const original = await engine.frameAt('before', ptsUs)
const revealed = await engine.processedFrameAt('before', ptsUs, 2, { policy: 'exact' })
const capability = engine.getAssistantAvailability()
```

- `mediaInfo` omits the bulk timeline. `getTimelinePage` copies at most 512 records. `frameAt` and `processedFrameAt` default to an exact presentation timestamp. A missing exact frame returns `null`. Optional nearest, before and after policies use source presentation order. These queries leave the playback cursor unchanged.
- Read `getSnapshot().activeOperation` when attaching to a running import, analysis or video export. Match `operationId` on progress, completion, cancellation and error events. The existing `cancelActiveJob()` cancels that work. `seekIndex` still supersedes an older seek on its slot.
- `getRegionPlots(slot, revision, regionId, candidateId?)` copies observed displacement, validity, fitted projected displacement and spectrum. Fit elements have the same ordering as `timestampsUs` and use NaN where the observation was invalid. A discovery-only candidate has no fitted curve in this endpoint. The amplitude fit is in analysis pixels. Frequency bins are in Hz and use fraction of detrended variance.
- `getFieldTile` also exposes `directionX`, `directionY` and `coherenceThresholds`. The direction components form a signed unit vector when valid. `getFieldContours(slot, revision)` returns supported nodal contours in normalized field coordinates, an empty array when a field has no contours, and `null` when there is no field.
- `await engine.waveform(slot, { startUs, endUs, channel, bins }, signal)` returns up to 4,096 half-open native-time bins. Use counts, minimum, maximum and RMS. Empty bins have `count: 0` and null amplitude. A sampled silent interval contains zeros. Absent tracks, unsupported audio and an interval with no samples have distinct statuses. The audio decode limit remains 30 seconds and 32 MiB.
- `getAssistantAvailability()` reports configuration and whether runtime checks or authorization and consent are required. Read actual inference status and provenance from `assist()`. The availability query performs no provider call.
- Ordinary frame and plot results belong to their caller. Call `unload` to free a slot and `dispose` to cancel engine work and release the analysis worker. Avoid holding old revision data after a new state arrives.

## Secondary optical modes and uncertainty metadata

- Pass `secondaryOpticalRegionId` in `AnalysisSettings` to run the guarded two-line optical check (`src/engine/secondary.ts`) on a probe. Inspect `summary.secondaryOptical` (`SecondaryOpticalSummary`) for `status` (`SUPPORTED` | `DISCOVERY_ONLY`), `reason`, `discoveredHz`, `noToneP`, `primaryOnlyP`, `jointBootstrapRetained`, and `metricIds`.
- When `SUPPORTED`, `summary.metrics` includes `<regionId>.nested-primary` and `<regionId>.nested-secondary` with `uncertaintyMethod: 'NESTED_JOINT'`. `getCandidateCatalog` marks those candidates `status: 'MEASURED'` and `fieldEligible: false` because single-mode spatial lock-in fields remain separate (`spatialCandidateId` only activates single-mode fields).
- Single-probe and pair `Metric` intervals expose `uncertaintyMethod` as `'CIRCULAR_BLOCK'`, `'EXACT_TIME_OU'`, or `'NESTED_JOINT'` when an interval is available.
