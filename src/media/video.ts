import { ALL_FORMATS, AudioSampleSink, BlobSource, Input, VideoSampleSink, type VideoSample } from 'mediabunny';
import type { FrameTiming, LumaFrame, MediaMetadata, MediaSource, NativeAudio, Rect } from '../types';
import { abort, analysisSize, canvas, contentId, MediaError, sanitizedLabel, validateGeometry, validateTimestamps, type MediaOptions } from './index';

/** Opens a local container, indexing actual decoded frames in presentation order. */
export async function openVideo(blob: Blob, options: MediaOptions = {}, signal?: AbortSignal): Promise<MediaSource> {
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  try {
    if (!(await input.canRead())) throw new MediaError('UNSUPPORTED_MEDIA', 'Container cannot be parsed.');
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new MediaError('UNSUPPORTED_MEDIA', 'Container has no video track.');
    const [width, height, rotation, codec, container, codedWidth, codedHeight, flipped, aspect] = await Promise.all([
      video.getDisplayWidth(), video.getDisplayHeight(), video.getRotation(), video.getCodec(), input.getMimeType(),
      video.getCodedWidth(), video.getCodedHeight(), video.getFlip(), video.getPixelAspectRatio()
    ]);
    validateGeometry(width, height);
    if (codedWidth * codedHeight > 1920 * 1088 || Math.max(codedWidth, codedHeight) > 1920) {
      throw new MediaError('UNSUPPORTED_DIMENSIONS', 'Coded video exceeds the initial decoder envelope.');
    }
    if (!(await video.canDecode())) throw new MediaError('UNSUPPORTED_VIDEO_CODEC', 'The runtime cannot decode the video track configuration.');
    let audioTrack: Awaited<ReturnType<typeof input.getPrimaryAudioTrack>> = null;
    let audioMetadata: MediaMetadata['audio'] = { state: 'absent' };
    try {
      audioTrack = await input.getPrimaryAudioTrack();
      if (audioTrack) {
        const [capability, audioCodec, rate, channels] = await Promise.all([
          audioTrack.canDecode(), audioTrack.getCodec(), audioTrack.getSampleRate(), audioTrack.getNumberOfChannels()
        ]);
        audioMetadata = { state: capability ? 'available' : 'unsupported', ...(audioCodec ? { codec: audioCodec } : {}),
          sampleRate: rate, channels };
      }
    } catch {
      audioMetadata = { state: 'unsupported' };
    }
    const sampleRate = audioMetadata.sampleRate;
    const audioChannels = audioMetadata.channels;
    const timeline: FrameTiming[] = [];
    let visible: Rect | undefined;
    const scanner = new VideoSampleSink(video);
    for await (const sample of scanner.samples()) {
      try {
        abort(signal);
        if (sample.displayWidth !== width || sample.displayHeight !== height) throw new MediaError('INCONSISTENT_GEOMETRY', 'Video frame geometry changes within the track.');
        const { left, top, width: visibleWidth, height: visibleHeight } = sample.visibleRect;
        visible ??= { x: left, y: top, width: visibleWidth, height: visibleHeight };
        if (visible.x !== left || visible.y !== top || visible.width !== visibleWidth || visible.height !== visibleHeight) {
          throw new MediaError('INCONSISTENT_GEOMETRY', 'Video crop changes within the track.');
        }
        if (!Number.isSafeInteger(sample.microsecondDuration) || sample.microsecondDuration < 0) {
          throw new MediaError('INVALID_TIMESTAMPS', 'Decoded frame has an invalid presentation duration.');
        }
        timeline.push({ index: timeline.length, ptsUs: sample.microsecondTimestamp, durationUs: sample.microsecondDuration });
        if (timeline.length > 100000) throw new MediaError('UNSUPPORTED_MEDIA', 'Frame index exceeds the 100,000-frame resource limit.');
      } finally { sample.close(); }
    }
    if (!timeline.length) throw new MediaError('DECODE_FAILED', 'No decoded video frames.');
    validateTimestamps(timeline.map(item => item.ptsUs));
    const metadata: MediaMetadata = {
      id: await contentId([blob], signal), label: sanitizedLabel(options.label ?? 'local media'), kind: 'video', container,
      sourceSize: { width, height }, orientation: rotation, orientationSource: 'container',
      codedSize: { width: codedWidth, height: codedHeight }, codedVisibleRect: visible, flipped,
      pixelAspectRatio: { numerator: aspect.num, denominator: aspect.den }, durationUs: timeline.at(-1)!.ptsUs + timeline.at(-1)!.durationUs - timeline[0].ptsUs,
      timeline: { origin: 'decoded-pts', frames: timeline }, ...(codec ? { videoCodec: codec } : {}),
      audio: audioMetadata
    };
    let disposed = false;
    const ensure = () => { if (disposed) throw new MediaError('DISPOSED', 'Media source was disposed.'); };
    function renderColor(context: OffscreenCanvasRenderingContext2D, sample: VideoSample, timing: FrameTiming) {
      context.clearRect(0, 0, width, height);
      sample.draw(context, 0, 0, width, height);
      return { ...timing, width, height, rgba: context.getImageData(0, 0, width, height).data, colorSpace: 'srgb' as const };
    }
    function validateIndices(startIndex: number, endIndex: number) {
      if (!Number.isSafeInteger(startIndex) || !Number.isSafeInteger(endIndex) || startIndex < 0 ||
          endIndex >= timeline.length || endIndex < startIndex) {
        throw new MediaError('OUT_OF_RANGE', 'Invalid inclusive analysis window.');
      }
      if (endIndex - startIndex + 1 > 300) throw new MediaError('WINDOW_TOO_LARGE', 'Frame windows are limited to 300 frames.');
    }
    async function *samples<T>(startIndex: number, endIndex: number, signal: AbortSignal | undefined,
        map: (sample: VideoSample, timing: FrameTiming) => T) {
      ensure();
      validateIndices(startIndex, endIndex);
      abort(signal);
      let index = startIndex;
      const start = timeline[startIndex].ptsUs;
      const endSeconds = (timeline[endIndex].ptsUs + 1) / 1_000_000;
      for await (const sample of new VideoSampleSink(video!).samples(start / 1_000_000, endSeconds)) {
        let result: T;
        try {
          ensure();
          abort(signal);
          if (sample.microsecondTimestamp < start) continue;
          if (index > endIndex) break;
          const timing = timeline[index++];
          if (timing.ptsUs !== sample.microsecondTimestamp) {
            throw new MediaError('DECODE_FAILED', 'Decoded window does not match the presentation index.');
          }
          result = map(sample, timing);
        } finally { sample.close(); }
        yield result;
      }
      if (index <= endIndex) throw new MediaError('DECODE_FAILED', 'The decoded window is incomplete.');
    }
    const readFrame = async (index: number, requestSignal?: AbortSignal) => {
      ensure(); abort(requestSignal);
      const timing = timeline[index];
      if (!Number.isInteger(index) || !timing) throw new MediaError('OUT_OF_RANGE', 'Frame index is outside the source.');
      // The getter truncates to whole microseconds. A floor-seek at that lower
      // boundary can return the previous frame on fractional MP4 timescales.
      const sink = new VideoSampleSink(video);
      let sample = await sink.getSample((timing.ptsUs + 1) / 1_000_000);
      if (sample?.microsecondTimestamp !== timing.ptsUs) {
        sample?.close();
        sample = null;
        for await (const candidate of sink.samples(timing.ptsUs / 1_000_000, (timing.ptsUs + 1) / 1_000_000)) {
          if (candidate.microsecondTimestamp === timing.ptsUs) { sample = candidate; break; }
          candidate.close();
        }
      }
      if (!sample) throw new MediaError('DECODE_FAILED', 'Selected frame could not be decoded.');
      try {
        ensure(); abort(requestSignal);
        if (sample.microsecondTimestamp !== timing.ptsUs) throw new MediaError('DECODE_FAILED', 'Decoded frame timestamp differs from the indexed presentation timestamp.');
        const source = canvas(width, height);
        const context = source.getContext('2d', { willReadFrequently: true });
        if (!context) throw new MediaError('UNSUPPORTED_MEDIA', 'Canvas 2D is unavailable.');
        return renderColor(context, sample, timing);
      } finally { sample.close(); }
    };
    return {
      metadata,
      frame: readFrame,
      async *colorFrames(startIndex, endIndex, requestSignal) {
        const context = canvas(width, height).getContext('2d', { willReadFrequently: true });
        if (!context) throw new MediaError('UNSUPPORTED_MEDIA', 'Canvas 2D is unavailable.');
        yield* samples(startIndex, endIndex, requestSignal, (sample, timing) => renderColor(context, sample, timing));
      },
      async analysisWindow(selection, requestSignal) {
        ensure(); abort(requestSignal);
        const { startIndex, endIndex } = selection;
        validateIndices(startIndex, endIndex);
        const [analysisWidth, analysisHeight] = analysisSize(width, height, selection.detail ? { analysisMaxWidth: 480, analysisMaxHeight: 270 } : options);
        const frames: LumaFrame[] = [];
        const target = canvas(analysisWidth, analysisHeight);
        const context = target.getContext('2d', { willReadFrequently: true });
        if (!context) throw new MediaError('UNSUPPORTED_MEDIA', 'Canvas 2D is unavailable.');
        const lumaFrames = samples(startIndex, endIndex, requestSignal, (sample, timing) => {
          context.clearRect(0, 0, analysisWidth, analysisHeight);
          sample.draw(context, 0, 0, analysisWidth, analysisHeight);
          const pixels = context.getImageData(0, 0, analysisWidth, analysisHeight).data;
          const luma = new Uint8Array(analysisWidth * analysisHeight);
          for (let p = 0; p < luma.length; p++) luma[p] = Math.round(0.2126 * pixels[p * 4] + 0.7152 * pixels[p * 4 + 1] + 0.0722 * pixels[p * 4 + 2]);
          return { ...timing, width: analysisWidth, height: analysisHeight, luma };
        });
        for await (const frame of lumaFrames) frames.push(frame);
        return { frames, sourceSize: { width, height }, analysisSize: { width: analysisWidth, height: analysisHeight }, timing: 'decoded-pts', selection };
      },
      async audio(requestSignal, interval): Promise<NativeAudio | null> {
        ensure(); abort(requestSignal);
        if (!audioTrack || audioMetadata.state !== 'available') return null;
        const startUs = interval?.startUs ?? timeline[0].ptsUs;
        const endUs = interval?.endUs ?? timeline.at(-1)!.ptsUs + timeline.at(-1)!.durationUs;
        if (!Number.isSafeInteger(startUs) || !Number.isSafeInteger(endUs) || endUs <= startUs || endUs - startUs > 30_000_000) throw new MediaError('WINDOW_TOO_LARGE', 'Audio requests require an interval of at most 30 seconds.');
        const blocks: { ptsUs: number; channels: Float32Array[] }[] = [];
        let bytes = 0;
        for await (const sample of new AudioSampleSink(audioTrack).samples(startUs / 1_000_000, endUs / 1_000_000)) {
          try {
            ensure(); abort(requestSignal);
            if (sample.sampleRate !== sampleRate || sample.numberOfChannels !== audioChannels) throw new MediaError('DECODE_FAILED', 'Audio format changes within the selected interval.');
            bytes += sample.numberOfFrames * sample.numberOfChannels * 4;
            if (bytes > 32 * 1024 * 1024) throw new MediaError('WINDOW_TOO_LARGE', 'Decoded audio exceeds the 32 MiB limit.');
            const channels = Array.from({ length: sample.numberOfChannels }, (_, planeIndex) => {
              const pcm = new Float32Array(sample.numberOfFrames);
              sample.copyTo(pcm, { planeIndex, format: 'f32-planar' });
              return pcm;
            });
            blocks.push({ ptsUs: sample.microsecondTimestamp, channels });
          } finally { sample.close(); }
        }
        return { sampleRate: sampleRate!, channels: audioChannels!, blocks };
      },
      dispose() { if (!disposed) { disposed = true; input.dispose(); } }
    };
  } catch (error) {
    input.dispose();
    if (signal?.aborted || error instanceof MediaError) throw error;
    throw new MediaError('DECODE_FAILED', 'The parsed video could not be indexed in presentation order.');
  }
}
