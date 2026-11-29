import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { analyzeSpectrum } from '../src/dsp/spectral/index.ts';
import { analyzeSecondarySpectrum } from '../src/dsp/spectral/secondary.ts';
import { seededRandom } from '../src/dsp/statistics/random.ts';

const seed = 1234343;
const random = seededRandom(seed);
const originPtsUs = 12_000_000;
const sampleRateHz = 60;
const expectedHz = [12.09, 18.38];
const amplitude = [0.5, 0.1];
const phaseRadians = [1.18, -1.55];
const standardDeviation = 0.075;
const timestampsUs = Float64Array.from({ length: 240 }, (_, i) => originPtsUs + Math.round(i * 1e6 / sampleRateHz));
const values = timestampsUs.map(pts => expectedHz.reduce((sum, frequency, i) =>
  sum + amplitude[i] * Math.cos(2 * Math.PI * frequency * (pts - originPtsUs) / 1e6 + phaseRadians[i]),
  standardDeviation * random.gaussian(),
));
const trace = { timestampsUs, values };
const primaryOnlyPath = analyzeSpectrum(trace);
const jointPath = analyzeSecondarySpectrum(trace);
const paths = ['src/dsp/spectral/index.ts', 'src/dsp/spectral/secondary.ts', 'scripts/calibrate-secondary-example.mjs'];
const hashes = Object.fromEntries(paths.map(path => [
  path, createHash('sha256').update(readFileSync(new URL('../' + path, import.meta.url))).digest('hex'),
]));
const output = {
  seed, input: { originPtsUs, sampleRateHz, observedCount: timestampsUs.length, expectedHz, amplitude, phaseRadians, standardDeviation },
  primaryOnlyPath: { status: primaryOnlyPath.status, reason: primaryOnlyPath.reason, frequencyHz: primaryOnlyPath.frequencyHz },
  jointPath, hashes,
};
writeFileSync(process.argv[2] ?? 'evidence/advanced-secondary-example.json', JSON.stringify(output, null, 2) + '\n');
console.log(JSON.stringify({ old: output.primaryOnlyPath, new: jointPath.status, recoveredHz: jointPath.modes?.map(mode => mode.frequencyHz) }));
