import { performance } from 'node:perf_hooks';
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { analyzeSpectrum } from '../src/dsp/spectral/index.ts';
import { jointBootstrap, wrapDegrees } from '../src/dsp/statistics/index.ts';
import { seededRandom } from '../src/dsp/statistics/random.ts';

const mode = process.argv[2] ?? 'development';
if (!['development', 'holdout', 'uncertainty'].includes(mode)) throw new Error('Unknown calibration mode');
const output = process.argv[3] ?? `evidence/statistics-${mode}.json`;
const start = performance.now();
const tau = 2 * Math.PI;
const baseline = 60;
const productionSources = [
  '../src/dsp/spectral/index.ts', '../src/dsp/spectral/tone.ts', '../src/dsp/spectral/fft.ts',
  '../src/dsp/acoustic/index.ts', '../src/dsp/statistics/index.ts', '../src/dsp/statistics/random.ts',
];
const hashes = Object.fromEntries(await Promise.all(productionSources.map(async (path) =>
  [path.slice(3), createHash('sha256').update(await import('node:fs/promises').then((fs) => fs.readFile(new URL(path, import.meta.url)))).digest('hex')],
)));
const random = seededRandom(mode === 'development' ? 0x41fd2217 : mode === 'holdout' ? 0xdc718a34 : 0x2aa78091);

