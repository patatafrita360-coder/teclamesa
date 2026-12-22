import { describe, expect, it } from 'vitest';
import {
  applyHomography,
  computeHomography,
  DEFAULT_DESK_QUAD,
  invertHomography,
  isInsideKeyboardArea,
  UNIT_QUAD,
} from '../homography';
import type { Quad } from '../homography';

describe('homography', () => {
  it('computes identity transform for identical quads', () => {
    const H = computeHomography(UNIT_QUAD, UNIT_QUAD);
    expect(H).not.toBeNull();
    const p = applyHomography(H!, { x: 0.37, y: 0.62 });
    expect(p.x).toBeCloseTo(0.37, 8);
    expect(p.y).toBeCloseTo(0.62, 8);
  });

  it('round-trips trapezoid points through forward and inverse homography', () => {
    const H = computeHomography(UNIT_QUAD, DEFAULT_DESK_QUAD);
    expect(H).not.toBeNull();
    const Hinv = invertHomography(H!);
    expect(Hinv).not.toBeNull();

    const samples = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
      { x: 0.5, y: 0.5 },
      { x: 0.23, y: 0.78 },
    ];

    for (const s of samples) {
      const cam = applyHomography(H!, s);
      const back = applyHomography(Hinv!, cam);
      expect(Math.abs(back.x - s.x)).toBeLessThan(1e-6);
      expect(Math.abs(back.y - s.y)).toBeLessThan(1e-6);
    }
  });

  it('returns null for collinear degenerate quad', () => {
    const collinear: Quad = [
      { x: 0, y: 0 },
      { x: 0.5, y: 0.5 },
      { x: 1, y: 1 },
      { x: 0.25, y: 0.25 },
    ];
    expect(computeHomography(UNIT_QUAD, collinear)).toBeNull();
  });

  it('checks keyboard area bounds with margin', () => {
    expect(isInsideKeyboardArea(0.5, 0.5)).toBe(true);
    expect(isInsideKeyboardArea(-0.04, 1.04)).toBe(true);
    expect(isInsideKeyboardArea(-0.2, 0.5)).toBe(false);
    expect(isInsideKeyboardArea(Number.NaN, 0.5)).toBe(false);
  });
});
