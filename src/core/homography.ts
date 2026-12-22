export interface Point2D {
  x: number;
  y: number;
}

/** Four corners ordered: top-left, top-right, bottom-right, bottom-left. */
export type Quad = [Point2D, Point2D, Point2D, Point2D];

/** Row-major 3x3 projective homography matrix. */
export type Matrix3x3 = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export const UNIT_QUAD: Quad = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

/** Default perspective trapezoid representing a desk keyboard area in [0,1]^2 camera space. */
export const DEFAULT_DESK_QUAD: Quad = [
  { x: 0.18, y: 0.42 },
  { x: 0.82, y: 0.42 },
  { x: 0.90, y: 0.84 },
  { x: 0.10, y: 0.84 },
];

const PIVOT_EPSILON = 1e-9;

function solve8x8(matrix: number[][], rhs: number[]): number[] | null {
  const n = 8;
  const a = matrix.map((row, idx) => [...row, rhs[idx]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(a[col][col]);
    for (let row = col + 1; row < n; row++) {
      const candidate = Math.abs(a[row][col]);
      if (candidate > maxAbs) {
        maxAbs = candidate;
        pivotRow = row;
      }
    }

    if (maxAbs < PIVOT_EPSILON) {
      return null;
    }

    if (pivotRow !== col) {
      const tmp = a[col];
      a[col] = a[pivotRow];
      a[pivotRow] = tmp;
    }

    const pivot = a[col][col];
    for (let j = col; j <= n; j++) {
      a[col][j] /= pivot;
    }

    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = a[row][col];
      if (factor === 0) continue;
      for (let j = col; j <= n; j++) {
        a[row][j] -= factor * a[col][j];
      }
    }
  }

  return a.map((row) => row[n]);
}

/**
 * Computes the 3x3 homography matrix H mapping src quad points onto dst quad points
 * with h[8] normalized to 1. Returns null for degenerate/collinear quads.
 */
export function computeHomography(src: Quad, dst: Quad): Matrix3x3 | null {
  const matrix: number[][] = [];
  const rhs: number[] = [];

  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i];
    const { x: u, y: v } = dst[i];

    matrix.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    rhs.push(u);

    matrix.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    rhs.push(v);
  }

  const h = solve8x8(matrix, rhs);
  if (!h) {
    return null;
  }

  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

/** Projects a 2D point through a 3x3 homography matrix. */
export function applyHomography(H: Matrix3x3, p: Point2D): Point2D {
  const w = H[6] * p.x + H[7] * p.y + H[8];
  if (Math.abs(w) < PIVOT_EPSILON) {
    return { x: Number.NaN, y: Number.NaN };
  }
  return {
    x: (H[0] * p.x + H[1] * p.y + H[2]) / w,
    y: (H[3] * p.x + H[4] * p.y + H[5]) / w,
  };
}

/** Inverts a 3x3 homography matrix using its adjugate and determinant. */
export function invertHomography(H: Matrix3x3): Matrix3x3 | null {
  const [a, b, c, d, e, f, g, h, i] = H;

  const c00 = e * i - f * h;
  const c01 = -(d * i - f * g);
  const c02 = d * h - e * g;
  const c10 = -(b * i - c * h);
  const c11 = a * i - c * g;
  const c12 = -(a * h - b * g);
  const c20 = b * f - c * e;
  const c21 = -(a * f - c * d);
  const c22 = a * e - b * d;

  const det = a * c00 + b * c01 + c * c02;
  if (Math.abs(det) < PIVOT_EPSILON) {
    return null;
  }

  const invDet = 1 / det;
  return [
    c00 * invDet,
    c10 * invDet,
    c20 * invDet,
    c01 * invDet,
    c11 * invDet,
    c21 * invDet,
    c02 * invDet,
    c12 * invDet,
    c22 * invDet,
  ];
}

export function isInsideKeyboardArea(kx: number, ky: number, margin = 0.08): boolean {
  if (!Number.isFinite(kx) || !Number.isFinite(ky)) {
    return false;
  }
  return kx >= -margin && kx <= 1 + margin && ky >= -margin && ky <= 1 + margin;
}

export function cloneQuad(quad: Quad): Quad {
  return [
    { x: quad[0].x, y: quad[0].y },
    { x: quad[1].x, y: quad[1].y },
    { x: quad[2].x, y: quad[2].y },
    { x: quad[3].x, y: quad[3].y },
  ];
}
