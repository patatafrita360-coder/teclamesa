import { applyHomography, isInsideKeyboardArea } from './homography';
import type { Matrix3x3 } from './homography';
import { mapPointToCandidates } from './keyboardLayout';
import type { DriftOffset, KeyCandidate, LayoutId } from './keyboardLayout';

export type FingerName = 'thumb' | 'index' | 'middle' | 'ring' | 'pinky';
export type DetectionMode = 'hybrid' | 'vision';
export type TapSource = 'hybrid' | 'vision' | 'simulated';

export interface Landmark3D {
  x: number;
  y: number;
  z: number;
}

export interface HandFrameInput {
  hand: 'L' | 'R';
  landmarks: Landmark3D[];
}

export interface TapEvent {
  id: string;
  timestamp: number;
  hand: 'L' | 'R';
  finger: FingerName;
  u: number;
  v: number;
  kx: number;
  ky: number;
  topKey: KeyCandidate;
  candidates: KeyCandidate[];
  source: TapSource;
  confidence: number;
}

export interface TapDetectorConfig {
  mode: DetectionMode;
  visualThreshold: number;
  cooldownMs: number;
  globalCooldownMs: number;
  layoutId: LayoutId;
  drift: DriftOffset;
}

export interface FingerSample {
  timestamp: number;
  hand: 'L' | 'R';
  finger: FingerName;
  u: number;
  v: number;
  z: number;
  kx: number;
  ky: number;
  vy: number;
  vz: number;
  curl: number;
  curlVel: number;
  inside: boolean;
}

const FINGERS: Array<{ name: FingerName; tip: number; mcp: number }> = [
  { name: 'thumb', tip: 4, mcp: 2 },
  { name: 'index', tip: 8, mcp: 5 },
  { name: 'middle', tip: 12, mcp: 9 },
  { name: 'ring', tip: 16, mcp: 13 },
  { name: 'pinky', tip: 20, mcp: 17 },
];

const HISTORY_WINDOW_MS = 350;
const AUDIO_LOOKBACK_MS = 110;
const PENDING_AUDIO_MAX_AGE_MS = 60;
const VISION_PEAK_WINDOW_MS = 140;

