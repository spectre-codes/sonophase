import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { analyzeSpectrum } from '../src/dsp/spectral/index.ts';
import { jointBootstrap, wrapDegrees } from '../src/dsp/statistics/index.ts';
import { seededRandom } from '../src/dsp/statistics/random.ts';

const mode = process.argv[2];
if (mode !== 'development' && mode !== 'holdout') throw new Error('Pass development or holdout');
const plan = JSON.parse(readFileSync(new URL('../evidence/advanced-uncertainty-plan.json', import.meta.url)));
const seed = Number(plan.seeds[mode]);
const trials = plan.trialsPerCell[mode];
const output = process.argv[3] ?? 'evidence/advanced-uncertainty-' + mode + '.json';
const baselinePath = process.argv[4];
if (!baselinePath) throw new Error('Pass the extracted 02f3e41 src/dsp/statistics/index.ts path as the fourth argument');
const { jointBootstrap: baseline } = await import(pathToFileURL(baselinePath).href);
const tau = 2 * Math.PI;
const scheduled = 240;
const rateHz = 60;

const cells = [
  { id: 'irregular-white-17.41', hz: 17.41, phaseDeg: 72, sigmaA: 0.06, sigmaB: 0.06, rho: 0, correlation: 0, jitter: 0.24, missing: 0.12 },
  { id: 'irregular-ou-wrap', hz: 13.83, phaseDeg: -174.4, sigmaA: 0.089, sigmaB: 0.089, rho: 0.61, correlation: 0, jitter: 0.26, missing: 0.09 },
  { id: 'irregular-ou-correlated', hz: 7.33, phaseDeg: 118, ampB: 0.34, sigmaA: 0.085, sigmaB: 0.13, rho: 0.83, correlation: 0.68, jitter: 0.27, missing: 0.10 },
  { id: 'irregular-ou-near-nyquist', hz: 25.63, phaseDeg: -108, sigmaA: 0.08, sigmaB: 0.09, rho: 0.45, correlation: -0.56, jitter: 0.23, missing: 0.07 },
  { id: 'outage-9-frames', hz: 17.41, phaseDeg: 72, sigmaA: 0.06, sigmaB: 0.06, rho: 0, correlation: 0, jitter: 0.24, missing: 0.12, negative: 'outage' },
  { id: 'negative-discrete-covariance', hz: 13.83, phaseDeg: -174.4, sigmaA: 0.10, sigmaB: 0.10, rho: -0.7, correlation: 0.4, jitter: 0.26, missing: 0.09, negative: 'alternating' },
  { id: 'nonstationary-residual-variance', hz: 13.83, phaseDeg: -174.4, sigmaA: 0.025, sigmaB: 0.030, rho: 0.43, correlation: 0.4, jitter: 0.26, missing: 0.09, negative: 'nonstationary' }
];

function simulate(cell, rng) {
  const times = Float64Array.from({ length: scheduled }, (_, i) =>
    12_000_000 + Math.round((i + (i ? cell.jitter * (2 * rng.uniform() - 1) : 0)) * 1e6 / rateHz));
  const a = new Float64Array(scheduled);
  const b = new Float64Array(scheduled);
  const phaseA = tau * rng.uniform();
  const phaseB = phaseA + tau * cell.phaseDeg / 360;
  let noiseA = 0;
  let noiseB = 0;
  for (let i = 0; i < scheduled; i++) {
    const d = i ? (times[i] - times[i - 1]) * rateHz / 1e6 : 0;
    const phi = !i ? 0 : cell.rho < 0 ? cell.rho : cell.rho ** d;
    const scale = Math.sqrt(1 - phi * phi);
    const common = rng.gaussian();
    noiseA = phi * noiseA + scale * common;
    noiseB = phi * noiseB + scale * (cell.correlation * common + Math.sqrt(1 - cell.correlation ** 2) * rng.gaussian());
    const angle = tau * cell.hz * (times[i] - times[0]) / 1e6;
    const scaleJump = cell.negative === 'nonstationary' && i >= scheduled / 2 ? 7 : 1;
    a[i] = 0.5 * Math.cos(angle + phaseA) + cell.sigmaA * scaleJump * noiseA;
    b[i] = (cell.ampB ?? 0.5) * Math.cos(angle + phaseB) + cell.sigmaB * scaleJump * noiseB;
  }
  const valid = Uint8Array.from(times, (_, i) => Number(!i || rng.uniform() >= cell.missing));
  if (cell.negative === 'outage') valid.fill(0, 111, 120);
  return [{ timestampsUs: times, values: a, valid }, { timestampsUs: times, values: b, valid }];
}

