import { describe, expect, it } from 'vitest';
import { decodeWordLocally } from '../../ai/localDecoder';
import { getKeyDef, mapPointToCandidates } from '../keyboardLayout';
import type { TapEvent } from '../tapDetector';

function makeNoisyTap(intendedChar: string, offsetX = 0, offsetY = 0): TapEvent {
  const k = getKeyDef('es', intendedChar)!;
  const kx = k.cx + offsetX;
  const ky = k.cy + offsetY;
  const candidates = mapPointToCandidates(kx, ky, 'es', { topN: 4 });
  return {
    id: `t-${intendedChar}`,
    timestamp: 0,
    hand: k.preferredHand ?? 'L',
    finger: 'index',
    u: kx,
    v: ky,
    kx,
    ky,
    topKey: candidates[0],
    candidates,
    source: 'simulated',
    confidence: candidates[0].prob,
  };
}

describe('localDecoder', () => {
  it('decodes noisy "hola" taps correctly (e.g. near p / ñ)', () => {
    const taps = [
      makeNoisyTap('h', 0.0, 0.0),
      makeNoisyTap('o', 0.036, 0.0), // drifts toward p
      makeNoisyTap('l', 0.035, 0.0), // drifts toward ñ
      makeNoisyTap('a', 0.0, 0.0),
    ];

    const res = decodeWordLocally(taps, 'es');
    expect(res.engine).toBe('local');
    expect(res.word).toBe('hola');
    expect(res.confidence).toBeGreaterThan(0.3);
  });

  it('decodes noisy "gracias" taps and returns alternatives', () => {
    const taps = [
      makeNoisyTap('g'),
      makeNoisyTap('r'),
      makeNoisyTap('a'),
      makeNoisyTap('c'),
      makeNoisyTap('i', -0.04, 0.0), // hits closer to u ("gracuas")
      makeNoisyTap('a'),
      makeNoisyTap('s'),
    ];

    const res = decodeWordLocally(taps, 'es');
    expect(res.word).toBe('gracias');
    expect(res.alternatives.length).toBeGreaterThan(0);
  });
});
