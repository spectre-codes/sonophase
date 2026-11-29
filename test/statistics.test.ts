import { describe, expect, it } from 'vitest';
import type { NativeAudio } from '../src/types.ts';
import { audioSpectrum, prepareWelchAudio, resolveAlias } from '../src/dsp/acoustic/index.ts';
import { analyzeSpectrum, fft, fitTone } from '../src/dsp/spectral/index.ts';
import { compareBootstrap, jointBootstrap, wrapDegrees } from '../src/dsp/statistics/index.ts';
import { seededRandom } from '../src/dsp/statistics/random.ts';

const tau = 2 * Math.PI;
const timeOrigin = 17_350_000;

function motion(
  hz: number, phase = 0, envelopeHz = 0, jitter = 0, sigma = 0.008, seed = 34056,
) {
  const rng = seededRandom(seed);
  const timestampsUs = Float64Array.from({ length: 240 }, (_, i) =>
    timeOrigin + Math.round((i + (i ? jitter * (2 * rng.uniform() - 1) : 0)) / 60 * 1e6),
  );
  const values = timestampsUs.map((pts) => {
    const t = (pts - timeOrigin) / 1e6;
    return 0.45 * (1 + 0.5 * Math.sin(tau * envelopeHz * t)) * Math.cos(tau * hz * t + phase) + sigma * rng.gaussian();
  });
  return { timestampsUs, values };
}

function sound(tones: { hz: number; amp: number; modulation?: number }[], fs = 48_000, offsetUs = 0): NativeAudio {
  const y = Float32Array.from({ length: Math.round(4 * fs) }, (_, i) => {
    const t = i / fs + offsetUs / 1e6;
    return tones.reduce((sum, { hz, amp, modulation }) =>
      sum + amp * (1 + 0.5 * Math.sin(tau * (modulation ?? 0) * t)) * Math.sin(tau * hz * t), 0);
  });
  return { sampleRate: fs, channels: 2, blocks: [{ ptsUs: timeOrigin + offsetUs, channels: [y.map((x) => -x), y] }] };
}

