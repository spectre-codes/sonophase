import { expect, it } from 'vitest'
import { nativeSpectrogram, type Spectrogram } from '../frontend/analysis-spectrogram'
import type { NativeAudio } from '../src/index'

const sampleRate = 8192
const frequencyHz = 128
const amplitude = 0.5
const startUs = 2_000_000
const endUs = 3_000_000

function sampleBlock(ptsUs: number, count: number, firstSample: number): NativeAudio['blocks'][number] {
  const tone = Float32Array.from({ length: count }, (_, i) =>
    amplitude * Math.sin(2 * Math.PI * frequencyHz * (i + firstSample) / sampleRate))
  return { ptsUs, channels: [tone, new Float32Array(count)] }
}

const audio: NativeAudio = {
  sampleRate,
  channels: 2,
  blocks: [
    sampleBlock(startUs, 1024, 0),
    sampleBlock(startUs + 125_000, 2048, 1024),
    sampleBlock(startUs + 625_000, 3072, 5120)
  ]
}

function binsAt(data: Spectrogram, timestampUs: number) {
  const column = data.timestampsUs.findIndex(time => Math.abs(time - timestampUs) < 100)
  expect(column).toBeGreaterThanOrEqual(0)
  const start = column * data.frequencyHz.length
  return {
    valid: data.valid[column],
    levels: data.levelDbfs.subarray(start, start + data.frequencyHz.length)
  }
}

it('calibrates native PCM amplitude in dBFS across contiguous packets and leaves gaps missing', () => {
  const data = nativeSpectrogram(audio, { startUs, endUs, channel: 0 })!
  expect(data).not.toBeNull()
  const tone = binsAt(data, 2_162_500)
  expect(tone.valid).toBe(1)
  const peak = Math.max(...tone.levels)
  expect(data.frequencyHz[tone.levels.indexOf(peak)]).toBe(frequencyHz)
  expect(peak).toBeCloseTo(20 * Math.log10(amplitude), 3)
  const gap = binsAt(data, 2_512_500)
  expect(gap.valid).toBe(0)
  expect(gap.levels.every(Number.isNaN)).toBe(true)
})

it('preserves measured silence independently from gaps and rejects invalid channels', () => {
  const data = nativeSpectrogram(audio, { startUs, endUs, channel: 1 })!
  expect(data).not.toBeNull()
  const silence = binsAt(data, 2_162_500)
  expect(silence.valid).toBe(1)
  expect(silence.levels.every(level => level === -Infinity)).toBe(true)
  expect(nativeSpectrogram(audio, { startUs, endUs, channel: 2 })).toBeNull()
  expect(() => nativeSpectrogram(audio, { startUs, endUs, channel: 0 }, AbortSignal.abort())).toThrow()
})
