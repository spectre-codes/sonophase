import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { analyzeSecondarySpectrum } from '../src/dsp/spectral/secondary.ts';
import { seededRandom } from '../src/dsp/statistics/random.ts';

const mode = process.argv[2] ?? 'development';
const output = process.argv[3] ?? `evidence/advanced-secondary-${mode}.json`;
if (mode !== 'development' && mode !== 'holdout') throw new Error('Expected development or holdout');
const seed = mode === 'development' ? 0x6281eaf9 : 0xe914612d;
const args = process.argv.slice(4);
if (mode === 'holdout' && args.length) throw new Error('Holdout evaluates every predeclared cell');
const controls = [
  { id: 'white-no-tone', primaryAmplitude: 0 },
  { id: 'strong-ar-no-tone', primaryAmplitude: 0, rho: 0.85 },
  { id: 'negative-ar-no-tone', primaryAmplitude: 0, rho: -0.68 },
  { id: 'irregular-ou-no-tone', primaryAmplitude: 0, rho: 0.82, jitter: 0.23, missing: 0.07 },
  { id: 'stationary-carrier' },
  { id: 'colored-carrier', rho: 0.80 },
  { id: 'irregular-colored-carrier', rho: 0.76, jitter: 0.23, missing: 0.07 },
  { id: 'linear-drift', trend: 0.18 },
  { id: 'curved-drift', trend: 0.16, curvature: 0.10, rho: 0.45 },
  { id: 'quantized-observation', quantize: true },
  { id: 'flicker-like-square-carrier', square: true },
  { id: 'amplitude-modulation', envelopeHz: 0.91 },
  { id: 'far-symmetric-sidebands', envelopeHz: 4.17 },
  { id: 'harmonic', amplitude: 0.15, secondaryHz: 24.18 },
  { id: 'close-unresolved-two-tone', amplitude: 0.14, secondaryHz: 12.30 },
  { id: 'below-effect-secondary', amplitude: 0.014, secondaryHz: 18.38 },
  { id: 'unobserved-sideband-mirror', amplitude: 0.15, primaryHz: 6.2, secondaryHz: 16.4 },
  { id: 'timing-outage', amplitude: 0.30, secondaryHz: 18.38, outage: true },
  { id: 'strong-two-tone', amplitude: 0.22, secondaryHz: 18.38, positive: true },
  { id: 'moderate-two-tone', amplitude: 0.10, secondaryHz: 18.38, positive: true },
  { id: 'irregular-colored-two-tone', amplitude: 0.12, secondaryHz: 18.38, rho: 0.52, jitter: 0.20, missing: 0.07, positive: true },
  { id: 'reverse-order-frequencies', amplitude: 0.14, primaryHz: 17.12, secondaryHz: 7.86, rho: -0.35, positive: true },
  { id: 'regular-folded-harmonic', amplitude: 0.15, primaryHz: 14, secondaryHz: 18 },
];

function makeTrial(random, control) {
  const tau = 2 * Math.PI;
  const timestampsUs = Float64Array.from({ length: 240 }, (_, i) =>
    12_000_000 + Math.round((i + (i ? (control.jitter ?? 0) * (2 * random.uniform() - 1) : 0)) * 1e6 / 60));
  const phaseA = tau * random.uniform();
  const phaseB = tau * random.uniform();
  const sigma = 0.075;
  const primaryHz = control.primaryHz ?? 12.09;
  const rho = control.rho ?? 0;
  let noise = 0;
  const values = timestampsUs.map((pts, i) => {
    const t = (pts - timestampsUs[0]) / 1e6;
    const a = i ? (rho < 0 ? rho : rho ** ((pts - timestampsUs[i - 1]) / 1e6 * 60)) : 0;
    noise = a * noise + sigma * Math.sqrt(1 - a * a) * random.gaussian();
    const envelope = control.envelopeHz ? 1 + 0.52 * Math.cos(tau * control.envelopeHz * t) : 1;
    const cosine = Math.cos(tau * primaryHz * t + phaseA);
    const primary = (control.primaryAmplitude ?? 0.5) * envelope * (control.square ? Math.sign(cosine) : cosine);
    const second = control.secondaryHz ? control.amplitude * Math.cos(tau * control.secondaryHz * t + phaseB) : 0;
    const value = primary + second + noise + (control.trend ?? 0) * t + (control.curvature ?? 0) * (t - 2) ** 2;
    return control.quantize ? Math.round(value / 0.10) * 0.10 : value;
  });
  const valid = control.missing || control.outage ? Uint8Array.from(timestampsUs, (_, i) =>
    Number(i === 0 || (!control.outage || i < 85 || i > 93) && random.uniform() >= (control.missing ?? 0))) : undefined;
  return { timestampsUs, values, valid };
}

