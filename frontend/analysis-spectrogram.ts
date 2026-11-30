import type { NativeAudio, WaveformRequest } from '../src/index'
import { fft, nextPowerOfTwo } from '../src/dsp/spectral/fft'
import { hann } from '../src/dsp/spectral/tone'

export interface Spectrogram {
  readonly channel: number
  readonly sampleRateHz: number
  readonly windowSamples: number
  readonly intervalUs: readonly [number, number]
  readonly frequencyHz: Float64Array
  readonly timestampsUs: Float64Array
  readonly valid: Uint8Array
  /** Column-major single-sided amplitude in dBFS. Silence is -Infinity and missing observations are NaN. */
  readonly levelDbfs: Float32Array
}

interface SampleRun {
  ptsUs: number
  count: number
  blocks: { start: number; values: Float32Array }[]
}

function sampleRuns(audio: NativeAudio, channel: number): SampleRun[] | null {
  const runs: SampleRun[] = []
  let current: SampleRun | undefined
  let previousPtsUs = -Infinity
  for (const block of audio.blocks) {
    const values = block.channels[channel]
    if (!values || !Number.isSafeInteger(block.ptsUs) || block.ptsUs <= previousPtsUs) return null
    previousPtsUs = block.ptsUs
    if (values.length === 0) continue
    const expected = current ? current.ptsUs + current.count * 1e6 / audio.sampleRate : -Infinity
    if (block.ptsUs < expected - 2) return null
    // Presentation timestamps are integer microseconds. Keep larger gaps as separate runs.
    if (!current || block.ptsUs > expected + 2) {
      current = { ptsUs: block.ptsUs, count: 0, blocks: [] }
      runs.push(current)
    }
    current.blocks.push({ start: current.count, values })
    current.count += values.length
  }
  return runs
}

function copyWindow(run: SampleRun, first: number, real: Float64Array, weights: Float64Array) {
  let low = 0
  let high = run.blocks.length
  while (low < high) {
    const mid = (low + high) >>> 1
    const block = run.blocks[mid]
    if (block.start + block.values.length <= first) low = mid + 1
    else high = mid
  }
  for (let written = 0, index = low; written < real.length; index++) {
    const block = run.blocks[index]
    const start = first + written - block.start
    const length = Math.min(block.values.length - start, real.length - written)
    for (let i = 0; i < length; i++) {
      const value = block.values[start + i]
      if (!Number.isFinite(value)) return false
      real[written + i] = value * weights[written + i]
    }
    written += length
  }
  return true
}

/** A display-only STFT of the selected native PCM channel. It does not contribute to engine measurements. */
export function nativeSpectrogram(
  audio: NativeAudio, request: Pick<WaveformRequest, 'startUs' | 'endUs' | 'channel'>, signal?: AbortSignal
): Spectrogram | null {
  const { sampleRate, channels } = audio
  const { startUs, endUs, channel } = request
  if (!Number.isFinite(sampleRate) || sampleRate < 1000 || sampleRate > 384_000 ||
      !Number.isInteger(channel) || channel < 0 || channel >= channels ||
      !Number.isSafeInteger(startUs) || !Number.isSafeInteger(endUs) || endUs <= startUs) return null

  const durationUs = endUs - startUs
  const possibleSamples = Math.floor(durationUs * sampleRate / 1e6)
  if (possibleSamples < 128) return null
  const runs = sampleRuns(audio, channel)
  if (!runs?.length) return null

  const targetWindowSamples = nextPowerOfTwo(Math.ceil(sampleRate / 12))
  const availableWindowSamples = 2 ** Math.floor(Math.log2(possibleSamples))
  const windowSamples = Math.min(8192, targetWindowSamples, availableWindowSamples)
  const stepHz = sampleRate / windowSamples
  const rowCount = Math.floor(Math.min(4000, sampleRate / 2) / stepHz) + 1
  const columnCount = Math.min(144, Math.ceil(durationUs / 25_000))
  const timestampsUs = Float64Array.from({ length: columnCount }, (_, index) => startUs + (index + 0.5) * durationUs / columnCount)
  const frequencyHz = Float64Array.from({ length: rowCount }, (_, index) => index * stepHz)
  const levelDbfs = new Float32Array(columnCount * rowCount).fill(NaN)
  const valid = new Uint8Array(columnCount)
  const weights = hann(windowSamples)
  const weightSum = weights.reduce((total, weight) => total + weight, 0)
  const real = new Float64Array(windowSamples)
  const imag = new Float64Array(windowSamples)
  const samplePeriodUs = 1e6 / sampleRate
  for (let column = 0, runIndex = 0; column < columnCount; column++) {
    signal?.throwIfAborted()
    const target = timestampsUs[column]
    while (runIndex < runs.length && target >= runs[runIndex].ptsUs + runs[runIndex].count * samplePeriodUs) runIndex++
    const run = runs[runIndex]
    if (!run) break
    const first = Math.round((target - run.ptsUs) / samplePeriodUs - (windowSamples - 1) / 2)
    const t0 = run.ptsUs + first * samplePeriodUs
    const t1 = t0 + (windowSamples - 1) * samplePeriodUs
    if (first < 0 || first + windowSamples > run.count || t0 < startUs || t1 >= endUs) continue
    if (!copyWindow(run, first, real, weights)) continue
    imag.fill(0)
    fft(real, imag)
    for (let row = 0; row < rowCount; row++) {
      const scale = row === 0 || row === windowSamples / 2 ? 1 : 2
      levelDbfs[column * rowCount + row] = 20 * Math.log10(scale * Math.hypot(real[row], imag[row]) / weightSum)
    }
    valid[column] = 1
    timestampsUs[column] = (t0 + t1) / 2
  }

  return { channel, sampleRateHz: sampleRate, windowSamples, intervalUs: [startUs, endUs], frequencyHz, timestampsUs, valid, levelDbfs }
}