function wilson(k, n) {
  if (!n) return null;
  const z = 1.959963984540054;
  const p = k / n;
  const factor = 1 + z * z / n;
  const center = (p + z * z / (2 * n)) / factor;
  const half = z * Math.sqrt((p * (1 - p) + z * z / (4 * n)) / n) / factor;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

function timestamps(n, fs, jitter = 0) {
  return Float64Array.from({ length: n }, (_, i) => 12_000_000 + Math.round((i + (i ? jitter * (2 * random.uniform() - 1) : 0)) * 1e6 / fs));
}

function ar(n, rho, sigma) {
  let value = random.gaussian() * sigma / Math.sqrt(1 - rho ** 2);
  return Float64Array.from({ length: n }, (_, i) => {
    if (i) value = rho * value + sigma * random.gaussian();
    return value;
  });
}

function phaseTime(times, i) { return (times[i] - times[0]) / 1e6; }

const trialLimit = mode === 'holdout' ? 200 : 20;
const positiveLimit = mode === 'holdout' ? 40 : 12;
const nullControls = [
  { id: 'no-motion', noise: () => 0 },
  { id: 'white', sigma: 0.04, rho: 0 },
  { id: 'positive-ar1-moderate', sigma: 0.04, rho: 0.35 },
  { id: 'positive-ar1-strong', sigma: 0.04, rho: 0.82 },
  { id: 'negative-ar1', sigma: 0.04, rho: -0.45 },
  { id: 'shifted-ar1-plus-out-of-band-drift', sigma: 0.04, rho: 0.82, driftAmpPx: 0.25, driftHz: 1.1, minHz: 4 },
  { id: 'linear-drift-plus-white', sigma: 0.04, rho: 0, noise: (_, t, value) => value + 0.18 * t },
  { id: 'compression-like-quantization', sigma: 0.04, rho: 0.35,
    noise: (i, _, value) => Math.round(value / (i % 12 === 0 ? 0.075 : 0.025)) * (i % 12 === 0 ? 0.075 : 0.025) },
  { id: 'weak-unresolved-tone', sigma: 0.04, rho: 0, toneAmplitudePx: 0.0015, toneHz: 14.37 },
  { id: 'white-with-timestamp-jitter-and-missing-samples', sigma: 0.04, rho: 0, jitter: 0.19, missing: 0.11 },
];

const positiveControls = [10, 10.25, 12.103, 14.2, 23.5].flatMap((toneHz) => [
  { toneHz, sigma: 0.035, rho: 0 },
  { toneHz, sigma: 0.090, rho: 0 },
  { toneHz, sigma: 0.065, rho: 0.60 },
].map((control) => ({ ...control, core: true }))).concat([
  { toneHz: 4.1, sigma: 0.07, rho: 0, minHz: 4, n: 180 },
  { toneHz: 29.1, sigma: 0.05, rho: 0, n: 297 },
  { toneHz: 7.29, sigma: 0.03, rho: 0, n: 96, toneAmplitudePx: 0.12 },
  { toneHz: 17.41, sigma: 0.06, rho: 0, n: 240, jitter: 0.24, missing: 0.12 },
  { toneHz: 11.33, sigma: 0.02, rho: 0, n: 120, fs: 36, toneAmplitudePx: 0.20 },
]);
function runCell(control, trials, positive) {
  const n = control.n ?? 240;
  const fs = control.fs ?? baseline;
  const toneAmplitudePx = control.toneAmplitudePx ?? (positive ? 0.5 : 0);
  const sigma = control.sigma ?? 0;
  const rho = control.rho ?? 0;
  const whiteEquivalentSnrDb = sigma > 0 && toneAmplitudePx > 0
    ? 20 * Math.log10(toneAmplitudePx * Math.sqrt(1 - rho ** 2) / (Math.SQRT2 * sigma)) : null;
  let detected = 0;
  let withinTolerance = 0;
  let abstained = 0;
  const reasons = {};
  for (let trial = 0; trial < trials; trial++) {
    const timing = timestamps(n, fs, control.jitter);
    const noise = ar(n, rho, sigma);
    const p = tau * random.uniform();
    const data = Float64Array.from(timing, (_, i) => {
      const t = phaseTime(timing, i);
      let value = control.noise ? control.noise(i, t, noise[i]) : noise[i];
      if (control.driftHz) value += control.driftAmpPx * Math.sin(tau * control.driftHz * t + p);
      if (toneAmplitudePx) value += toneAmplitudePx * Math.cos(tau * control.toneHz * t + p);
      return value;
    });
    const valid = control.missing ? Uint8Array.from(timing, (_, i) => Number(!i || random.uniform() >= control.missing)) : undefined;
    const estimate = analyzeSpectrum({ timestampsUs: timing, values: data, valid }, { minHz: control.minHz });
    if (estimate.status === 'DETECTED') {
      detected++;
      if (positive && Math.abs(estimate.frequencyHz - control.toneHz) <= 1.5 / ((n - 1) / fs)) withinTolerance++;
    }
    if (estimate.status === 'ABSTAINED') abstained++;
    if (estimate.reason) reasons[estimate.reason] = (reasons[estimate.reason] ?? 0) + 1;
  }
  const successful = positive ? withinTolerance : detected;
  const rate = successful / trials;
  return {
    ...control, noise: undefined, n, fs, toneAmplitudePx, sigma, rho, whiteEquivalentSnrDb, trials,
    detected, withinTolerance: positive ? withinTolerance : undefined, abstained, reasons, rate,
    wilson95: wilson(successful, trials), target: positive ? '>=0.90' : '<=0.05',
    targetMet: positive ? rate >= 0.90 : rate <= 0.05,
  };
}
function runUncertainty() {
  const result = [];
  const cells = [6, 9, 12, 18, 24].map((snrDb) => ({ snrDb, phaseDeg: 57, trials: 120 })).concat([
    { snrDb: 15, phaseDeg: 179.2, trials: 160 }, { snrDb: -23, phaseDeg: 45, trials: 120 },
  ]);
  for (const cell of cells) {
    const { snrDb, phaseDeg, trials } = cell;
    let phaseCovered = 0;
    let frequencyCovered = 0;
    let phaseAvailable = 0;
    let frequencyAvailable = 0;
    let totalHalfWidth = 0;
    const frequencyHz = 14.37;
    for (let trial = 0; trial < trials; trial++) {
      const t = timestamps(240, 60);
      const amp = snrDb < 0 ? 0.003 : 0.22;
      const sigma = amp / (Math.SQRT2 * 10 ** (snrDb / 20));
      const a = Float64Array.from(t, (_, i) => amp * Math.cos(tau * frequencyHz * phaseTime(t, i)) + sigma * random.gaussian());
      const b = Float64Array.from(t, (_, i) =>
        amp * Math.cos(tau * frequencyHz * phaseTime(t, i) + phaseDeg / 180 * Math.PI) + sigma * random.gaussian());
      const traceA = { timestampsUs: t, values: a };
      const traceB = { timestampsUs: t, values: b };
      const discovery = analyzeSpectrum(traceA);
      if (discovery.frequencyHz === null) continue;
      const fit = jointBootstrap(traceA, traceB, discovery.frequencyHz, { seed: Math.floor(random.uniform() * 2 ** 32) });
      if (fit.frequencyCi95Hz !== null) {
        frequencyAvailable++;
        if (frequencyHz >= fit.frequencyCi95Hz[0] && frequencyHz <= fit.frequencyCi95Hz[1]) frequencyCovered++;
      }
      if (fit.phaseStatus !== 'AVAILABLE') continue;
      phaseAvailable++;
      if (Math.abs(wrapDegrees(fit.phaseDegrees - phaseDeg)) <= fit.phaseHalfWidth95Degrees) phaseCovered++;
      totalHalfWidth += fit.phaseHalfWidth95Degrees;
    }
    result.push({
      ...cell, frequencyHz, frequencyCovered, phaseCovered, frequencyAvailable, phaseAvailable,
      frequencyAbstained: trials - frequencyAvailable, phaseAbstained: trials - phaseAvailable,
      frequencyCoverage: frequencyAvailable ? frequencyCovered / frequencyAvailable : null,
      phaseCoverage: phaseAvailable ? phaseCovered / phaseAvailable : null,
      frequencyCoverageWilson95: wilson(frequencyCovered, frequencyAvailable),
      phaseCoverageWilson95: wilson(phaseCovered, phaseAvailable),
      phaseHalfWidthMeanDeg: phaseAvailable ? totalHalfWidth / phaseAvailable : null,
    });
  }
  return result;
}
const data = mode === 'uncertainty'
  ? { pairedResidualJointCoverage: runUncertainty() }
  : {
    nullControls: nullControls.map((control) => runCell(control, trialLimit, false)),
    positiveControls: positiveControls.map((control) => runCell(control, positiveLimit, true)),
  };
writeFileSync(output, JSON.stringify({
  mode, method: 'Production exact-time regression with AR(1) sensitivity and paired joint circular block residual bootstrap',
  calibrationSeed: mode === 'development' ? '0x41fd2217' : mode === 'holdout' ? '0xdc718a34' : '0x2aa78091',
  nominalThreshold: 0.05, timingUnits: 'integer-presentation-microseconds', hashes, runtime: process.version,
  ...data, wallMs: Math.round(performance.now() - start),
}, null, 2) + '\n');
if (mode !== 'uncertainty') console.log(JSON.stringify({
  failedNulls: data.nullControls.filter((cell) => !cell.targetMet).map((cell) => [cell.id, cell.rate]),
  failedPositives: data.positiveControls.filter((cell) => !cell.targetMet).map((cell) => [cell.toneHz, cell.rate]),
}));
