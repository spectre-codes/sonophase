import { describe, expect, it } from 'vitest';
import { codedRgbaToLuma, orientRgba, type CodedFrameLayout } from '../src/media/pixels';

function makeAsymmetricRgba(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      rgba[i] = 20 + x * 40;
      rgba[i + 1] = 30 + y * 50;
      rgba[i + 2] = 10 + (x + y) * 20;
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

function pixelAt(rgba: Uint8ClampedArray, width: number, x: number, y: number): [number, number, number, number] {
  const i = (y * width + x) * 4;
  return [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]];
}

describe('direct coded pixel orientation and downscaling', () => {
  it('preserves exact corner mapping for all eight dihedral orientations in RGBA and luma', () => {
    const sw = 4;
    const sh = 3;
    const coded = makeAsymmetricRgba(sw, sh);
    const tl = pixelAt(coded, sw, 0, 0);
    const tr = pixelAt(coded, sw, sw - 1, 0);
    const bl = pixelAt(coded, sw, 0, sh - 1);
    const br = pixelAt(coded, sw, sw - 1, sh - 1);

    const cases: Array<{
      rotation: CodedFrameLayout['rotation'];
      flipped: boolean;
      tw: number;
      th: number;
      corners: [[number, number, number, number], [number, number, number, number], [number, number, number, number], [number, number, number, number]];
    }> = [
      { rotation: 0, flipped: false, tw: 4, th: 3, corners: [tl, tr, bl, br] },
      { rotation: 0, flipped: true, tw: 4, th: 3, corners: [tr, tl, br, bl] },
      { rotation: 90, flipped: false, tw: 3, th: 4, corners: [bl, tl, br, tr] },
      { rotation: 90, flipped: true, tw: 3, th: 4, corners: [tl, bl, tr, br] },
      { rotation: 180, flipped: false, tw: 4, th: 3, corners: [br, bl, tr, tl] },
      { rotation: 180, flipped: true, tw: 4, th: 3, corners: [bl, br, tl, tr] },
      { rotation: 270, flipped: false, tw: 3, th: 4, corners: [tr, br, tl, bl] },
      { rotation: 270, flipped: true, tw: 3, th: 4, corners: [br, tr, bl, tl] },
    ];

    for (const entry of cases) {
      const layout: CodedFrameLayout = { width: sw, height: sh, rotation: entry.rotation, flipped: entry.flipped };
      const oriented = orientRgba(coded, layout, entry.tw, entry.th);
      expect(pixelAt(oriented, entry.tw, 0, 0)).toEqual(entry.corners[0]);
      expect(pixelAt(oriented, entry.tw, entry.tw - 1, 0)).toEqual(entry.corners[1]);
      expect(pixelAt(oriented, entry.tw, 0, entry.th - 1)).toEqual(entry.corners[2]);
      expect(pixelAt(oriented, entry.tw, entry.tw - 1, entry.th - 1)).toEqual(entry.corners[3]);

      const luma = new Uint8Array(entry.tw * entry.th);
      codedRgbaToLuma(coded, layout, entry.tw, entry.th, luma);
      for (let p = 0; p < luma.length; p++) {
        const expected = Math.round(0.2126 * oriented[p * 4] + 0.7152 * oriented[p * 4 + 1] + 0.0722 * oriented[p * 4 + 2]);
        expect(luma[p]).toBe(expected);
      }
    }
  });

  it('downscales exact integer multiples via 4x4 box average and handles non-integer and non-square ratios', () => {
    const sw = 16;
    const sh = 8;
    const coded = new Uint8ClampedArray(sw * sh * 4);
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const bx = Math.floor(x / 4);
        const by = Math.floor(y / 4);
        const value = (by * 4 + bx) * 20 + ((x + y) % 2 ? 10 : -10) + 20;
        const i = (y * sw + x) * 4;
        coded[i] = value;
        coded[i + 1] = value;
        coded[i + 2] = value;
        coded[i + 3] = 255;
      }
    }
    const luma = new Uint8Array(4 * 2);
    codedRgbaToLuma(coded, { width: sw, height: sh, rotation: 0, flipped: false }, 4, 2, luma);
    for (let by = 0; by < 2; by++) {
      for (let bx = 0; bx < 4; bx++) {
        expect(luma[by * 4 + bx]).toBe((by * 4 + bx) * 20 + 20);
      }
    }

    const nonInt = new Uint8ClampedArray(15 * 9 * 4);
    for (let i = 0; i < nonInt.length; i += 4) {
      nonInt[i] = 100; nonInt[i + 1] = 150; nonInt[i + 2] = 200; nonInt[i + 3] = 255;
    }
    const downLuma = new Uint8Array(4 * 3);
    codedRgbaToLuma(nonInt, { width: 15, height: 9, rotation: 0, flipped: false }, 4, 3, downLuma);
    const expectedLuma = Math.round(0.2126 * 100 + 0.7152 * 150 + 0.0722 * 200);
    expect(Array.from(downLuma)).toEqual(Array(12).fill(expectedLuma));

    const parRgba = orientRgba(nonInt, { width: 15, height: 9, rotation: 0, flipped: false }, 20, 9);
    expect(parRgba.length).toBe(20 * 9 * 4);
    expect(pixelAt(parRgba, 20, 10, 4)).toEqual([100, 150, 200, 255]);
  });
});
