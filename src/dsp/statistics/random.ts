export interface SeededRandom {
  uniform(): number;
  gaussian(): number;
}

/** Reproducible simulation only. Never use this generator for secrets. */
export function seededRandom(seed: number): SeededRandom {
  let state = seed >>> 0;
  let spare: number | null = null;
  const uniform = (): number => {
    state = (state + 0x6D2B79F5) | 0;
    let x = Math.imul(state ^ state >>> 15, 1 | state);
    x ^= x + Math.imul(x ^ x >>> 7, 61 | x);
    return ((x ^ x >>> 14) >>> 0) / 4294967296;
  };
  return {
    uniform,
    gaussian() {
      if (spare !== null) {
        const result = spare;
        spare = null;
        return result;
      }
      const radius = Math.sqrt(-2 * Math.log(Math.max(2 ** -32, uniform())));
      const angle = 2 * Math.PI * uniform();
      spare = radius * Math.sin(angle);
      return radius * Math.cos(angle);
    },
  };
}