describe('exact-time tone discovery, signed phase, and bootstrap', () => {
  it('agrees with the direct complex transform below 1e-10', () => {
    const n = 32;
    const real = Float64Array.from({ length: n }, (_, k) => 0.2 * k + Math.sin(k * 4.18));
    const imaginary = real.map((_, k) => Math.cos(k * 2.27));
    const inputR = real.slice();
    const inputI = imaginary.slice();
    fft(real, imaginary);
    for (let k = 0; k < n; k++) {
      let r = 0;
      let i = 0;
      for (let s = 0; s < n; s++) {
        const c = Math.cos(-tau * k * s / n);
        const a = Math.sin(-tau * k * s / n);
        r += c * inputR[s] - a * inputI[s];
        i += a * inputR[s] + c * inputI[s];
      }
      expect(Math.hypot(real[k] - r, imaginary[k] - i)).toBeLessThan(1e-10);
    }
  });

  it.each([10, 10.25, 12.103, 14.2, 23.5])('detects blind 0.45 px motion at %s Hz', (freq) => {
    const traces = motion(freq, 1.86, 0, 0, 0.08);
    const spectrum = analyzeSpectrum(traces);
    expect(spectrum.status).toBe('DETECTED');
    expect(spectrum.frequencyHz).toBeCloseTo(freq, 1);
    expect(spectrum.falseAlarmP).toBeLessThanOrEqual(0.05);
    expect(spectrum.selected?.amplitude).toBeCloseTo(0.45, 1);
    expect(spectrum.selected?.phaseRadians).toBeCloseTo(1.86, 1);
  });

  it('detects real VFR data with missing samples and changed time origin', () => {
    const trace = motion(14.17, -2.1, 0, 0.23, 0.035);
    const valid = Uint8Array.from(trace.timestampsUs, (_, i) => Number(i % 9 !== 2));
    const result = analyzeSpectrum({ ...trace, valid });
    expect(result.uniformGrid).toBe(false);
    expect(result.originPtsUs).toBe(timeOrigin);
    expect(result.frequencyHz).toBeCloseTo(14.17, 1);
    expect(result.selected?.phaseRadians).toBeCloseTo(-2.1, 1);
    expect(result.spectrum.frequenciesHz.length).toBeGreaterThan(50);
    const gap = trace.timestampsUs.map((pts, i) => pts + (i >= 120 ? 5e6 : 0));
    expect(analyzeSpectrum({ ...trace, timestampsUs: gap }).reason).toBe('TIMESTAMP_GAPS');
    expect(analyzeSpectrum({ ...trace, timestampsUs: gap.reverse() }).reason).toBe('INVALID_TRACE_OR_TIMING');
  });

  it('fits irregular residuals across every observed interval and leaves large gaps unmeasured', () => {
    const rng = seededRandom(0xa63f1179);
    const expectedHz = 17.41;
    let accurate = 0;
    let timingAbstentions = 0;
    for (let replicate = 0; replicate < 40; replicate++) {
      const timestampsUs = Float64Array.from({ length: 240 }, (_, i) =>
        12_000_000 + Math.round((i + (i ? 0.24 * (2 * rng.uniform() - 1) : 0)) * 1e6 / 60));
      const noise = timestampsUs.map(() => 0.06 * rng.gaussian());
      const phase = tau * rng.uniform();
      const values = timestampsUs.map((pts, i) =>
        0.5 * Math.cos(tau * expectedHz * (pts - timestampsUs[0]) / 1e6 + phase) + noise[i]);
      const valid = Uint8Array.from(timestampsUs, (_, i) => Number(!i || rng.uniform() >= 0.12));
      const result = analyzeSpectrum({ timestampsUs, values, valid });
      if (result.reason === 'TIMESTAMP_GAPS') {
        timingAbstentions++;
        expect(result.frequencyHz).toBeNull();
      } else {
        expect(result.nullModel?.method).toBe('EXACT_TIME_GAUSSIAN_OU_PROFILE');
        if (result.frequencyHz !== null && Math.abs(result.frequencyHz - expectedHz) <= 90 / 239) accurate++;
      }
    }
    expect(accurate).toBe(38);
    expect(timingAbstentions).toBe(2);
  }, 20_000);

  it('fits the transition model when no observed intervals match the nominal period', () => {
    const rng = seededRandom(0xb651d080);
    const timestampsUs = Float64Array.from({ length: 200 }, (_, i) =>
      timeOrigin + Math.round((i + (i % 2 ? 0.30 : 0)) * 1e6 / 60));
    let residual = 0.075 * rng.gaussian();
    const values = timestampsUs.map((pts, i) => {
      if (i) {
        const decay = 0.62 ** ((pts - timestampsUs[i - 1]) * 60 / 1e6);
        residual = residual * decay + 0.075 * Math.sqrt(1 - decay ** 2) * rng.gaussian();
      }
      return 0.47 * Math.cos(tau * 13.83 * (pts - timeOrigin) / 1e6 - 0.6) + residual;
    });
    const result = analyzeSpectrum({ timestampsUs, values });
    expect(result.nullModel?.method).toBe('EXACT_TIME_GAUSSIAN_OU_PROFILE');
    expect(result.nullModel?.rho).toBeGreaterThan(0.40);
    expect(result.nullModel?.rho).toBeLessThan(0.82);
    expect(result.frequencyHz).toBeCloseTo(13.83, 1);
  });

  it('withholds strongly alternating residuals outside a continuous-time OU model', () => {
    const random = seededRandom(0x8326c3);
    const timestampsUs = Float64Array.from({ length: 240 }, (_, i) =>
      Math.round((i + (i ? 0.20 * (2 * random.uniform() - 1) : 0)) * 1e6 / 60));
    let state = 0;
    const values = timestampsUs.map(() => state = -0.72 * state + 0.06 * random.gaussian());
    const result = analyzeSpectrum({ timestampsUs, values });
    expect(result.reason).toBe('NULL_MODEL_UNSUPPORTED');
    expect(result.frequencyHz).toBeNull();
  });

  it('retains multiple discovery peaks and labels only the global test winner detected', () => {
    const trace = motion(11.4, 0.1, 0, 0, 0.04);
    const second = motion(13.0, -1.6, 0, 0, 0.04, 3307);
    trace.values.forEach((value, i) => { trace.values[i] = value + second.values[i] * 0.38; });
    const result = analyzeSpectrum(trace);
    expect(result.candidates.some((point) => Math.abs(point.frequencyHz - 13.0) < 0.06)).toBe(true);
    expect(result.candidates.filter((item) => item.detected)).toHaveLength(1);
    expect(result.frequencyHz).toBeCloseTo(11.4, 1);
  });

  it('withholds constant, linear-trend, and insufficient-timing measurements', () => {
    const example = motion(10);
    expect(analyzeSpectrum({ ...example, values: example.values.fill(0) }).reason).toBe('NO_RESOLVABLE_VARIATION');
    expect(analyzeSpectrum({
      ...example, values: example.timestampsUs.map((pts) => 0.014 * (pts - timeOrigin) / 1e6),
    }).reason).toBe('NO_RESOLVABLE_VARIATION');
    expect(analyzeSpectrum({
      timestampsUs: example.timestampsUs.slice(0, 30), values: example.values.slice(0, 30),
    }).reason).toBe('INSUFFICIENT_SAMPLES');
  });

  it('re-estimates both frequency and wrap-safe paired phase in each bootstrap replicate', () => {
    const a = motion(14.37, 0.05, 0, 0, 0.025, 471);
    const b = motion(14.37, 0.05 + 179.2 * Math.PI / 180, 0, 0, 0.025, 109);
    const detected = analyzeSpectrum(a);
    const uq = jointBootstrap(a, b, detected.frequencyHz!, { phaseSystematicBoundDegrees: 0 });
    expect(uq.status).toBe('AVAILABLE');
    expect(uq.phaseStatus).toBe('AVAILABLE');
    expect(uq.replicateCount).toBe(200);
    expect(new Set(uq.frequencyReplicatesHz).size).toBeGreaterThan(150);
    expect(Math.abs(wrapDegrees(uq.phaseDegrees! - 179.2))).toBeLessThan(2);
    expect(uq.phaseHalfWidth95Degrees).toBeLessThan(3);
    expect(uq.phaseReplicatesDegrees.some((p) => p < -179)).toBe(true);
    expect(uq.phaseReplicatesDegrees.some((p) => p > 179)).toBe(true);

    const stronger = motion(14.72, -0.2, 0, 0, 0.025, 4997);
    const after = jointBootstrap(stronger, null, analyzeSpectrum(stronger).frequencyHz!);
    const comparison = compareBootstrap(uq, after);
    expect(comparison.status).toBe('SHIFT_DETECTED');
    expect(comparison.shiftHz).toBeCloseTo(0.35, 1);
    expect(comparison.phaseStatus).toBe('INSUFFICIENT_UNCERTAINTY');
    const matchedSelf = compareBootstrap(uq, uq, 'MATCHED_REPLICATES');
    expect(matchedSelf.shiftCi95Hz).toEqual([0, 0]);
    expect(matchedSelf.status).toBe('NO_SIGNIFICANT_SHIFT');
  });

  it('withholds phase for a near-zero trace at the detected primary frequency', () => {
    const a = motion(14.37, Math.PI, 0, 0, 0.025);
    const b = motion(14.37, 0.05, 0, 0, 0, 507);
    const rng = seededRandom(3974191);
    b.values.forEach((sample, i) => { b.values[i] = sample * 0.002 + rng.gaussian() * 0.04; });
    const result = jointBootstrap(a, b, analyzeSpectrum(a).frequencyHz!);
    expect(result.phaseDegrees).toBeNull();
    expect(result.phaseStatus).not.toBe('AVAILABLE');
  });
});

