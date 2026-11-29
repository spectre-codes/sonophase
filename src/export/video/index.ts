import { AudioSample, AudioSampleSource, BufferTarget, canEncodeAudio, canEncodeVideo, Mp4OutputFormat, Output, VideoSample, VideoSampleSource, WebMOutputFormat } from 'mediabunny';
import type { ColorFrame, MediaMetadata, MediaSource } from '../../types';
import { MediaError } from '../../media';

export interface VideoExportOptions {
  startIndex: number;
  endIndex: number;
  container: 'webm' | 'mp4';
  codec: 'vp8' | 'vp9' | 'avc';
  /** Audio is deliberately omitted only after this explicit selection. */
  audio: 'silent' | 'preserve';
  /** Required when the selected final frame has no duration in source metadata. */
  finalFrameDurationUs?: number;
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number) => void;
}

const VIDEO_BITRATE = 4_000_000;
const AUDIO_BITRATE = 128_000;
const EXPORT_ENCODERS = [
  { container: 'webm', codec: 'vp9', audioCodec: 'opus' },
  { container: 'webm', codec: 'vp8', audioCodec: 'opus' },
  { container: 'mp4', codec: 'avc', audioCodec: 'aac' }
] as const;

export type VideoExportUnavailableReason = 'VIDEO_ENCODER_UNAVAILABLE' | 'SOURCE_AUDIO_ABSENT' |
  'SOURCE_AUDIO_UNAVAILABLE' | 'AUDIO_ENCODER_UNAVAILABLE';
export type VideoExportSupport = { readonly supported: true } |
  { readonly supported: false; readonly reason: VideoExportUnavailableReason };
export interface VideoExportCapability {
  readonly container: VideoExportOptions['container'];
  readonly codec: VideoExportOptions['codec'];
  readonly audioCodec: 'opus' | 'aac';
  readonly silent: VideoExportSupport;
  readonly preserve: VideoExportSupport;
}

type ExportMetadata = Pick<MediaMetadata, 'sourceSize' | 'audio'>;
type ExportEncoder = typeof EXPORT_ENCODERS[number];

async function probeEncoder(metadata: ExportMetadata, encoder: ExportEncoder): Promise<VideoExportCapability> {
  const { width, height } = metadata.sourceSize;
  const silent: VideoExportSupport = await canEncodeVideo(encoder.codec, { width, height, bitrate: VIDEO_BITRATE }).catch(() => false)
    ? { supported: true } : { supported: false, reason: 'VIDEO_ENCODER_UNAVAILABLE' };
  if (!silent.supported) return { ...encoder, silent, preserve: silent };
  const { state, sampleRate, channels } = metadata.audio;
  if (state === 'absent') return { ...encoder, silent, preserve: { supported: false, reason: 'SOURCE_AUDIO_ABSENT' } };
  if (state !== 'available' || !sampleRate || !channels) {
    return { ...encoder, silent, preserve: { supported: false, reason: 'SOURCE_AUDIO_UNAVAILABLE' } };
  }
  const supportsAudio = await canEncodeAudio(encoder.audioCodec, { numberOfChannels: channels, sampleRate, bitrate: AUDIO_BITRATE })
    .catch(() => false);
  return { ...encoder, silent, preserve: supportsAudio ? { supported: true } : { supported: false, reason: 'AUDIO_ENCODER_UNAVAILABLE' } };
}

/** Local runtime capabilities for the source's dimensions and native audio parameters. */
export function probeVideoExportCapabilities(metadata: ExportMetadata): Promise<readonly VideoExportCapability[]> {
  return Promise.all(EXPORT_ENCODERS.map(encoder => probeEncoder(metadata, encoder)));
}

export interface ProcessedVideoExport {
  blob: Blob;
  sidecar: {
    sourceId: string;
    startIndex: number;
    endIndex: number;
    sourceStartPtsUs: number;
    timestampsUs: number[];
    durationsUs: number[];
    codec: VideoExportOptions['codec'];
    container: VideoExportOptions['container'];
    audio: 'silent' | 'preserve';
    width: number;
    height: number;
    audioCodec: 'opus' | 'aac' | null;
    audioSampleRate: number | null;
    audioChannels: number | null;
    audioFirstSourcePtsUs: number | null;
    displayOrientation: 0;
  };
}

