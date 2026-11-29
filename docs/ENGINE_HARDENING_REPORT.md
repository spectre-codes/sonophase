# Sonophase engine hardening

The hardening work continues checkpoint `422b578`. PhaseWitness, the original research, V3 reference files, and the first engine archive are preserved. The product UI stays owner-reserved.

| Correction | Implementation | Verification and limits |
|---|---|---|
| Irregular-time spectral significance | `src/dsp/spectral/index.ts` fits a stationary continuous-time noise model over actual elapsed intervals for irregular residuals. The regular-grid AR(1) path, search multiplicity, 0.05 cutoff, and five-period timing gate are retained. | Original holdout 29/40 to 38/40, independent diagnostic 28/40 to 38/40, and fresh holdout 40/40 on the 17.41 Hz cell. Both repeat diagnostics retain two timing-gap abstentions. All 22 applicable strong-positive cells and 14 null classes met the stated observed rates. Largest observed null rate was 7/200. |
| Secondary optical significance | The production catalog retains discovery-only status for unvalidated secondary peaks. `scripts/calibrate-secondary-*` preserves a separate nested-search prototype and development evidence. | Its positive controls exposed primary-model abstentions and the prototype lacks joint two-frequency uncertainty. No secondary significance, field or reveal was promoted. The focused numerical handoff records the test and acceptance conditions. |
| Phase, comparison and data access | `src/engine/{phase,compare,inspection,index}.ts` implements ordered arbitrary probe IDs, explicit candidate identity, phase independent of render coverage, comparison provenance and revision-bound field tiles. | Signed reversal, missing probes, incompatible axes and frequencies, legacy A/B, stale revisions and tile ownership are exercised. In the encoded workflow, a supported frequency verdict remains available while the roughly 82-degree combined readout bound suppresses the cross-take phase value. |
| Memory and media lifecycle | The decoder forms a single transferable frame-major luma buffer. Canvases are released at defined lifetimes. Tracking and field estimation reuse scratch storage and retain compact supported-pixel Welch segments. | On the matched Brave runs, incremental browser-process PSS fell from 651.0 to 595.5 MiB. The archived first release measured about 677 MiB. The 450 MiB provisional target remains open. Measured browser-process PSS includes renderer and codec overhead. |
| Export timing and runtime capabilities | Export uses encoded source PTS, rejects WebM timecode collisions, exposes typed silent/audio-preserving capabilities, and retains the requested/effective gain and native audio provenance. | The generated 1920 × 1080 VFR test exercises 300 analysis frames, eight probes, cancellation and a long nonzero-offset VP9/Opus export. Re-decode measured zero frame timestamp error on that fixture and about −500 µs audio alignment near both ends. Brave lacks the AAC encoder required for audio-preserving MP4 export. |
| Evidence, history and consent | Exact versioned validators guard imported/exported reports and stored history. The cloud request includes anonymous measurement kind, interpretation, bounded uncertainty and allowlisted quality codes. Model suggestions use constrained codes. | Forged status, metric, window, timestamps, revisions, mask geometry and AI references are tested. IndexedDB skips damaged entries while preserving valid history. The local transport canary is isolated from its receiver. Genuine native and cloud inference remain separate external checks. |

## Statistical evidence and uncertainty

The fresh holdout used the predeclared seed `0x954a27ce` and retained every tested cell. The 40/40 strong irregular detection result has a 95% Wilson interval of 91.2–100%. Across the complete null suite, the largest observed rate was 3.5%, with a Wilson interval of 1.7–7.0% for that cell. These are finite controlled trials.

On the fresh 160-trial irregular pair, detection passed 159/160. The unchanged bootstrap support gate returned intervals in 54/160. The intervals covered the frequency in 48/54 and phase in 53/54 when available. The corresponding unconditional coverage was 48/160 and 53/160. Interval availability remains open as a separate scientific issue. [Preregistered plan](../evidence/hardening-statistics-plan.json) · [Fresh holdout](../evidence/hardening-statistics-holdout.json) · [Uncertainty](../evidence/hardening-statistics-uncertainty.json)

## Memory and media evidence

Matched repeat medians were 1.715 s to 1.866 s at 320 × 180 and 2.601 s to 2.581 s at 480 × 270. The renderer accounted for most residual PSS. Neither the full browser metric nor the page heap samples establish a universal device limit. [Matched baseline](../evidence/hardening-media-baseline.json) · [Matched current run](../evidence/hardening-media-current.json) · [Long VFR workflow](../evidence/hardening-media-long-vfr.json) · [Memory specialist handoff](SPECIALIST_HANDOFFS/BROWSER_MEMORY.md)

## Final integrated checks

Type checking and production build passed on Node.js 22.23.4. The build emitted its large-chunk advisory. The built-module browser smoke passed. All 104 unit tests, 15 Brave browser tests and five preserved research references passed. The fresh final browser suite's three repeated trials had medians of 1.482 s at 320 × 180 and 2.371 s at 480 × 270. Incremental PSS was 578.5 MiB. That result remains above the provisional memory target. [Unit results](../evidence/hardening-unit.json) · [Browser results](../evidence/hardening-browser.json) · [Final renderer profile](../evidence/hardening-production-benchmark.json) · [Source hashes](../evidence/hardening-source-hashes.json)

The encoded two-take fixture measured a 3.157 Hz frequency shift under the independent acquisition declaration. Its combined readout bound withheld the cross-take phase point. Candidate identity and reference PTS match across the exported report and the ten-frame rendered video. [Sample evidence JSON](../evidence/hardening-sample-evidence.json) · [Amplified WebM](../evidence/hardening-sonophase-amplified.webm)

## Reproduction

```sh
npm ci
npm run typecheck
npm run build
npm test
SONOPHASE_CHROMIUM=/opt/brave.com/brave/brave npm run browser
SONOPHASE_REFERENCE_DIR=evidence/hardening-reference npm run references
node --experimental-strip-types scripts/calibrate-statistics.mjs hardening-holdout /tmp/sonophase-holdout.json
node --experimental-strip-types scripts/calibrate-statistics.mjs hardening-uncertainty /tmp/sonophase-uncertainty.json
npm run dev -- --port 4173 --strictPort
```

The local engineering harness is at <http://127.0.0.1:4173/harness/>. The browser suite includes the full workload benchmark. Use `npm run benchmark` with the same browser configuration to run that benchmark alone. [Integration seam](FRONTEND_INTEGRATION_HANDOFF.md) · [Migration](CONTRACT_MIGRATION.md) · [Open gates](OPEN_GATES.md)
