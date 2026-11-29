import { describe, expect, it } from 'vitest';
import { ENGINE_VERSION, PRODUCT_CONTRACT } from '../src/contracts.product.ts';
import { analyzeSpectrum } from '../src/dsp/spectral/index.ts';
import { analyzeSecondarySpectrum } from '../src/dsp/spectral/secondary.ts';
import { seededRandom } from '../src/dsp/statistics/random.ts';
import { solveAnalysis } from '../src/engine/analyze.ts';
import { buildCandidateCatalog } from '../src/engine/inspection.ts';
import { evidenceCsv, evidenceJson, evidenceMarkdown, isAnalysisSummary, makeEvidence, parseEvidence } from '../src/evidence/index.ts';
import { MemoryHistory, readHistoryEntry } from '../src/history/index.ts';

function makeTrace(kind: 'mixed' | 'irregular' | 'harmonic' | 'folded' | 'modulation' | 'close' | 'gap' | 'carrier') {
  const random = seededRandom(0x59bc3428);
  const timestampsUs = Float64Array.from({ length: 240 }, (_, i) => 7_532_010 +
    Math.round((i + (kind === 'irregular' && i ? (2 * random.uniform() - 1) * 0.23 : 0)) * 1e6 / 60));
  const phaseA = 1.2;
  const phaseB = -1.5;
  const primary = kind === 'folded' ? 14 : 12.09;
  const second = kind === 'folded' ? 18 : kind === 'harmonic' ? 24.18 : kind === 'close' ? 12.32 : 18.38;
  const values = timestampsUs.map(pts => {
    const t = (pts - timestampsUs[0]) / 1e6;
    const envelope = kind === 'modulation' ? 1 + 0.58 * Math.cos(2 * Math.PI * 4.1 * t) : 1;
    const carrier = 0.49 * envelope * Math.cos(2 * Math.PI * primary * t + phaseA);
    const secondary = kind === 'modulation' || kind === 'carrier' ? 0 : 0.16 * Math.cos(2 * Math.PI * second * t + phaseB);
    return carrier + secondary + 0.06 * random.gaussian();
  });
  const valid = timestampsUs.map((_, i) => Number(
    kind === 'gap' ? i < 70 || i > 80 : kind !== 'irregular' || i === 0 || i % 17 !== 0,
  ));
  return { timestampsUs, values, valid };
}