/** Encode transformed actual frames with original relative presentation times. */
export async function exportProcessedVideo(
  source: MediaSource,
  processFrame: (original: ColorFrame) => Promise<ColorFrame> | ColorFrame,
  options: VideoExportOptions
): Promise<ProcessedVideoExport> {
  options.signal?.throwIfAborted();
  const { startIndex, endIndex } = options;
  const timeline = source.metadata.timeline.frames;
  if (options.audio !== 'silent' && options.audio !== 'preserve') throw new MediaError('UNSUPPORTED_MEDIA', 'Select silent or preserve audio explicitly.');
  if (!Number.isInteger(startIndex) || !Number.isInteger(endIndex) || startIndex < 0 || endIndex >= timeline.length || startIndex > endIndex) throw new MediaError('OUT_OF_RANGE', 'Invalid export interval.');
  if (endIndex - startIndex + 1 > 300) throw new MediaError('WINDOW_TOO_LARGE', 'Export is limited to 300 frames.');
  const encoder = EXPORT_ENCODERS.find(candidate => candidate.container === options.container && candidate.codec === options.codec);
  if (!encoder) throw new MediaError('UNSUPPORTED_MEDIA', 'Codec and container are incompatible.');
  const { width, height } = source.metadata.sourceSize;
  const basePts = timeline[startIndex].ptsUs;
  if (options.container === 'webm') {
    let previousMilliseconds = -1;
    for (let index = startIndex; index <= endIndex; index++) {
      // The muxer's WebM timecode scale is 1 ms. Refuse to merge two distinct source times.
      const milliseconds = Math.round((timeline[index].ptsUs - basePts) / 1000);
      if (milliseconds <= previousMilliseconds) {
        throw new MediaError('INVALID_TIMESTAMPS', 'Distinct source frame times cannot be represented in WebM.');
      }
      previousMilliseconds = milliseconds;
    }
  }
  const capability = await probeEncoder(source.metadata, encoder);
  options.signal?.throwIfAborted();
  const mode = capability[options.audio];
  if (!mode.supported) {
    if (mode.reason === 'VIDEO_ENCODER_UNAVAILABLE') throw new MediaError('UNSUPPORTED_VIDEO_CODEC', 'The runtime cannot encode the requested video configuration.');
    if (mode.reason === 'AUDIO_ENCODER_UNAVAILABLE') throw new MediaError('UNSUPPORTED_MEDIA', 'The runtime cannot encode audio with the requested container.');
    throw new MediaError('UNSUPPORTED_MEDIA', 'Audio cannot be preserved from this source.');
  }
  const lastDuration = timeline[endIndex].durationUs > 0 ? timeline[endIndex].durationUs : options.finalFrameDurationUs;
  if (!Number.isSafeInteger(lastDuration) || !lastDuration || lastDuration <= 0) throw new MediaError('INVALID_TIMESTAMPS', 'A positive final frame duration is required.');
  const endPts = timeline[endIndex].ptsUs + lastDuration;
  const audio = options.audio === 'preserve' ? await source.audio(options.signal, { startUs: basePts, endUs: endPts }) : null;
  if (options.audio === 'preserve' && (!audio || audio.blocks.length === 0)) throw new MediaError('UNSUPPORTED_MEDIA', 'Audio cannot be preserved from this source and interval.');
  const { audioCodec } = encoder;
  options.signal?.throwIfAborted();
  const target = new BufferTarget();
  const output = new Output({ target, format: options.container === 'webm' ? new WebMOutputFormat() : new Mp4OutputFormat() });
  const video = new VideoSampleSource({ codec: options.codec, bitrate: VIDEO_BITRATE });
  output.addVideoTrack(video);
  const audioSource = audio ? new AudioSampleSource({ codec: audioCodec, bitrate: AUDIO_BITRATE }) : null;
  if (audioSource) output.addAudioTrack(audioSource);
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const timestampsUs: number[] = [];
  let activeStreams: Promise<unknown>[] = [];
  let audioFirstSourcePtsUs: number | null = null;
  const durationsUs: number[] = [];
  const cancelOutput = () => { if (output.state !== 'finalized') void output.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancelOutput, { once: true });
  try {
    signal.throwIfAborted();
    await output.start();
    async function *individualFrames() {
      for (let index = startIndex; index <= endIndex; index++) yield await source.frame(index, signal);
    }
    const writeVideo = async () => {
      let index = startIndex;
      const originals = source.colorFrames?.(startIndex, endIndex, signal) ?? individualFrames();
      for await (const original of originals) {
        signal.throwIfAborted();
        const frame = await processFrame(original);
        if (frame.index !== index || frame.ptsUs !== timeline[index]?.ptsUs || frame.ptsUs !== original.ptsUs ||
            frame.width !== width || frame.height !== height || frame.rgba.length !== width * height * 4) {
          throw new MediaError('DECODE_FAILED', 'Processed frame geometry or presentation timestamp changed.');
        }
        const durationUs = original.durationUs > 0 ? original.durationUs : index === endIndex ? options.finalFrameDurationUs : undefined;
        if (!Number.isSafeInteger(durationUs) || !durationUs || durationUs <= 0) throw new MediaError('INVALID_TIMESTAMPS', 'A positive frame duration is required for every exported frame.');
        const pts = frame.ptsUs - basePts;
        const sample = new VideoSample(frame.rgba, { format: 'RGBA', codedWidth: width, codedHeight: height, timestamp: pts / 1_000_000, duration: durationUs / 1_000_000 });
        try { await video.add(sample); } finally { sample.close(); }
        timestampsUs.push(pts);
        durationsUs.push(durationUs);
        options.onProgress?.(index - startIndex + 1, endIndex - startIndex + 1);
        index++;
      }
      if (index !== endIndex + 1) throw new MediaError('DECODE_FAILED', 'Export frame stream is incomplete.');
      video.close();
    };
    const writeAudio = async () => {
      if (!audio || !audioSource) return;
      for (const block of audio.blocks) {
        signal.throwIfAborted();
        const blockFrames = block.channels[0]?.length ?? 0;
        if (block.channels.length !== audio.channels || block.channels.some(channel => channel.length !== blockFrames)) throw new MediaError('DECODE_FAILED', 'Audio channel data are inconsistent.');
        const start = Math.max(0, Math.ceil((basePts - block.ptsUs) * audio.sampleRate / 1_000_000));
        const end = Math.min(blockFrames, Math.ceil((endPts - block.ptsUs) * audio.sampleRate / 1_000_000));
        if (end <= start) continue;
        const frames = end - start;
        const planar = new Float32Array(frames * audio.channels);
        block.channels.forEach((channel, index) => planar.set(channel.subarray(start, end), index * frames));
        const timestamp = (block.ptsUs - basePts) / 1_000_000 + start / audio.sampleRate;
        audioFirstSourcePtsUs ??= basePts + Math.round(timestamp * 1_000_000);
        const sample = new AudioSample({ data: planar, format: 'f32-planar', numberOfChannels: audio.channels, sampleRate: audio.sampleRate, timestamp });
        try { await audioSource.add(sample); } finally { sample.close(); }
      }
      if (audioFirstSourcePtsUs === null) {
        throw new MediaError('UNSUPPORTED_MEDIA', 'Audio does not overlap the selected video interval.');
      }
      audioSource.close();
    };
    activeStreams = [writeVideo(), writeAudio()];
    await Promise.all(activeStreams);
    signal.throwIfAborted();
    await output.finalize();
    signal.throwIfAborted();
    if (!target.buffer) throw new MediaError('DECODE_FAILED', 'Encoder finalized without output bytes.');
    return {
      blob: new Blob([target.buffer], { type: options.container === 'webm' ? 'video/webm' : 'video/mp4' }),
      sidecar: { sourceId: source.metadata.id, startIndex, endIndex, sourceStartPtsUs: basePts, timestampsUs, durationsUs, codec: options.codec, container: options.container, audio: options.audio, width, height, audioCodec: audio ? audioCodec : null,
        audioSampleRate: audio?.sampleRate ?? null, audioChannels: audio?.channels ?? null, audioFirstSourcePtsUs,
        displayOrientation: 0 }
    };
  } catch (error) {
    controller.abort(error);
    if (output.state !== 'finalized' && output.state !== 'canceled') await output.cancel();
    await Promise.allSettled(activeStreams);
    if (options.signal?.aborted) options.signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancelOutput);
  }
}
