import { describe, expect, it } from 'vitest';
import { computeHomography, UNIT_QUAD } from '../homography';
import { getKeyDef } from '../keyboardLayout';
import { TapDetector } from '../tapDetector';
import type { Landmark3D } from '../tapDetector';

function makeHandLandmarks(tipX: number, tipY: number, tipZ = 0, curl = 0, restY = tipY): Landmark3D[] {
  const lms: Landmark3D[] = Array.from({ length: 21 }, () => ({
    x: tipX,
    y: Math.max(0, restY - 0.14),
    z: tipZ,
  }));
  // Wrist and middle MCP for palm scale (~0.15)
  lms[0] = { x: tipX, y: Math.max(0, restY - 0.24), z: tipZ };
  lms[9] = { x: tipX, y: Math.max(0, restY - 0.09), z: tipZ };
  // Move index MCP (5) and TIP (8)
  lms[5] = { x: tipX, y: Math.max(0, restY - 0.10 - curl), z: tipZ };
  lms[8] = { x: tipX, y: tipY, z: tipZ };
  // Keep other fingertips stationary far from keyboard y to isolate index motion
  for (const tipIdx of [4, 12, 16, 20]) {
    lms[tipIdx] = { x: tipX + 0.04, y: Math.max(0, restY - 0.16), z: tipZ };
  }
  return lms;
}

const IDENTITY_H = computeHomography(UNIT_QUAD, UNIT_QUAD)!;

describe('TapDetector', () => {
  it('picks the moving fingertip on hybrid audio onset and respects cooldown', () => {
    const detector = new TapDetector({
      mode: 'hybrid',
      visualThreshold: 0.7,
      cooldownMs: 140,
      globalCooldownMs: 45,
      layoutId: 'es',
      drift: { dx: 0, dy: 0 },
    });

    const keyF = getKeyDef('es', 'f')!;
    const keyJ = getKeyDef('es', 'j')!;

    // Left hand stays still on F, right hand drops fast onto J
    detector.pushFrame(
      100,
      [
        { hand: 'L', landmarks: makeHandLandmarks(keyF.cx, keyF.cy, 0, 0, keyF.cy) },
        { hand: 'R', landmarks: makeHandLandmarks(keyJ.cx, keyJ.cy - 0.06, 0, 0, keyJ.cy) },
      ],
      IDENTITY_H,
    );
    detector.pushFrame(
      133,
      [
        { hand: 'L', landmarks: makeHandLandmarks(keyF.cx, keyF.cy, 0, 0, keyF.cy) },
        { hand: 'R', landmarks: makeHandLandmarks(keyJ.cx, keyJ.cy, 0, -0.02, keyJ.cy) },
      ],
      IDENTITY_H,
    );

    const tap = detector.onAudioOnset(140, 0.25, IDENTITY_H);
    expect(tap).not.toBeNull();
    expect(tap!.hand).toBe('R');
    expect(tap!.finger).toBe('index');
    expect(tap!.topKey.key).toBe('j');
    expect(tap!.source).toBe('hybrid');

    // Immediate repeat onset within cooldown should not re-emit the same finger
    const suppressed = detector.onAudioOnset(160, 0.25, IDENTITY_H);
    expect(suppressed).toBeNull();
  });

  it('triggers once on downward strike followed by stop in pure vision mode', () => {
    const detector = new TapDetector({
      mode: 'vision',
      visualThreshold: 0.8,
      cooldownMs: 140,
      globalCooldownMs: 45,
      layoutId: 'es',
      drift: { dx: 0, dy: 0 },
    });

    const keyA = getKeyDef('es', 'a')!;

    expect(
      detector.pushFrame(
        100,
        [{ hand: 'L', landmarks: makeHandLandmarks(keyA.cx, keyA.cy - 0.08, 0, 0, keyA.cy) }],
        IDENTITY_H,
      ),
    ).toHaveLength(0);

    // Fast downward strike (vy ~ 2.4/s)
    expect(
      detector.pushFrame(
        133,
        [{ hand: 'L', landmarks: makeHandLandmarks(keyA.cx, keyA.cy, 0, 0, keyA.cy) }],
        IDENTITY_H,
      ),
    ).toHaveLength(0);

    // Sudden stop on desk surface (vy ~ 0)
    const events = detector.pushFrame(
      166,
      [{ hand: 'L', landmarks: makeHandLandmarks(keyA.cx, keyA.cy + 0.001, 0, 0, keyA.cy) }],
      IDENTITY_H,
    );
    expect(events).toHaveLength(1);
    expect(events[0].source).toBe('vision');
    expect(events[0].topKey.key).toBe('a');

    // Holding still on desk does not emit another tap
    expect(
      detector.pushFrame(
        199,
        [{ hand: 'L', landmarks: makeHandLandmarks(keyA.cx, keyA.cy + 0.001, 0, 0, keyA.cy) }],
        IDENTITY_H,
      ),
    ).toHaveLength(0);
  });
});