describe('joint optical recurrence candidate', () => {
  it.each(['mixed', 'irregular'] as const)('uses actual PTS and returns signed joint phasors for %s timing', kind => {
    const trace = makeTrace(kind);
    const result = analyzeSecondarySpectrum(trace);
    expect(result.status).toBe('SUPPORTED');
    expect(result.originPtsUs).toBe(trace.timestampsUs[0]);
    expect(result.observedCount).toBe(trace.valid.reduce((sum, flag) => sum + flag, 0));
    expect(result.noToneP).toBeLessThanOrEqual(0.05);
    expect(result.primaryOnlyP).toBeLessThanOrEqual(0.05);
    expect(result.jointBootstrapRetained).toBeGreaterThan(185);
    if (!result.modes) throw new Error('Expected joint measurements');
    const [primary, secondary] = result.modes;
    expect(primary.frequencyHz).toBeCloseTo(12.09, 1);
    expect(secondary.frequencyHz).toBeCloseTo(18.38, 1);
    expect(primary.imag).toBeGreaterThan(0);
    expect(secondary.imag).toBeLessThan(0);
    expect(secondary.phaseRadians).toBeCloseTo(-1.5, 0);
    expect(primary.nominalJoint95Hz[1]).toBeLessThan(secondary.nominalJoint95Hz[0]);
    expect(result.noise?.method).toBe(kind === 'mixed' ? 'STATIONARY_AR1' : 'EXACT_TIME_OU');
  });

  it.each(['harmonic', 'folded', 'modulation', 'close', 'gap', 'carrier'] as const)('does not promote the %s control', kind => {
    const result = analyzeSecondarySpectrum(makeTrace(kind));
    expect(result.status).toBe('DISCOVERY_ONLY');
    expect(result.modes).toBeNull();
    if (kind === 'gap') expect(result.reason).toBe('INVALID_TIMING_OR_SUPPORT');
    if (kind === 'harmonic' || kind === 'folded' || kind === 'modulation') expect(result.reason).toBe('CARRIER_OR_SIDEBAND_AMBIGUITY');
  });

  it('keeps existing primary-only performance and supports cancellation', () => {
    const trace = makeTrace('carrier');
    expect(analyzeSpectrum(trace).status).toBe('DETECTED');
    expect(() => analyzeSecondarySpectrum(trace, { signal: AbortSignal.abort() })).toThrow();
  });

  function makeOpticalBatch(mode: 'two-tone' | 'harmonic', frameCount = 240) {
    const width = 64;
    const height = 48;
    const random = seededRandom(0x41a7e001);
    const timestampsUs = Float64Array.from({ length: frameCount }, (_, i) => 500_000 + Math.round(i * 1e6 / 60));
    const lumaPixels = new Uint8Array(width * height * frameCount);
    for (let f = 0; f < frameCount; f++) {
      const t = (timestampsUs[f] - timestampsUs[0]) / 1e6;
      const jitter = 0.04 * random.gaussian();
      const dx = 0.48 * Math.cos(2 * Math.PI * 12.09 * t + 1.1) +
        (mode === 'two-tone'
          ? 0.16 * Math.cos(2 * Math.PI * 18.38 * t - 1.4)
          : 0.16 * Math.cos(2 * Math.PI * 24.18 * t - 1.4)) + jitter;
      const offset = f * width * height;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const u = x - dx;
          const v = y;
          const luma = 128 + 38 * Math.sin(2 * Math.PI * u / 13) + 38 * Math.cos(2 * Math.PI * v / 13) +
            24 * Math.sin(2 * Math.PI * (u + v) / 9);
          lumaPixels[offset + y * width + x] = Math.max(0, Math.min(255, Math.round(luma)));
        }
      }
    }
    return { width, height, timestampsUs, lumaPixels };
  }

  it('integrates supported secondary modes into solveAnalysis, candidate catalog, evidence, and history without promoting fields', async () => {
    const batch = makeOpticalBatch('two-tone', 240);
    const mediaId = 'sha256:' + 'b'.repeat(64);
    const settings = {
      window: { startIndex: 0, endIndex: 239 },
      regions: [{ id: 'A', role: 'probe' as const, rect: { x: 0.125, y: 0.125, width: 0.75, height: 0.75 } }],
      secondaryOpticalRegionId: 'A',
      spatialCandidateId: 'A.nested-secondary',
      phasePair: null
    };
    const solved = solveAnalysis({
      media: { id: mediaId, kind: 'video', audio: { state: 'absent' }, sourceSize: { width: batch.width, height: batch.height } },
      revision: 3, timing: 'decoded-pts', settings, batch, audio: null, audioError: null
    });
    expect(solved.summary.contract).toBe(PRODUCT_CONTRACT);
    expect(solved.summary.version).toBe(ENGINE_VERSION);
    expect(solved.summary.secondaryOptical?.status).toBe('SUPPORTED');
    expect(solved.summary.secondaryOptical?.metricIds).toEqual(['A.nested-primary', 'A.nested-secondary']);
    const nestedPrimary = solved.summary.metrics.find(m => m.id === 'A.nested-primary');
    const nestedSecondary = solved.summary.metrics.find(m => m.id === 'A.nested-secondary');
    expect(nestedPrimary?.uncertaintyMethod).toBe('NESTED_JOINT');
    expect(nestedSecondary?.uncertaintyMethod).toBe('NESTED_JOINT');
    expect(nestedPrimary?.value).toBeCloseTo(12.09, 1);
    expect(nestedSecondary?.value).toBeCloseTo(18.38, 1);
    expect(solved.summary.limitations).toContain('Joint optical frequencies describe spectral recurrence and cannot identify independent physical causes.');
    expect(solved.field).toBeNull();
    expect(solved.summary.limitations).toContain('REQUESTED_CANDIDATE_NOT_IDENTIFIED');

    const catalog = buildCandidateCatalog(solved, 'A');
    expect(catalog.filter(c => c.id === 'A.nested-primary' || c.id === 'A.nested-secondary')).toEqual([
      expect.objectContaining({ id: 'A.nested-primary', status: 'MEASURED', fieldEligible: false }),
      expect.objectContaining({ id: 'A.nested-secondary', status: 'MEASURED', fieldEligible: false })
    ]);

    expect(isAnalysisSummary(solved.summary)).toBe(true);
    const traces = solved.regions.map(({ id, raw, corrected, spectrum, projection, alias }) => ({
      regionId: id,
      timestampsUs: Array.from(raw.timestampsUs),
      rawDxPx: Array.from(raw.dxPx, v => Number.isFinite(v) ? v : null),
      rawDyPx: Array.from(raw.dyPx, v => Number.isFinite(v) ? v : null),
      dxPx: Array.from(corrected.dxPx, v => Number.isFinite(v) ? v : null),
      dyPx: Array.from(corrected.dyPx, v => Number.isFinite(v) ? v : null),
      valid: Array.from(corrected.valid),
      reasons: [...corrected.reasons],
      frequenciesHz: Array.from(spectrum.spectrum.frequenciesHz),
      spectralPowerFraction: Array.from(spectrum.spectrum.power),
      trackingMode: corrected.trackingMode,
      projectionAxis: projection,
      falseAlarmP: spectrum.falseAlarmP,
      candidates: spectrum.candidates.map(c => ({ frequencyHz: c.frequencyHz, power: c.power, detected: c.detected })),
      acousticStatus: alias.status
    }));
    const evidence = makeEvidence([{ summary: solved.summary, traces, field: null }], null, null);
    const json = evidenceJson(evidence);
    expect(json).toContain('A.nested-secondary');
    expect(parseEvidence(json)).toEqual(evidence);
    expect(evidenceCsv(evidence)).toContain(String(nestedSecondary!.value));
    expect(evidenceMarkdown(evidence)).toContain('Secondary optical check on `A`');

    const history = new MemoryHistory();
    const saved = await history.save(solved.summary);
    expect(readHistoryEntry({ id: saved.id, savedAt: saved.savedAt, schema: 'sonophase.history.v2', analysis: saved.analysis })?.analysis)
      .toEqual(solved.summary);
  });

  it('preserves discovery-only and short-window secondary states in solveAnalysis and evidence validation', () => {
    const harmonicBatch = makeOpticalBatch('harmonic', 240);
    const media = { id: 'sha256:' + 'c'.repeat(64), kind: 'video' as const, audio: { state: 'absent' as const }, sourceSize: { width: harmonicBatch.width, height: harmonicBatch.height } };
    const harmonic = solveAnalysis({
      media, revision: 4, timing: 'decoded-pts',
      settings: {
        window: { startIndex: 0, endIndex: 239 },
        regions: [{ id: 'A', role: 'probe', rect: { x: 0.125, y: 0.125, width: 0.75, height: 0.75 } }],
        secondaryOpticalRegionId: 'A', phasePair: null
      },
      batch: harmonicBatch, audio: null, audioError: null
    });
    expect(harmonic.summary.secondaryOptical?.status).toBe('DISCOVERY_ONLY');
    expect(harmonic.summary.secondaryOptical?.reason).toBe('CARRIER_OR_SIDEBAND_AMBIGUITY');
    expect(harmonic.summary.secondaryOptical?.metricIds).toBeNull();
    expect(harmonic.summary.metrics.some(m => m.id.includes('.nested-'))).toBe(false);
    expect(isAnalysisSummary(harmonic.summary)).toBe(true);

    const shortBatch = makeOpticalBatch('two-tone', 12);
    const insufficient = solveAnalysis({
      media, revision: 5, timing: 'decoded-pts',
      settings: {
        window: { startIndex: 0, endIndex: 11 },
        regions: [{ id: 'A', role: 'probe', rect: { x: 0.125, y: 0.125, width: 0.75, height: 0.75 } }],
        secondaryOpticalRegionId: 'A', phasePair: null
      },
      batch: shortBatch, audio: null, audioError: null
    });
    expect(insufficient.summary.status).toBe('INSUFFICIENT_FRAMES');
    expect(insufficient.summary.secondaryOptical?.status).toBe('DISCOVERY_ONLY');
    expect(insufficient.summary.secondaryOptical?.reason).toBe('INVALID_TIMING_OR_SUPPORT');
    expect(isAnalysisSummary(insufficient.summary)).toBe(true);
  });
});
