import type { Quad } from './homography';

export type LayoutId = 'es' | 'us';
export type KeyType = 'char' | 'space' | 'backspace' | 'enter';

export interface KeyDef {
  id: string;
  label: string;
  char?: string;
  type: KeyType;
  cx: number;
  cy: number;
  w: number;
  h: number;
  preferredHand?: 'L' | 'R';
}

export interface KeyCandidate {
  key: string;
  label: string;
  type: KeyType;
  prob: number;
}

export interface DriftOffset {
  dx: number;
  dy: number;
}

const ROW_H = 0.21;
const KEY_W = 0.082;
const KEY_STEP = 0.084;

function buildCharRow(
  chars: string[],
  startCx: number,
  cy: number,
  leftHandCount: number,
  step = KEY_STEP,
  w = KEY_W,
  h = ROW_H,
): KeyDef[] {
  return chars.map((ch, idx) => ({
    id: ch,
    label: ch.toUpperCase(),
    char: ch,
    type: 'char',
    cx: startCx + idx * step,
    cy,
    w,
    h,
    preferredHand: idx < leftHandCount ? 'L' : 'R',
  }));
}

function buildLayout(row1Last: string): KeyDef[] {
  const row0 = buildCharRow(
    ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
    0.068,
    0.14,
    5,
  );
  const backspace: KeyDef = {
    id: 'BACKSPACE',
    label: '⌫',
    type: 'backspace',
    cx: 0.922,
    cy: 0.14,
    w: 0.116,
    h: ROW_H,
    preferredHand: 'R',
  };

  const row1 = buildCharRow(
    ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', row1Last],
    0.088,
    0.38,
    5,
  );
  const enter: KeyDef = {
    id: 'ENTER',
    label: '↵',
    type: 'enter',
    cx: 0.934,
    cy: 0.38,
    w: 0.096,
    h: ROW_H,
    preferredHand: 'R',
  };

  const row2 = buildCharRow(
    ['z', 'x', 'c', 'v', 'b', 'n', 'm', ',', '.'],
    0.125,
    0.62,
    5,
  );

  const space: KeyDef = {
    id: 'SPACE',
    label: 'ESPACIO',
    type: 'space',
    cx: 0.50,
    cy: 0.86,
    w: 0.58,
    h: 0.20,
  };

  return [...row0, backspace, ...row1, enter, ...row2, space];
}

export const LAYOUTS: Record<LayoutId, KeyDef[]> = {
  es: buildLayout('ñ'),
  us: buildLayout(';'),
};

export const LAYOUT_LABELS: Record<LayoutId, string> = {
  es: 'QWERTY Español (Ñ)',
  us: 'QWERTY US',
};

export function getKeyDef(layoutId: LayoutId, keyId: string): KeyDef | undefined {
  const lower = keyId.toLowerCase();
  return LAYOUTS[layoutId].find((k) => k.id.toLowerCase() === lower || k.char === lower);
}

/** Returns the 4 corners of a keycap in normalized keyboard coordinates [0,1]^2. */
export function getKeyPolygon(key: KeyDef, paddingX = 0.005, paddingY = 0.012): Quad {
  const hw = Math.max(0.01, key.w * 0.5 - paddingX);
  const hh = Math.max(0.01, key.h * 0.5 - paddingY);
  return [
    { x: key.cx - hw, y: key.cy - hh },
    { x: key.cx + hw, y: key.cy - hh },
    { x: key.cx + hw, y: key.cy + hh },
    { x: key.cx - hw, y: key.cy + hh },
  ];
}

function isInsideBox(x: number, y: number, key: KeyDef, tolX = 0.006, tolY = 0.012): boolean {
  return (
    Math.abs(x - key.cx) <= key.w * 0.5 + tolX &&
    Math.abs(y - key.cy) <= key.h * 0.5 + tolY
  );
}

export interface MapPointOptions {
  drift?: DriftOffset;
  hand?: 'L' | 'R' | null;
  topN?: number;
}

/**
 * Maps a normalized keyboard point (kx, ky) to ranked key candidates whose
 * probabilities sum to 1.0 using an anisotropic 2D Gaussian model.
 */
export function mapPointToCandidates(
  kx: number,
  ky: number,
  layoutId: LayoutId,
  options: MapPointOptions = {},
): KeyCandidate[] {
  const { drift, hand = null, topN = 4 } = options;
  const x = kx - (drift?.dx ?? 0);
  const y = ky - (drift?.dy ?? 0);
  const keys = LAYOUTS[layoutId];

  const scored = keys.map((key) => {
    const dx = x - key.cx;
    const dy = y - key.cy;
    const isSpecial = key.type !== 'char';
    const sigmaX = isSpecial ? key.w * 0.52 : key.w * 0.68;
    const sigmaY = isSpecial ? key.h * 0.55 : key.h * 0.68;
    let score = Math.exp(-0.5 * ((dx / sigmaX) ** 2 + (dy / sigmaY) ** 2));

    if (!isSpecial && hand && key.preferredHand === hand) {
      score *= 1.12;
    }

    if (isSpecial && isInsideBox(x, y, key, 0.006, key.type === 'space' ? 0.032 : 0.01)) {
      score = Math.max(score, 1.35);
    }

    return { key, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, Math.max(1, topN));
  const total = top.reduce((sum, entry) => sum + entry.score, 0) || 1;

  return top.map(({ key, score }) => ({
    key: key.id,
    label: key.label,
    type: key.type,
    prob: score / total,
  }));
}

/**
 * Strips Spanish diacritics while keeping ñ intact so decoded words align with base keys.
 */
export function normalizeToBaseKeys(text: string): string {
  const out: string[] = [];
  for (const raw of text.toLowerCase()) {
    if (raw === 'ñ') {
      out.push('ñ');
      continue;
    }
    const stripped = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (stripped.length > 0) {
      out.push(stripped);
    }
  }
  return out.join('');
}

/**
 * Gently adapts global desk-keyboard drift offset using verified decoded words.
 */
export function updateDriftOffset(
  taps: Array<{ kx: number; ky: number }>,
  decodedWord: string,
  layoutId: LayoutId,
  currentDrift: DriftOffset,
): DriftOffset {
  const normalized = normalizeToBaseKeys(decodedWord.trim());
  if (taps.length < 2 || normalized.length !== taps.length) {
    return currentDrift;
  }

  let sumDx = 0;
  let sumDy = 0;
  let count = 0;

  for (let i = 0; i < taps.length; i++) {
    const ch = normalized[i];
    const keyDef = getKeyDef(layoutId, ch);
    if (!keyDef || keyDef.type !== 'char') continue;

    const deltaX = taps[i].kx - keyDef.cx;
    const deltaY = taps[i].ky - keyDef.cy;
    if (Math.abs(deltaX) > 0.14 || Math.abs(deltaY) > 0.14) continue;

    sumDx += deltaX;
    sumDy += deltaY;
    count++;
  }

  if (count === 0) {
    return currentDrift;
  }

  const meanDx = sumDx / count;
  const meanDy = sumDy / count;
  const alpha = 0.12;
  const clamp = (v: number) => Math.max(-0.08, Math.min(0.08, v));

  return {
    dx: clamp(currentDrift.dx * (1 - alpha) + meanDx * alpha),
    dy: clamp(currentDrift.dy * (1 - alpha) + meanDy * alpha),
  };
}
