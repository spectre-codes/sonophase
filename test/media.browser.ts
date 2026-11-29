import { expect, test } from '@playwright/test';

test('decodes actual VP9/Opus presentation frames and round-trips processed video', async ({ page }) => {
  await page.goto('/src/types.ts');
  const result = await page.evaluate(async () => {
    const mediaPath = '/src/media/index.ts';
    const exportPath = '/src/export/video/index.ts';
    const { openMedia } = await import(/* @vite-ignore */ mediaPath);
    const { exportProcessedVideo } = await import(/* @vite-ignore */ exportPath);
    const response = await fetch('/test/fixtures/media/moving-vp9-opus.webm');
    const blob = await response.blob();
    const source = await openMedia(blob);
    try {
      const timeline = source.metadata.timeline.frames.map((x: { ptsUs: number }) => x.ptsUs);
      const window = await source.analysisWindow({ startIndex: 2, endIndex: 5 });
      const first = await source.frame(0);
      const last = await source.frame(11);
      const nativeAudio = await source.audio(undefined, { startUs: 0, endUs: 1_000_000 });
      const output = await exportProcessedVideo(source, (frame: { rgba: Uint8ClampedArray }) => {
        const rgba = new Uint8ClampedArray(frame.rgba);
        for (let i = 0; i < rgba.length; i += 4) rgba[i] = 255 - rgba[i];
        return { ...frame, rgba };
      }, { startIndex: 0, endIndex: 11, container: 'webm', codec: 'vp9', audio: 'preserve', finalFrameDurationUs: 100_000 });
      const reopened = await openMedia(output.blob);
      try {
        const modified = await reopened.frame(0);
        const outAudio = await reopened.audio(undefined, { startUs: 0, endUs: 1_000_000 });
        return {
          metadata: source.metadata, timeline, windowPts: window.frames.map((x: { ptsUs: number }) => x.ptsUs),
          contiguous: window.frames.every((frame: { luma: Uint8Array }, index: number) =>
            frame.luma.buffer === window.lumaPixels?.buffer && frame.luma.byteOffset === index * frame.luma.length),
          firstPixel: Array.from(first.rgba.slice(0, 4)), lastPixelCount: last.rgba.length,
          audioBlocks: nativeAudio?.blocks.length ?? 0, sampleRate: nativeAudio?.sampleRate,
          outTimeline: reopened.metadata.timeline.frames.map((x: { ptsUs: number }) => x.ptsUs),
          outFirstPixel: Array.from(modified.rgba.slice(0, 4)), outAudioFirstPts: outAudio?.blocks[0]?.ptsUs, inputAudioFirstPts: nativeAudio?.blocks[0]?.ptsUs, outAudioRate: outAudio?.sampleRate, sidecar: output.sidecar
        };
      } finally { reopened.dispose(); }
    } finally { source.dispose(); }
  });
  expect(result.metadata.kind).toBe('video');
  expect(result.timeline).toEqual(Array.from({ length: 12 }, (_, index) => index * 100_000));
  expect(result.windowPts).toEqual([200_000, 300_000, 400_000, 500_000]);
  expect(result.contiguous).toBe(true);
  expect(result.lastPixelCount).toBe(160 * 90 * 4);
  expect(result.audioBlocks).toBeGreaterThan(0);
  expect(result.sampleRate).toBe(48000);
  expect(result.outTimeline).toEqual(result.timeline);
  expect(result.sidecar.audio).toBe('preserve');
  expect(result.outAudioRate).toBe(48000);
  expect(Math.abs(result.outAudioFirstPts - Math.max(0, result.inputAudioFirstPts))).toBeLessThan(25000);
  expect(Math.abs(Number(result.outFirstPixel[0]) - (255 - Number(result.firstPixel[0])))).toBeLessThan(35);
});

