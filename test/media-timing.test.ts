import { describe, expect, it } from 'vitest';
import { MediaError, openImageSequence, openMedia, timingDiagnostics, validateTimestamps } from '../src/media/index';

describe('media timing and admission', () => {
  it('distinguishes regular and irregular exact timestamps', () => {
    expect(timingDiagnostics([100, 16766, 33432, 50098]).uniform).toBe(true);
    expect(timingDiagnostics([100, 16766, 40000, 56666]).uniform).toBe(false);
    expect(timingDiagnostics([1, 2]).uniform).toBeNull();
  });
  it('rejects duplicate, reversed and non-integer timestamps', () => {
    for (const points of [[0, 0], [10, 2], [0, 1.2], [0, NaN]]) {
      expect(() => validateTimestamps(points)).toThrowError(MediaError);
    }
  });
  it('rejects oversized media before decoding', async () => {
    const blob = new Blob([new Uint8Array(64 * 1024 * 1024 + 1)], { type: 'image/png' });
    await expect(openMedia(blob)).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
  });
  it('rejects invalid assumed frame periods', async () => {
    await expect(openImageSequence([new Blob()], { framePeriodUs: 0 })).rejects.toMatchObject({ code: 'INVALID_TIMESTAMPS' });
  });
});