function wilson(k, n) {
  if (!n) return null;
  const z = 1.95996398454;
  const p = k / n;
  const d = 1 + z * z / n;
  const midpoint = (p + z * z / (2 * n)) / d;
  const radius = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [Math.max(0, midpoint - radius), Math.min(1, midpoint + radius)];
}

function q(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1))];
}
const widths = values => ({ median: q(values, 0.5), p95: q(values, 0.95) });
const rate = (count, total) => total ? count / total : null;
const metric = (count, total) => ({ count, total, rate: rate(count, total), wilson95: wilson(count, total) });
const tally = () => ({ frequencyWidths: [], phaseWidths: [], frequencyCovered: 0, phaseCovered: 0,
  statuses: {}, phaseStatuses: {}, methods: {} });
const increment = (map, key) => { map[key] = (map[key] ?? 0) + 1; };

function collect(t, fit, cell) {
  increment(t.statuses, fit.status);
  increment(t.phaseStatuses, fit.phaseStatus);
  increment(t.methods, fit.method ?? 'legacy_or_unavailable');
  let frequencyWidth = null;
  let phaseWidth = null;
  if (fit.frequencyCi95Hz) {
    const [low, high] = fit.frequencyCi95Hz;
    frequencyWidth = high - low;
    t.frequencyWidths.push(frequencyWidth);
    if (cell.hz >= low && cell.hz <= high) t.frequencyCovered++;
  }
  if (fit.phaseStatus === 'AVAILABLE') {
    phaseWidth = 2 * fit.phaseHalfWidth95Degrees;
    t.phaseWidths.push(phaseWidth);
    if (Math.abs(wrapDegrees(fit.phaseDegrees - cell.phaseDeg)) <= phaseWidth / 2) t.phaseCovered++;
  }
  return { frequencyWidth, phaseWidth };
}

function summarize(t, detected, total) {
  return {
    statuses: t.statuses, phaseStatuses: t.phaseStatuses, methods: t.methods,
    frequencyAvailability: metric(t.frequencyWidths.length, total),
    phaseAvailability: metric(t.phaseWidths.length, total),
    frequencyAvailabilityGivenDetection: metric(t.frequencyWidths.length, detected),
    phaseAvailabilityGivenDetection: metric(t.phaseWidths.length, detected),
    frequencyCoverageGivenInterval: metric(t.frequencyCovered, t.frequencyWidths.length),
    phaseCoverageGivenInterval: metric(t.phaseCovered, t.phaseWidths.length),
    unconditionalFrequencyCoverage: metric(t.frequencyCovered, total),
    unconditionalPhaseCoverage: metric(t.phaseCovered, total),
    frequencyWidthHz: widths(t.frequencyWidths), phaseWidthDeg: widths(t.phaseWidths)
  };
}