test('inspects local images and ordered sequences with bounded windows', async ({ page }) => {
  await page.goto('/harness/');
  const result = await page.evaluate(async () => {
    const path = '/src/media/index.ts';
    const { openMedia, openImageSequence } = await import(/* @vite-ignore */ path);
    const canvas = new OffscreenCanvas(12, 8);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'rgb(255, 0, 0)';
    ctx.fillRect(0, 0, 12, 8);
    const first = await canvas.convertToBlob({ type: 'image/png' });
    ctx.fillStyle = 'rgb(0, 255, 0)';
    ctx.fillRect(0, 0, 12, 8);
    const second = await canvas.convertToBlob({ type: 'image/png' });
    const image = await openMedia(first);
    const sequence = await openImageSequence([first, second], { timestampsUs: [17, 25_017] });
    try {
      const still = await image.frame(0);
      const window = await sequence.analysisWindow({ startIndex: 0, endIndex: 1 });
      const aborted = new AbortController();
      aborted.abort();
      let cancellation = '';
      try { await sequence.frame(0, aborted.signal); } catch (error) { cancellation = (error as Error).name; }
      return { still: Array.from(still.rgba.slice(0, 4)), kind: image.metadata.kind, origin: sequence.metadata.timeline.origin, lumas: window.frames.map((frame: { luma: Uint8Array }) => frame.luma[0]),
        contiguous: window.frames.every((frame: { luma: Uint8Array }, index: number) =>
          frame.luma.buffer === window.lumaPixels?.buffer && frame.luma.byteOffset === index * frame.luma.length), cancellation };
    } finally { image.dispose(); sequence.dispose(); }
  });
  expect(result.kind).toBe('image');
  expect(result.origin).toBe('explicit');
  expect(result.still[0]).toBeGreaterThanOrEqual(254);
  expect(result.still[1]).toBeLessThanOrEqual(1);
  expect(result.still[2]).toBeLessThanOrEqual(1);
  expect(result.still[3]).toBe(255);
  // Browser color conversion and canvas readback can differ by one 8-bit luma code.
  expect(Math.abs(Number(result.lumas[0]) - 54)).toBeLessThanOrEqual(1);
  expect(Math.abs(Number(result.lumas[1]) - 182)).toBeLessThanOrEqual(1);
  expect(result.cancellation).toBe('AbortError');
  expect(result.contiguous).toBe(true);
});


test('WebM rejects distinct frame times that collide at its fixed timecode scale', async ({ page }) => {
  await page.goto('/harness/');
  const code = await page.evaluate(async () => {
    const mediaUrl = '/src/media/index.ts';
    const exportUrl = '/src/export/video/index.ts';
    const { openImageSequence }: typeof import('../src/media') = await import(/* @vite-ignore */ mediaUrl);
    const { exportProcessedVideo }: typeof import('../src/export/video') = await import(/* @vite-ignore */ exportUrl);
    const canvas = new OffscreenCanvas(12, 8);
    canvas.getContext('2d')!.fillRect(0, 0, 12, 8);
    const still = await canvas.convertToBlob();
    const source = await openImageSequence([still, still], { timestampsUs: [21, 321] });
    try {
      return await exportProcessedVideo(source, frame => frame, {
        startIndex: 0, endIndex: 1, container: 'webm', codec: 'vp9', audio: 'silent', finalFrameDurationUs: 1000
      }).then(() => null, error => error.code);
    } finally { source.dispose(); }
  });
  expect(code).toBe('INVALID_TIMESTAMPS');
});

test('rejects a source above the local 64 MiB admission cap before decoding', async ({ page }) => {
  await page.goto('/harness/');
  const code = await page.evaluate(async () => {
    const mediaUrl = '/src/media/index.ts';
    const { openMedia }: typeof import('../src/media') = await import(/* @vite-ignore */ mediaUrl);
    const repeatedPart = new Blob([new Uint8Array(1 << 20)]);
    return openMedia(new Blob([...Array<Blob>(64).fill(repeatedPart), Uint8Array.of(0)]))
      .then(() => null, error => error.code);
  });
  expect(code).toBe('FILE_TOO_LARGE');
});