function dist2D(a: Landmark3D, b: Landmark3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

let eventCounter = 0;

function nextTapId(prefix: string): string {
  eventCounter += 1;
  return `${prefix}-${Date.now()}-${eventCounter}`;
}

export class TapDetector {
  private config: TapDetectorConfig;
  private histories = new Map<string, FingerSample[]>();
  private lastFingerTap = new Map<string, number>();
  private lastGlobalTap = -Infinity;
  private lastFrameTimestamp = -Infinity;
  private pendingAudio: { timestamp: number; strength: number } | null = null;

  constructor(config: TapDetectorConfig) {
    this.config = { ...config, drift: { ...config.drift } };
  }

  updateConfig(partial: Partial<TapDetectorConfig>): void {
    this.config = {
      ...this.config,
      ...partial,
      drift: partial.drift ? { ...partial.drift } : this.config.drift,
    };
  }

  reset(): void {
    this.histories.clear();
    this.lastFingerTap.clear();
    this.lastGlobalTap = -Infinity;
    this.lastFrameTimestamp = -Infinity;
    this.pendingAudio = null;
  }

  /**
   * Returns latest downward speed ratio per fingertip key ("L:index") for live UI feedback.
   */
  getActiveVelocities(): Map<string, number> {
    const out = new Map<string, number>();
    for (const [key, list] of this.histories.entries()) {
      const latest = list[list.length - 1];
      if (latest) {
        out.set(key, latest.vy);
      }
    }
    return out;
  }

  pushFrame(timestampMs: number, hands: HandFrameInput[], H_camToKey: Matrix3x3): TapEvent[] {
    this.lastFrameTimestamp = timestampMs;
    const emitted: TapEvent[] = [];

    for (const handFrame of hands) {
      const lm = handFrame.landmarks;
      if (lm.length < 21) continue;

      const wrist = lm[0];
      const middleMcp = lm[9];
      const palmScale = Math.max(0.04, dist2D(wrist, middleMcp));

      for (const spec of FINGERS) {
        const tip = lm[spec.tip];
        const mcp = lm[spec.mcp];
        if (!tip || !mcp) continue;

        const key = `${handFrame.hand}:${spec.name}`;
        let history = this.histories.get(key);
        if (!history) {
          history = [];
          this.histories.set(key, history);
        }

        const prev = history[history.length - 1];
        const dtSec = prev ? Math.max(0.008, (timestampMs - prev.timestamp) / 1000) : 0.033;

        const curl = -dist2D(tip, mcp) / palmScale;
        const vy = prev ? (tip.y - prev.v) / dtSec : 0;
        const vz = prev ? (tip.z - prev.z) / dtSec : 0;
        const curlVel = prev ? (curl - prev.curl) / dtSec : 0;

        const projected = applyHomography(H_camToKey, { x: tip.x, y: tip.y });
        const inside = isInsideKeyboardArea(projected.x, projected.y, 0.08);

        const sample: FingerSample = {
          timestamp: timestampMs,
          hand: handFrame.hand,
          finger: spec.name,
          u: tip.x,
          v: tip.y,
          z: tip.z,
          kx: projected.x,
          ky: projected.y,
          vy,
          vz,
          curl,
          curlVel,
          inside,
        };

        history.push(sample);
        while (history.length > 0 && timestampMs - history[0].timestamp > HISTORY_WINDOW_MS) {
          history.shift();
        }
      }
    }

    // Resolve any pending audio onset that arrived just before this video frame.
    if (this.pendingAudio) {
      const age = timestampMs - this.pendingAudio.timestamp;
      if (age >= 0 && age <= PENDING_AUDIO_MAX_AGE_MS) {
        const resolved = this.resolveAudioOnset(this.pendingAudio.timestamp, this.pendingAudio.strength);
        this.pendingAudio = null;
        if (resolved) {
          emitted.push(resolved);
          return emitted;
        }
      } else if (age > PENDING_AUDIO_MAX_AGE_MS) {
        this.pendingAudio = null;
      }
    }

    if (this.config.mode === 'vision') {
      const visionEvent = this.detectVisionTap(timestampMs);
      if (visionEvent) {
        emitted.push(visionEvent);
      }
    }

    return emitted;
  }

  onAudioOnset(timestampMs: number, strength: number, _H_camToKey: Matrix3x3): TapEvent | null {
    if (this.config.mode !== 'hybrid') {
      return null;
    }

    if (timestampMs - this.lastFrameTimestamp > 25) {
      this.pendingAudio = { timestamp: timestampMs, strength };
      return null;
    }

    return this.resolveAudioOnset(timestampMs, strength);
  }

  createSimulatedTap(kx: number, ky: number, u: number, v: number, jitterAmount = 0): TapEvent {
    const jitterX = jitterAmount > 0 ? (Math.random() - 0.5) * 2 * jitterAmount : 0;
    const jitterY = jitterAmount > 0 ? (Math.random() - 0.5) * 2 * jitterAmount : 0;
    const actualKx = Math.max(0, Math.min(1, kx + jitterX));
    const actualKy = Math.max(0, Math.min(1, ky + jitterY));
    const hand: 'L' | 'R' = actualKx < 0.52 ? 'L' : 'R';
    const finger: FingerName = actualKy > 0.75 ? 'thumb' : actualKx < 0.25 || actualKx > 0.78 ? 'ring' : 'index';
    const candidates = mapPointToCandidates(actualKx, actualKy, this.config.layoutId, {
      drift: this.config.drift,
      hand,
      topN: 4,
    });
    const topKey = candidates[0];
    return {
      id: nextTapId('sim'),
      timestamp: performance.now(),
      hand,
      finger,
      u,
      v,
      kx: actualKx,
      ky: actualKy,
      topKey,
      candidates,
      source: 'simulated',
      confidence: topKey.prob,
    };
  }

  private canEmit(fingerKey: string, timestampMs: number): boolean {
    if (timestampMs - this.lastGlobalTap < this.config.globalCooldownMs) {
      return false;
    }
    const prevFinger = this.lastFingerTap.get(fingerKey) ?? -Infinity;
    return timestampMs - prevFinger >= this.config.cooldownMs;
  }

  private buildTapFromSample(
    sample: FingerSample,
    timestampMs: number,
    source: TapSource,
    confidence: number,
  ): TapEvent {
    const fingerKey = `${sample.hand}:${sample.finger}`;
    this.lastFingerTap.set(fingerKey, timestampMs);
    this.lastGlobalTap = timestampMs;

    const candidates = mapPointToCandidates(sample.kx, sample.ky, this.config.layoutId, {
      drift: this.config.drift,
      hand: sample.hand,
      topN: 4,
    });
    const topKey = candidates[0];
    return {
      id: nextTapId(source),
      timestamp: timestampMs,
      hand: sample.hand,
      finger: sample.finger,
      u: sample.u,
      v: sample.v,
      kx: sample.kx,
      ky: sample.ky,
      topKey,
      candidates,
      source,
      confidence: Math.max(0.2, Math.min(1, confidence)),
    };
  }

  private resolveAudioOnset(timestampMs: number, strength: number): TapEvent | null {
    let bestSample: FingerSample | null = null;
    let bestScore = -Infinity;

    for (const [fingerKey, history] of this.histories.entries()) {
      if (history.length === 0 || !this.canEmit(fingerKey, timestampMs)) continue;
      const latest = history[history.length - 1];
      if (!latest.inside || timestampMs - latest.timestamp > AUDIO_LOOKBACK_MS) continue;

      let peakVy = 0;
      let peakCurlVel = 0;
      let contactSample = latest;

      for (const s of history) {
        if (timestampMs - s.timestamp > AUDIO_LOOKBACK_MS) continue;
        if (s.vy > peakVy) {
          peakVy = s.vy;
        }
        if (s.curlVel > peakCurlVel) {
          peakCurlVel = s.curlVel;
        }
        // Prefer the lowest-velocity sample near the end of the stroke as desk contact point.
        if (s.timestamp >= timestampMs - 55 && s.v >= contactSample.v) {
          contactSample = s;
        }
      }

      const stopBonus = Math.max(0, 1 - Math.abs(latest.vy) / Math.max(0.25, this.config.visualThreshold));
      const motionScore = Math.max(0, peakVy) * 1.4 + Math.max(0, peakCurlVel) * 0.5 + stopBonus * 0.18;

      if (motionScore > bestScore) {
        bestScore = motionScore;
        bestSample = contactSample;
      }
    }

    if (!bestSample) {
      return null;
    }

    const confidence = Math.min(0.98, 0.45 + bestScore * 0.55 + Math.min(0.25, strength));
    return this.buildTapFromSample(bestSample, timestampMs, 'hybrid', confidence);
  }

  private detectVisionTap(timestampMs: number): TapEvent | null {
    const threshold = this.config.visualThreshold;
    let bestSample: FingerSample | null = null;
    let bestPeak = 0;

    for (const [fingerKey, history] of this.histories.entries()) {
      if (history.length < 3 || !this.canEmit(fingerKey, timestampMs)) continue;

      const latest = history[history.length - 1];
      if (!latest.inside) continue;

      // Require clear deceleration / stop at current frame.
      const prev = history[history.length - 2];
      const stopped = latest.vy < threshold * 0.3 && latest.vy <= prev.vy;
      if (!stopped) continue;

      let peakVy = -Infinity;
      let peakTime = -Infinity;
      for (let i = 0; i < history.length - 1; i++) {
        const s = history[i];
        if (timestampMs - s.timestamp > VISION_PEAK_WINDOW_MS) continue;
        const strikeMetric = Math.max(s.vy, s.vy * 0.8 + s.curlVel * 0.35);
        if (strikeMetric > peakVy) {
          peakVy = strikeMetric;
          peakTime = s.timestamp;
        }
      }

      if (peakVy >= threshold && timestampMs - peakTime >= 15 && peakVy > bestPeak) {
        bestPeak = peakVy;
        bestSample = latest;
      }
    }

    if (!bestSample) {
      return null;
    }

    const confidence = Math.min(0.95, 0.5 + (bestPeak / Math.max(0.1, threshold) - 1) * 0.25);
    return this.buildTapFromSample(bestSample, timestampMs, 'vision', confidence);
  }
}
