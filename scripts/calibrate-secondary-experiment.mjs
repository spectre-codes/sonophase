import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { analyzeSpectrum } from '../src/dsp/spectral/index.ts';
import { analyzeSecondarySpectrum } from './calibrate-secondary-prototype.ts';
import { seededRandom } from '../src/dsp/statistics/random.ts';

const mode = process.argv[2] ?? 'development';
if (mode !== 'development' && mode !== 'holdout') throw new RangeError('Use development or holdout');
const output = process.argv[3] ?? `evidence/hardening-statistics-secondary-${mode}.json`;
const seed = mode === 'development' ? 0x06180a77 : 0x9e1f103b;
const random = seededRandom(seed);
const primaryHz = 12.09;
const trueSecondaryHz = 18.38;
const controls = [
  { id: 'stationary-pure-tone' },
  { id: 'colored-null', rho: 0.80 },
  { id: 'irregular-colored-null', rho: 0.76, jitter: 0.23, missing: 0.04 },
  { id: 'linear-drift', trend: 0.18 },
  { id: 'quantization-modulation', quantize: true },
  { id: 'amplitude-modulation', envelopeHz: 0.91 },
  { id: 'far-symmetric-sidebands', envelopeHz: 4.17 },
  { id: 'harmonic', amplitude: 0.15, secondaryHz: 2 * primaryHz },
  { id: 'close-unresolved-two-tone', amplitude: 0.14, secondaryHz: primaryHz + 0.21 },
  { id: 'below-effect-secondary', amplitude: 0.014, secondaryHz: trueSecondaryHz },
  { id: 'strong-two-tone', amplitude: 0.22, secondaryHz: trueSecondaryHz, positive: true },
  { id: 'moderate-two-tone', amplitude: 0.10, secondaryHz: trueSecondaryHz, positive: true },
  { id: 'irregular-colored-two-tone', amplitude: 0.12, secondaryHz: trueSecondaryHz, rho: 0.52, jitter: 0.2, missing: 0.04, positive: true },
];

const controlsResults = controls.map(control => {
  const tau = 2 * Math.PI;
  const trials = mode === 'development' ? 24 : control.positive ? 80 : 200;
  const reasons = {};
  const frequencyErrorsHz = [];
  let recognized = 0;
  let accurate = 0;
  let primaryRecognized = 0;
  for (let trial = 0; trial < trials; trial++) {
    const time = Float64Array.from({ length: 240 }, (_, i) =>
      12_000_000 + Math.round((i + (i ? (control.jitter ?? 0) * (2 * random.uniform() - 1) : 0)) * 1e6 / 60));
    const phaseA = tau * random.uniform();
    const phaseB = tau * random.uniform();
    const sigma = 0.075;
    let noise = sigma * random.gaussian();
    const values = time.map((pts, i) => {
      const t = (pts - time[0]) / 1e6;
      const coefficient = i ? (control.rho ?? 0) ** ((pts - time[i - 1]) / 1e6 * 60) : 0;
      noise = coefficient * noise + sigma * Math.sqrt(1 - coefficient ** 2) * random.gaussian();
      const envelope = control.envelopeHz ? 1 + 0.52 * Math.cos(tau * control.envelopeHz * t) : 1;
      const main = 0.5 * envelope * Math.cos(tau * primaryHz * t + phaseA);
      const second = control.secondaryHz ? control.amplitude * Math.cos(tau * control.secondaryHz * t + phaseB) : 0;
      const value = main + second + noise + (control.trend ?? 0) * t;
      return control.quantize ? Math.round(value / 0.10) * 0.10 : value;
    });
    const valid = control.missing ? Uint8Array.from(time, (_, i) => Number(!i || random.uniform() >= control.missing)) : undefined;
    const trace = { timestampsUs: time, values, valid };
    const primary = analyzeSpectrum(trace);
    if (primary.status === 'DETECTED') primaryRecognized++;
    const result = analyzeSecondarySpectrum(trace, primary);
    if (result.status !== 'DETECTED') {
      const why = primary.reason ?? result.reason;
      reasons[why] = (reasons[why] ?? 0) + 1;
      continue;
    }
    recognized++;
    if (control.positive) {
      const errorHz = result.frequencyHz - control.secondaryHz;
      frequencyErrorsHz.push(errorHz);
      if (Math.abs(errorHz) <= 90 / 239) accurate++;
    }
  }
  const rate = (control.positive ? accurate : recognized) / trials;
  const z = 1.959963984540054;
  const denominator = 1 + z * z / trials;
  const center = (rate + z * z / (2 * trials)) / denominator;
  const half = z * Math.sqrt((rate * (1 - rate) + z * z / (4 * trials)) / trials) / denominator;
  return { ...control, trials, primaryRecognized, recognized, accurate, rate,
    wilson95: [Math.max(0, center - half), Math.min(1, center + half)],
    targetMet: control.positive ? rate >= 0.90 : rate <= 0.05,
    reasons, frequencyErrorsHz };
});
const paths = ['../src/dsp/spectral/index.ts', './calibrate-secondary-prototype.ts', '../src/dsp/spectral/tone.ts', import.meta.url];
const hashes = Object.fromEntries(paths.map(path => {
  const contents = readFileSync(new URL(path, import.meta.url));
  return [path === import.meta.url ? 'scripts/calibrate-secondary-experiment.mjs' : path.startsWith('./') ? 'scripts/' + path.slice(2) : path.slice(3), createHash('sha256').update(contents).digest('hex')];
}));
writeFileSync(output, JSON.stringify({ mode, seed: '0x' + seed.toString(16), runtime: process.version, hashes, controlsResults }, null, 2) + '\n');
console.log(controlsResults.map(({ id, recognized, trials, primaryRecognized, targetMet }) => ({ id, recognized, trials, primaryRecognized, targetMet })));
