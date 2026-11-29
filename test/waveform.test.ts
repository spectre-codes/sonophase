import { expect, it } from 'vitest'
import { summarizeWaveform } from '../src/engine/waveform'
import type { NativeAudio } from '../src/types'

const audio: NativeAudio = { sampleRate: 1000, channels: 2, blocks: [
  { ptsUs: 4_000, channels: [Float32Array.of(0, -0.5, 0.25), Float32Array.of(0, 0, 0)] },
  { ptsUs: 10_000, channels: [Float32Array.of(0.75, 0.5, 9), Float32Array.of(0, 0, 9)] }
] }

it('preserves native-time audio gaps, channel choice, and a half-open end', () => {
  const request = { startUs: 4_000, endUs: 12_000, channel: 0, bins: 4 }
  const waveform = summarizeWaveform(audio, request)
  expect(waveform).toEqual({ status: 'AVAILABLE', sampleRate: 1000, channel: 0, amplitudeUnit: 'normalized-pcm', bins: [
    { startUs: 4_000, endUs: 6_000, count: 2, min: -0.5, max: 0, rms: Math.sqrt(0.125) },
    { startUs: 6_000, endUs: 8_000, count: 1, min: 0.25, max: 0.25, rms: 0.25 },
    { startUs: 8_000, endUs: 10_000, count: 0, min: null, max: null, rms: null },
    { startUs: 10_000, endUs: 12_000, count: 2, min: 0.5, max: 0.75, rms: Math.sqrt(0.40625) }
  ] })
  const silent = summarizeWaveform(audio, { ...request, channel: 1 })
  expect(silent.status === 'AVAILABLE' && silent.bins.map(bin => bin.rms)).toEqual([0, 0, null, 0])
  expect(summarizeWaveform(audio, { ...request, startUs: 7_000, endUs: 10_000 })).toEqual({ status: 'NO_AUDIO_IN_WINDOW' })
})

it('validates pane limits and cancellation before projection', () => {
  const base = { startUs: 4_000, endUs: 12_000, channel: 0, bins: 4 }
  expect(() => summarizeWaveform(audio, { ...base, bins: 4097 })).toThrow('INVALID_WAVEFORM_REQUEST')
  expect(() => summarizeWaveform(audio, { ...base, channel: 2 })).toThrow('INVALID_AUDIO_CHANNEL')
  const abort = new AbortController()
  abort.abort()
  expect(() => summarizeWaveform(audio, base, abort.signal)).toThrow()
})
