import { describe, expect, it } from 'vitest';
import {
  getKeyDef,
  LAYOUTS,
  mapPointToCandidates,
  normalizeToBaseKeys,
  updateDriftOffset,
} from '../keyboardLayout';

describe('keyboardLayout', () => {
  it('includes ñ and special keys in Spanish layout', () => {
    const es = LAYOUTS.es;
    expect(es.some((k) => k.id === 'ñ')).toBe(true);
    expect(es.some((k) => k.type === 'space')).toBe(true);
    expect(es.some((k) => k.type === 'backspace')).toBe(true);
    expect(es.some((k) => k.type === 'enter')).toBe(true);
  });

  it('returns normalized candidate probabilities summing to 1 with nearest key first', () => {
    const keyE = getKeyDef('es', 'e')!;
    const candidates = mapPointToCandidates(keyE.cx, keyE.cy, 'es', { topN: 4 });
    expect(candidates).toHaveLength(4);
    expect(candidates[0].key).toBe('e');
    const sum = candidates.reduce((acc, c) => acc + c.prob, 0);
    expect(sum).toBeCloseTo(1, 6);
  });

  it('hit-tests SPACE, BACKSPACE, and ENTER accurately', () => {
    for (const id of ['SPACE', 'BACKSPACE', 'ENTER']) {
      const key = getKeyDef('es', id)!;
      const candidates = mapPointToCandidates(key.cx, key.cy, 'es', { topN: 3 });
      expect(candidates[0].key).toBe(id);
    }
  });

  it('strips Spanish accents while preserving ñ', () => {
    expect(normalizeToBaseKeys('MAÑANA será rápido')).toBe('mañana sera rapido');
  });

  it('updates drift gently toward residual and clamps within [-0.08, 0.08]', () => {
    const word = 'hola';
    const taps = [...word].map((ch) => {
      const k = getKeyDef('es', ch)!;
      return { kx: k.cx + 0.05, ky: k.cy - 0.04 };
    });

    const next = updateDriftOffset(taps, word, 'es', { dx: 0, dy: 0 });
    expect(next.dx).toBeGreaterThan(0);
    expect(next.dx).toBeLessThan(0.01);
    expect(next.dy).toBeLessThan(0);
    expect(next.dy).toBeGreaterThan(-0.01);

    const clamped = updateDriftOffset(taps, word, 'es', { dx: 0.08, dy: -0.08 });
    expect(clamped.dx).toBeLessThanOrEqual(0.08);
    expect(clamped.dy).toBeGreaterThanOrEqual(-0.08);
  });
});