function wilson(k, n) {
  if (n === 0) return null;
  const p = k / n;
  const z = 1.959963984540054;
  const denominator = 1 + z * z / n;
  const center = (p + z * z / (2 * n)) / denominator;
  const half = z * Math.sqrt((p * (1 - p) + z * z / (4 * n)) / n) / denominator;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

const sourcePaths = [
  'src/dsp/spectral/secondary.ts', 'src/dsp/spectral/secondary-noise.ts',
  'src/dsp/spectral/tone.ts', 'src/dsp/statistics/random.ts', 'scripts/calibrate-secondary-advanced.mjs',
];
const hashes = Object.fromEntries(sourcePaths.map(path => [
  path, createHash('sha256').update(readFileSync(new URL('../' + path, import.meta.url))).digest('hex'),
]));
const rows = [];
const started = performance.now();
for (const [index, control] of controls.entries()) {
  if (args.length && !args.includes(control.id)) continue;
  // Stable independent streams let a development cell be reproduced by name.
  const random = seededRandom(seed ^ Math.imul(index + 1, 0x9e3779b1));
  const trials = mode === 'development' ? 24 : control.positive ? 80 : 200;
  const reasons = {};
  let accepted = 0;
  let accurate = 0;
  let jointlyCovered = 0;
  const estimates = [];
  for (let trial = 0; trial < trials; trial++) {
    const { timestampsUs, values, valid } = makeTrial(random, control);
    const result = analyzeSecondarySpectrum({ timestampsUs, values, valid });
    if (result.status !== 'SUPPORTED') {
      reasons[result.reason] = (reasons[result.reason] ?? 0) + 1;
      continue;
    }
    accepted++;
    const [primary, secondary] = result.modes;
    const truePrimary = control.primaryHz ?? 12.09;
    const trueSecondary = control.secondaryHz ?? null;
    const primaryError = primary.frequencyHz - truePrimary;
    const secondaryError = trueSecondary === null ? null : secondary.frequencyHz - trueSecondary;
    const width = secondary.nominalJoint95Hz[1] - secondary.nominalJoint95Hz[0];
    const covers = control.positive && [primary, secondary].every((measurement, i) => {
      const expected = i === 0 ? truePrimary : trueSecondary;
      return measurement.nominalJoint95Hz[0] <= expected && measurement.nominalJoint95Hz[1] >= expected;
    });
    if (covers) jointlyCovered++;
    const tolerance = 1.5e6 / (timestampsUs.at(-1) - timestampsUs[0]);
    if (control.positive && Math.abs(primaryError) <= tolerance && Math.abs(secondaryError) <= tolerance) accurate++;
    estimates.push({ trial, primaryError, secondaryError, width, noToneP: result.noToneP, primaryOnlyP: result.primaryOnlyP,
      jointlyCovered: Boolean(covers), bootstrapRetained: result.jointBootstrapRetained });
  }
  const k = control.positive ? accurate : accepted;
  const targetMet = control.positive ? k / trials >= 0.9 && jointlyCovered / accepted >= 0.9 : k / trials <= 0.05;
  const row = { ...control, trials, accepted, accurate, jointlyCovered,
    observedRate: k / trials, wilson95: wilson(k, trials), conditionalJointCoverage: control.positive && accepted ? jointlyCovered / accepted : null,
    unconditionalJointCoverage: control.positive ? jointlyCovered / trials : null,
    targetMet, reasons, estimates };
  rows.push(row);
  console.log(JSON.stringify({ id: control.id, trials, accepted, accurate, jointlyCovered, targetMet, reasons }));
}
writeFileSync(output, JSON.stringify({ mode, seed: '0x' + seed.toString(16), runtime: process.version, hashes,
  wallMs: Math.round(performance.now() - started), rows }, null, 2) + '\n');
