export function nextPowerOfTwo(length: number): number {
  if (!Number.isSafeInteger(length) || length < 1 || length > 2 ** 24) {
    throw new RangeError('Unsupported FFT length');
  }
  return 2 ** Math.ceil(Math.log2(length));
}

/** In-place forward transform with exp(-i*2*pi*k*n/N). */
export function fft(real: Float64Array, imag: Float64Array): void {
  const n = real.length;
  if (n !== imag.length || n !== nextPowerOfTwo(n)) throw new RangeError('FFT requires equal power-of-two arrays');
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i >= j) continue;
    [real[i], real[j]] = [real[j], real[i]];
    [imag[i], imag[j]] = [imag[j], imag[i]];
  }
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2;
    const angle = -2 * Math.PI / size;
    for (let k = 0; k < half; k++) {
      const c = Math.cos(angle * k);
      const s = Math.sin(angle * k);
      for (let left = k; left < n; left += size) {
        const right = left + half;
        const x = c * real[right] - s * imag[right];
        const y = c * imag[right] + s * real[right];
        real[right] = real[left] - x;
        imag[right] = imag[left] - y;
        real[left] += x;
        imag[left] += y;
      }
    }
  }
}
