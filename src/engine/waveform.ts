import type { NativeAudio } from '../types'

export interface WaveformRequest {
  readonly startUs: number
  readonly endUs: number
  readonly channel: number
  readonly bins: number
}

export interface WaveformBin {
  readonly startUs: number
  readonly endUs: number
  readonly count: number
  readonly min: number | null
  readonly max: number | null
  readonly rms: number | null
}

export type WaveformResult =
  | { readonly status: 'SOURCE_AUDIO_ABSENT' | 'SOURCE_AUDIO_UNSUPPORTED' | 'NO_AUDIO_IN_WINDOW' }
  | { readonly status: 'AVAILABLE'; readonly sampleRate: number; readonly channel: number;
    readonly amplitudeUnit: 'normalized-pcm'; readonly bins: readonly WaveformBin[] }

export function validateWaveformRequest(request: WaveformRequest): void {
  const { startUs, endUs, channel, bins } = request
  if (![startUs, endUs, channel, bins].every(Number.isSafeInteger) || endUs <= startUs ||
      endUs - startUs > 30_000_000 || channel < 0 || bins < 1 || bins > 4096) {
    throw new RangeError('INVALID_WAVEFORM_REQUEST')
  }
}

/** Half-open buckets use native sample times. Empty and invalid buckets have no amplitude. */
export function summarizeWaveform(audio: NativeAudio, request: WaveformRequest, signal?: AbortSignal): WaveformResult {
  validateWaveformRequest(request)
  const { startUs, endUs, channel, bins } = request
  if (channel >= audio.channels) throw new RangeError('INVALID_AUDIO_CHANNEL')
  const rate = audio.sampleRate
  const durationUs = endUs - startUs
  const counts = new Uint32Array(bins)
  const min = new Float64Array(bins).fill(Infinity)
  const max = new Float64Array(bins).fill(-Infinity)
  const sumSquares = new Float64Array(bins)
  let total = 0
  for (const block of audio.blocks) {
    signal?.throwIfAborted()
    const samples = block.channels[channel]
    if (!samples) continue
    const startOffset = startUs - block.ptsUs
    const begin = Math.max(0, Math.ceil(startOffset * rate / 1e6))
    const end = Math.min(samples.length, Math.ceil((endUs - block.ptsUs) * rate / 1e6))
    for (let i = begin; i < end; i++) {
      const sample = samples[i]
      if (!Number.isFinite(sample)) continue
      const offsetUs = i * 1e6 / rate - startOffset
      const bin = Math.min(bins - 1, Math.max(0, Math.floor(offsetUs * bins / durationUs)))
      counts[bin]++
      total++
      min[bin] = Math.min(min[bin], sample)
      max[bin] = Math.max(max[bin], sample)
      sumSquares[bin] += sample * sample
    }
  }
  if (total === 0) return { status: 'NO_AUDIO_IN_WINDOW' }
  return { status: 'AVAILABLE', sampleRate: rate, channel, amplitudeUnit: 'normalized-pcm',
    bins: Array.from(counts, (count, i) => ({
      startUs: startUs + i * durationUs / bins,
      endUs: startUs + (i + 1) * durationUs / bins,
      count,
      min: count ? min[i] : null,
      max: count ? max[i] : null,
      rms: count ? Math.sqrt(sumSquares[i] / count) : null
    }))
  }
}