describe('native PCM and conditional optical–audio association', () => {
  it.each([44_100, 48_000])('keeps native %i Hz PCM, avoids downmix cancellation and decimation aliases', (sampleRate) => {
    const pcm = sound([{ hz: 318.78, amp: 0.35 }, { hz: 1_091, amp: 0.60 }, { hz: 93.4, amp: 0.22 }], sampleRate, 21_031);
    const spectrum = audioSpectrum(pcm, 1);
    expect(spectrum.status).toBe('AVAILABLE');
    expect(spectrum.sampleRateHz).toBe(sampleRate);
    expect(spectrum.channel).toBe(1);
    expect(spectrum.candidates[0].frequencyHz).toBeCloseTo(318.78, 1);
    expect(spectrum.candidates[1].frequencyHz).toBeCloseTo(93.4, 1);
    expect(spectrum.candidates.some(({ frequencyHz }) => Math.abs(frequencyHz - 131) < 2)).toBe(false);
    expect(audioSpectrum({ ...pcm, channels: 1, blocks: [{ ptsUs: 0, channels: [new Float32Array(sampleRate)] }] }).status)
      .toBe('SILENT_AUDIO');
  });

  it('distinguishes associated modulation from independent modulation and never infers a radiating component', () => {
    const tone = 87.37;
    const optical = motion(tone, 0.43, 0.85);
    const sameDriver = motion(tone, -1.59, 0.85);
    const spec = analyzeSpectrum(optical);
    const audio = sound([{ hz: tone, amp: 0.42, modulation: 0.85 }], 48_000, 45_000);
    const linked = resolveAlias(optical, spec, audio, 4);
    expect(linked.status).toBe('AUDIO_GUIDED_SUPER_NYQUIST_LOCKED');
    expect(linked.conditionalFrequencyHz).toBeCloseTo(tone, 2);
    expect(linked.selected?.foldSign).toBe(1);
    expect(linked.association?.gammaSquared).toBeGreaterThan(0.8);
    expect(resolveAlias(sameDriver, analyzeSpectrum(sameDriver), audio, 4).association?.interpretation)
      .toBe('NARROWBAND_ASSOCIATION_SHARED_EXCITATION_POSSIBLE');

    const unrelated = sound([{ hz: tone, amp: 0.42, modulation: 1.52 }]);
    expect(resolveAlias(optical, spec, unrelated, 4).status).toBe('OPTICAL_AUDIO_MISMATCH');
    const gapAudio: NativeAudio = {
      ...audio,
      blocks: [
        { ptsUs: audio.blocks[0].ptsUs, channels: audio.blocks[0].channels.map((samples) => samples.slice(0, 16_000)) },
        { ptsUs: audio.blocks[0].ptsUs + 650_000, channels: audio.blocks[0].channels.map((samples) => samples.slice(31_200, 47_200)) },
      ],
    };
    expect(prepareWelchAudio(optical.timestampsUs, gapAudio, tone, 27.37).status).toBe('TOO_FEW_SEGMENTS');
  });

  it('preserves optical baseband on collisions and known exposure failures, including negative aliases', () => {
    const optical = motion(91, 1.35);
    const spectrum = analyzeSpectrum(optical);
    const mono = sound([{ hz: 91, amp: 0.42 }]);
    const alias = resolveAlias(optical, spectrum, mono, 4);
    expect(alias.status).toBe('CONDITIONAL_STATIONARY_TONE_MATCH');
    expect(alias.association?.gammaSquared).toBeNull();
    expect(alias.selected?.foldSign).toBe(-1);
    expect(alias.opticalBasebandHz).toBeCloseTo(29, 1);
    expect(fitTone(optical, spectrum.frequencyHz!)?.phaseRadians).toBeCloseTo(-1.35, 1);
    expect(alias.fit?.phaseRadians).toBeCloseTo(1.35, 1);

    expect(resolveAlias(optical, spectrum, mono).status).toBe('EXPOSURE_UNKNOWN');
    expect(resolveAlias(optical, spectrum, mono, 1000 / 91).status).toBe('EXPOSURE_NULL_PROXIMITY');
    const two = sound([{ hz: 91, amp: 0.42 }, { hz: 31, amp: 0.31 }]);
    const collided = resolveAlias(optical, spectrum, two, 4);
    expect(collided.status).toBe('AMBIGUOUS_ALIAS_CANDIDATES');
    expect(collided.opticalBasebandHz).toBeCloseTo(29, 1);
    expect(collided.conditionalFrequencyHz).toBeNull();

    const staticTrace = { ...optical, values: optical.values.map(() => 0.45) };
    const stroboscopicAudio = sound([{ hz: 120, amp: 0.5 }]);
    expect(resolveAlias(staticTrace, analyzeSpectrum(staticTrace), stroboscopicAudio, 4).status).toBe('STROBOSCOPIC_DC_LOCK');
  });
});
