# Browser renderer memory

The provisional workbench target is 450 MiB incremental browser-process PSS on the comparable two-take, 240-frame benchmark. On a fresh Brave run from checkpoint `422b578`, baseline and peak were 231,128 and 897,795 KiB. The hardened run measured 229,732 and 839,574 KiB. The increment fell from 651.0 to 595.5 MiB, about 55.5 MiB lower and 145.5 MiB above target. The archived checkpoint run measured 677 MiB incremental. [Fresh baseline](../../evidence/hardening-media-baseline.json) · [Hardened benchmark](../../evidence/hardening-media-current.json)

At the hardened run's whole-browser peak, renderer PSS was 619,859 KiB versus 43,263 KiB in the starting sample. GPU process PSS was 28,397 KiB versus 29,459 KiB at startup. The immediate post-dispose sample reported total PSS of 749,730 KiB, renderer PSS of 528,867 KiB, page heap of 5,161,596 bytes and CDP backing storage of 22,331,136 bytes. The renderer group therefore accounts for most of the residual. The measurements do not isolate worker heaps, decoder/native allocations, transient readback surfaces or retained allocator pages. The detail test also verified a separate 300-frame 1080p VFR export with eight probes. It does not establish a peak memory envelope for that larger workload. [Long VFR run](../../evidence/hardening-media-long-vfr.json)

## Corrections already tested

- Video and image analysis both allocate one contiguous luma buffer. Frame records reference slices of it and the worker consumes the same transferable backing.
- Draw and readback canvases release backing surfaces when each operation ends, including cancellation.
- Tracking and field work reuse scratch storage. The engine exposes scoped analysis accessors to keep full deep clones out of normal frame handling.
- Video encoding consumes a single presentation-ordered decode stream. The output tracks close when each finishes and output cancellation interrupts pending codec work.

## Reproduction and ownership

Run the same benchmark with the installed browser used by the engine suite.

```sh
SONOPHASE_CHROMIUM=/opt/brave.com/brave/brave PLAYWRIGHT_JSON_OUTPUT_FILE=/tmp/sonophase-memory.json npm run benchmark -- --reporter=json
node scripts/extract-hardening-media-evidence.mjs current /tmp/sonophase-memory.json
```

Scope subsequent ownership to `src/workers/`, `src/media/` and benchmark instrumentation. Coordinate any `src/engine/index.ts` changes with the integrator. On the same host and fixtures, collect stage-scoped renderer allocation and memory-infra traces. Separate decode-only, luma-conversion, worker compute, one-frame reveal, repeated seek and mux. Compare successive load/analyze/export/dispose cycles within a process with fresh contexts. Record immediate post-dispose PSS and any diagnostic GC sample separately. The source evidence hashes identify the exact workload and implementation.

Potential changes to isolate include a single reusable analysis worker per engine, reducing synchronous RGBA readback allocations while preserving color and luma values, and a streaming export sink for callers with an explicitly authorized local file handle. Validate any change independently against the complete matrices at 320 × 180 and 480 × 270. Keep 300 frames, 1080p admission, two takes, eight probes, cancellation, timestamp precision, field masks, scientific acceptance and actual VP9/Opus round-trips. Do not substitute page heap for incremental process PSS. Keep the open gate if measured browser-process PSS remains above 450 MiB.