const results = cells.map((cell, cellIndex) => {
  const baselineTally = tally();
  const proposedTally = tally();
  const pairedFrequency = [];
  const pairedPhase = [];
  const discoveryReasons = {};
  let detected = 0;
  let validated = 0;
  let directAbstentions = 0;
  // Separate random streams by cell and trial, so one branch cannot advance another branch's inputs.
  for (let trial = 0; trial < trials; trial++) {
    const seedForTrial = (seed ^ Math.imul(1 + cellIndex, 0x9e3779b1) ^ Math.imul(1 + trial, 0x85ebca77)) >>> 0;
    const [a, b] = simulate(cell, seededRandom(seedForTrial));
    const fitSeed = (seedForTrial ^ 0xac6e3475) >>> 0;
    const discovery = analyzeSpectrum(a);
    if (discovery.frequencyHz !== null) {
      detected++;
      if (Math.abs(discovery.frequencyHz - cell.hz) <= 1.5 * rateHz / (scheduled - 1)) validated++;
      const before = collect(baselineTally, baseline(a, b, discovery.frequencyHz, { seed: fitSeed }), cell);
      const after = collect(proposedTally, jointBootstrap(a, b, discovery.frequencyHz, { seed: fitSeed }), cell);
      if (before.frequencyWidth !== null && after.frequencyWidth !== null) pairedFrequency.push([before.frequencyWidth, after.frequencyWidth]);
      if (before.phaseWidth !== null && after.phaseWidth !== null) pairedPhase.push([before.phaseWidth, after.phaseWidth]);
    } else increment(discoveryReasons, discovery.reason ?? 'UNKNOWN');
    // Direct known-branch injection is limited to negative gate diagnostics, never positive evaluation.
    if (cell.negative && jointBootstrap(a, b, cell.hz, { seed: fitSeed }).frequencyCi95Hz === null) directAbstentions++;
  }
  const old = summarize(baselineTally, detected, trials);
  const current = summarize(proposedTally, detected, trials);
  const ratio = values => values.length ? q(values.map(pair => pair[1]), 0.5) / q(values.map(pair => pair[0]), 0.5) : null;
  const pairMatchedWidthRatios = { frequency: ratio(pairedFrequency), phase: ratio(pairedPhase),
    frequencyPairs: pairedFrequency.length, phasePairs: pairedPhase.length };
  const acceptance = plan.acceptance;
  const inBand = x => x !== null && x >= acceptance.positiveConditionalCoverageFrequencyAndPhase[0] &&
    x <= acceptance.positiveConditionalCoverageFrequencyAndPhase[1];
  const checks = cell.negative ? {
    directAbstention: directAbstentions / trials >=
      (cell.negative === 'outage' ? acceptance.minimumOutageAbstention : acceptance.minimumNegativeModelAbstention)
  } : {
    frequencyAvailability: current.frequencyAvailabilityGivenDetection.rate >= acceptance.minimumPositiveAvailabilityAmongDetected,
    phaseAvailability: current.phaseAvailabilityGivenDetection.rate >= acceptance.minimumPositiveAvailabilityAmongDetected,
    frequencyCoverage: inBand(current.frequencyCoverageGivenInterval.rate),
    phaseCoverage: inBand(current.phaseCoverageGivenInterval.rate),
    unconditionalFrequencyCoverage: current.unconditionalFrequencyCoverage.rate >= acceptance.minimumPositiveUnconditionalCoverageFrequencyAndPhase,
    unconditionalPhaseCoverage: current.unconditionalPhaseCoverage.rate >= acceptance.minimumPositiveUnconditionalCoverageFrequencyAndPhase,
    frequencyWidth: pairMatchedWidthRatios.frequency !== null &&
      pairMatchedWidthRatios.frequency <= acceptance.maximumMedianWidthRatioForPairMatchedSupportAgainstBaseline,
    phaseWidth: pairMatchedWidthRatios.phase !== null &&
      pairMatchedWidthRatios.phase <= acceptance.maximumMedianWidthRatioForPairMatchedSupportAgainstBaseline
  };
  const row = { ...cell, detected: metric(detected, trials), accuratelyDetected: metric(validated, trials),
    discoveryReasons, baseline: old, current, pairMatchedWidthRatios,
    ...(cell.negative ? { directAbstention: metric(directAbstentions, trials) } : {}), checks };
  console.log(JSON.stringify({ cell: row.id, detected, ...checks, current: [current.frequencyAvailability.count,
    current.phaseAvailability.count, current.frequencyCoverageGivenInterval.rate, current.phaseCoverageGivenInterval.rate],
    ratios: pairMatchedWidthRatios }));
  return row;
});

const sources = ['src/dsp/spectral/index.ts', 'src/dsp/spectral/tone.ts', 'src/dsp/statistics/index.ts',
  'src/dsp/statistics/irregular.ts', 'src/dsp/statistics/random.ts', 'scripts/calibrate-advanced-uncertainty.mjs',
  'evidence/advanced-uncertainty-plan.json'];
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
writeFileSync(output, JSON.stringify({ mode, seed: plan.seeds[mode], trialsPerCell: trials, runtime: process.version,
  baselineCommit: plan.baselineCommit, baselineHash: hash(baselinePath),
  sourceHashes: Object.fromEntries(sources.map(path => [path, hash(new URL('../' + path, import.meta.url))])),
  results, acceptancePassed: results.every(row => Object.values(row.checks).every(Boolean)) }, null, 2) + '\n');
