import { applyHomography } from '../core/homography';
import type { Matrix3x3, Point2D, Quad } from '../core/homography';
import { getKeyPolygon, LAYOUTS } from '../core/keyboardLayout';
import type { DriftOffset, LayoutId } from '../core/keyboardLayout';
import type { HandFrameInput } from '../core/tapDetector';
import type { GuideVisibility } from './settingsStore';

const HAND_CONNECTIONS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];

const FINGERTIP_INDICES = new Set([4, 8, 12, 16, 20]);
const CORNER_LABELS = ['SI', 'SD', 'ID', 'II']; // Superior Izq/Der, Inferior Der/Izq

interface Ripple {
  u: number;
  v: number;
  keyId: string | null;
  startedAt: number;
}

export interface DeskRenderState {
  video: HTMLVideoElement;
  hasLiveVideo: boolean;
  simulatorMode: boolean;
  mirrorX: boolean;
  rotate180: boolean;
  quad: Quad;
  H_keyToCam: Matrix3x3;
  layoutId: LayoutId;
  guideVisibility: GuideVisibility;
  calibrating: boolean;
  activeCornerIndex: number | null;
  assistedCornerIndex: number | null;
  assistedProgress: number;
  hands: HandFrameInput[];
  hoverKeys: Set<string>;
  drift: DriftOffset;
  fingerVelocities: Map<string, number>;
  visualThreshold: number;
  hudText?: string;
}

export class DeskRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private ripples: Ripple[] = [];
  private width = 640;
  private height = 400;
  private drawRect = { x: 0, y: 0, w: 640, h: 400 };
  private noiseCanvas: HTMLCanvasElement | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('No se pudo inicializar el contexto 2D del lienzo.');
    }
    this.ctx = ctx;
    this.noiseCanvas = this.buildSubtleGrain();
  }

  private buildSubtleGrain(): HTMLCanvasElement | null {
    if (typeof document === 'undefined') return null;
    const tile = document.createElement('canvas');
    tile.width = 96;
    tile.height = 96;
    const tctx = tile.getContext('2d');
    if (!tctx) return null;
    const img = tctx.createImageData(96, 96);
    for (let i = 0; i < img.data.length; i += 4) {
      const grain = 120 + Math.floor(Math.random() * 40);
      img.data[i] = grain;
      img.data[i + 1] = grain - 4;
      img.data[i + 2] = grain - 8;
      img.data[i + 3] = 10;
    }
    tctx.putImageData(img, 0, 0);
    return tile;
  }

  addRipple(u: number, v: number, keyId: string | null): void {
    this.ripples.push({ u, v, keyId, startedAt: performance.now() });
    if (this.ripples.length > 24) {
      this.ripples.shift();
    }
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
    this.width = rect.width;
    this.height = rect.height;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private normToCanvas(p: Point2D): Point2D {
    return {
      x: this.drawRect.x + p.x * this.drawRect.w,
      y: this.drawRect.y + p.y * this.drawRect.h,
    };
  }

  clientToNormalized(clientX: number, clientY: number): Point2D {
    const rect = this.canvas.getBoundingClientRect();
    const cx = clientX - rect.left;
    const cy = clientY - rect.top;
    const u = (cx - this.drawRect.x) / Math.max(1, this.drawRect.w);
    const v = (cy - this.drawRect.y) / Math.max(1, this.drawRect.h);
    return {
      x: Math.max(0, Math.min(1, u)),
      y: Math.max(0, Math.min(1, v)),
    };
  }

  findCornerHandleAt(clientX: number, clientY: number, quad: Quad, maxDistPx = 24): number | null {
    const rect = this.canvas.getBoundingClientRect();
    const cx = clientX - rect.left;
    const cy = clientY - rect.top;
    let bestIdx: number | null = null;
    let bestDist = maxDistPx;
    for (let i = 0; i < 4; i++) {
      const pt = this.normToCanvas(quad[i]);
      const dist = Math.hypot(cx - pt.x, cy - pt.y);
      if (dist <= bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  render(state: DeskRenderState): void {
    this.resize();
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    if (w <= 0 || h <= 0) return;

    ctx.clearRect(0, 0, w, h);

    if (state.hasLiveVideo && state.video.readyState >= 2 && state.video.videoWidth > 0) {
      this.drawLiveVideo(state.video, state.mirrorX, state.rotate180);
    } else {
      this.drawRect = { x: 0, y: 0, w, h };
      this.drawDeskSurface(state.simulatorMode);
    }

    const now = performance.now();
    this.ripples = this.ripples.filter((r) => now - r.startedAt < 560);

    // Draw projected keyboard unless completely invisible (always show faintly during calibration).
    if (state.guideVisibility !== 'invisible' || state.calibrating) {
      this.drawProjectedKeyboard(state, now);
    }

    // Draw live hand skeleton & fingertips.
    if (state.hands.length > 0) {
      this.drawHands(state);
    }

    // Draw calibration outline & draggable handles.
    if (state.calibrating) {
      this.drawCalibrationOverlay(state);
    } else if (state.hudText) {
      this.drawViewfinderHud(state.hudText);
    }

    // Always draw tactile tap ripples even in invisible mode.
    this.drawRipples(now);
  }

  private drawViewfinderHud(text: string): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.font = '500 11px "JetBrains Mono", monospace';
    const metrics = ctx.measureText(text);
    const padX = 9;
    const w = metrics.width + padX * 2;
    const h = 23;
    const x = 12;
    const y = 12;

    ctx.fillStyle = 'rgba(20, 17, 15, 0.72)';
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 5);
    ctx.fill();

    ctx.fillStyle = 'rgba(245, 239, 230, 0.88)';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + padX, y + h * 0.5 + 0.5);
    ctx.restore();
  }

  private drawLiveVideo(video: HTMLVideoElement, mirrorX: boolean, rotate180: boolean): void {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const vw = video.videoWidth;
    const vh = video.videoHeight;

    // Cover-fit so the viewfinder stays full-bleed while maintaining exact aspect ratio.
    const scale = Math.max(w / vw, h / vh);
    const drawW = vw * scale;
    const drawH = vh * scale;
    const drawX = (w - drawW) * 0.5;
    const drawY = (h - drawH) * 0.5;
    this.drawRect = { x: drawX, y: drawY, w: drawW, h: drawH };

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();

    ctx.translate(drawX + drawW * 0.5, drawY + drawH * 0.5);
    if (rotate180) {
      ctx.rotate(Math.PI);
    }
    if (mirrorX) {
      ctx.scale(-1, 1);
    }
    ctx.drawImage(video, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
    ctx.restore();

    // Gentle vignette so projected keycaps stay readable against bright tables.
    const grad = ctx.createRadialGradient(w * 0.5, h * 0.55, w * 0.15, w * 0.5, h * 0.5, w * 0.72);
    grad.addColorStop(0, 'rgba(20, 17, 15, 0.0)');
    grad.addColorStop(1, 'rgba(20, 17, 15, 0.34)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  private drawDeskSurface(simulatorMode: boolean): void {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;

    const bg = ctx.createLinearGradient(0, 0, 0, h);
    if (simulatorMode) {
      bg.addColorStop(0, '#201c18');
      bg.addColorStop(0.32, '#2d2620');
      bg.addColorStop(0.35, '#46392e');
      bg.addColorStop(1, '#2b231d');
    } else {
      bg.addColorStop(0, '#1e1b18');
      bg.addColorStop(0.36, '#26211d');
      bg.addColorStop(0.38, '#2f2822');
      bg.addColorStop(1, '#1d1916');
    }
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle overhead warm desk-lamp pool.
    const lamp = ctx.createRadialGradient(w * 0.5, h * 0.56, w * 0.04, w * 0.5, h * 0.62, w * 0.62);
    lamp.addColorStop(0, simulatorMode ? 'rgba(244, 224, 194, 0.18)' : 'rgba(244, 224, 194, 0.08)');
    lamp.addColorStop(0.65, 'rgba(244, 224, 194, 0.02)');
    lamp.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = lamp;
    ctx.fillRect(0, 0, w, h);

    // Horizon edge separating wall/monitor shadow from table surface.
    ctx.save();
    ctx.strokeStyle = simulatorMode ? 'rgba(255, 244, 226, 0.12)' : 'rgba(255, 244, 226, 0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h * 0.34);
    ctx.lineTo(w, h * 0.34);
    ctx.stroke();
    ctx.restore();

    if (this.noiseCanvas) {
      const pattern = ctx.createPattern(this.noiseCanvas, 'repeat');
      if (pattern) {
        ctx.fillStyle = pattern;
        ctx.fillRect(0, 0, w, h);
      }
    }

    if (!simulatorMode) {
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(245, 239, 230, 0.62)';
      ctx.font = '500 14px "Instrument Sans", "Inter", sans-serif';
      ctx.fillText('Coloca la cámara mirando a tu mesa despejada', w * 0.5, h * 0.20);
      ctx.fillStyle = 'rgba(245, 239, 230, 0.38)';
      ctx.font = '400 12px "Inter", sans-serif';
      ctx.fillText('Pulsa «Iniciar cámara» o «Probar sin cámara» para escribir ahora mismo', w * 0.5, h * 0.25);
      ctx.restore();
    } else {
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(245, 239, 230, 0.52)';
      ctx.font = '500 12px "JetBrains Mono", monospace';
      ctx.fillText('MODO SIMULADOR · HAZ CLIC EN LAS TECLAS SOBRE LA MESA', w * 0.5, h * 0.19);
      ctx.restore();
    }
  }

  private drawProjectedKeyboard(state: DeskRenderState, now: number): void {
    const ctx = this.ctx;
    const keys = LAYOUTS[state.layoutId];
    const subtle = state.guideVisibility === 'subtle' && !state.calibrating;
    const activeFlashes = new Map<string, number>();

    for (const r of this.ripples) {
      if (!r.keyId) continue;
      const alpha = Math.max(0, 1 - (now - r.startedAt) / 280);
      const prev = activeFlashes.get(r.keyId) ?? 0;
      if (alpha > prev) activeFlashes.set(r.keyId, alpha);
    }

    // Draw outer mat boundary subtly.
    const matCorners = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ].map((pt) =>
      this.normToCanvas(
        applyHomography(state.H_keyToCam, {
          x: pt.x + state.drift.dx,
          y: pt.y + state.drift.dy,
        }),
      ),
    );

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(matCorners[0].x, matCorners[0].y);
    for (let i = 1; i < 4; i++) ctx.lineTo(matCorners[i].x, matCorners[i].y);
    ctx.closePath();
    ctx.fillStyle = subtle ? 'rgba(245, 239, 230, 0.03)' : 'rgba(20, 17, 15, 0.24)';
    ctx.fill();
    ctx.strokeStyle = subtle ? 'rgba(245, 239, 230, 0.24)' : 'rgba(245, 239, 230, 0.34)';
    ctx.lineWidth = subtle ? 1 : 1.25;
    ctx.stroke();

    for (const key of keys) {
      const poly = getKeyPolygon(key).map((pt) =>
        this.normToCanvas(
          applyHomography(state.H_keyToCam, {
            x: pt.x + state.drift.dx,
            y: pt.y + state.drift.dy,
          }),
        ),
      );
      const isHovered = state.hoverKeys.has(key.id);
      const flash = activeFlashes.get(key.id) ?? 0;

      ctx.beginPath();
      ctx.moveTo(poly[0].x, poly[0].y);
      for (let i = 1; i < 4; i++) ctx.lineTo(poly[i].x, poly[i].y);
      ctx.closePath();

      if (flash > 0.01) {
        ctx.fillStyle = `rgba(218, 79, 34, ${(0.25 + flash * 0.58).toFixed(3)})`;
        ctx.fill();
        ctx.strokeStyle = `rgba(255, 236, 224, ${(0.6 + flash * 0.35).toFixed(3)})`;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      } else if (isHovered && !subtle) {
        ctx.fillStyle = 'rgba(245, 239, 230, 0.24)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(245, 239, 230, 0.72)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      } else if (!subtle) {
        ctx.fillStyle = key.type === 'char' ? 'rgba(245, 239, 230, 0.11)' : 'rgba(245, 239, 230, 0.16)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(245, 239, 230, 0.30)';
        ctx.lineWidth = 1;
        ctx.stroke();
      } else if (key.id === 'f' || key.id === 'j') {
        ctx.strokeStyle = 'rgba(245, 239, 230, 0.38)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      const center = this.normToCanvas(
        applyHomography(state.H_keyToCam, {
          x: key.cx + state.drift.dx,
          y: key.cy + state.drift.dy,
        }),
      );

      if (!subtle) {
        const keyWidthPx = Math.hypot(poly[1].x - poly[0].x, poly[1].y - poly[0].y);
        const fontSize = Math.max(9, Math.min(key.type === 'space' ? 11 : 14, keyWidthPx * 0.34));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font =
          key.type === 'space'
            ? `500 ${Math.max(9, fontSize - 1)}px "JetBrains Mono", monospace`
            : `600 ${fontSize}px "Instrument Sans", "Inter", sans-serif`;
        ctx.fillStyle =
          flash > 0.05
            ? 'rgba(255, 250, 245, 0.98)'
            : isHovered
              ? 'rgba(255, 250, 245, 0.95)'
              : 'rgba(245, 239, 230, 0.84)';
        ctx.fillText(key.label, center.x, center.y);

        // Tactile home-row nubs for F and J.
        if (key.id === 'f' || key.id === 'j') {
          ctx.fillStyle = 'rgba(218, 79, 34, 0.85)';
          ctx.fillRect(center.x - 5, center.y + fontSize * 0.72, 10, 2);
        }
      } else if (key.id === 'f' || key.id === 'j') {
        ctx.beginPath();
        ctx.arc(center.x, center.y, 3, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(218, 79, 34, 0.82)';
        ctx.fill();
      }
    }

    ctx.restore();
  }

  private drawHands(state: DeskRenderState): void {
    const ctx = this.ctx;
    ctx.save();

    for (const handFrame of state.hands) {
      const lm = handFrame.landmarks;
      if (lm.length < 21) continue;
      const isLeft = handFrame.hand === 'L';
      const strokeColor = isLeft ? 'rgba(235, 226, 210, 0.58)' : 'rgba(130, 206, 188, 0.62)';
      const tipColor = isLeft ? 'rgba(244, 162, 114, 0.95)' : 'rgba(92, 198, 174, 0.95)';

      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (const [a, b] of HAND_CONNECTIONS) {
        const pa = this.normToCanvas(lm[a]);
        const pb = this.normToCanvas(lm[b]);
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
      }
      ctx.stroke();

      for (let i = 0; i < lm.length; i++) {
        const pt = this.normToCanvas(lm[i]);
        const isTip = FINGERTIP_INDICES.has(i);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, isTip ? 5 : 2.3, 0, Math.PI * 2);
        ctx.fillStyle = isTip ? tipColor : 'rgba(255, 250, 244, 0.72)';
        ctx.fill();

        if (i === 8) {
          const vel = state.fingerVelocities.get(`${handFrame.hand}:index`) ?? 0;
          const intensity = Math.max(0, Math.min(1, vel / Math.max(0.25, state.visualThreshold)));
          if (intensity > 0.25) {
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 7 + intensity * 6, 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(218, 79, 34, ${(intensity * 0.85).toFixed(3)})`;
            ctx.lineWidth = 1.6;
            ctx.stroke();
          }
        }
      }
    }

    ctx.restore();
  }

  private drawCalibrationOverlay(state: DeskRenderState): void {
    const ctx = this.ctx;
    const corners = state.quad.map((p) => this.normToCanvas(p));

    ctx.save();
    ctx.setLineDash([6, 5]);
    ctx.strokeStyle = '#da4f22';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(corners[0].x, corners[0].y);
    for (let i = 1; i < 4; i++) ctx.lineTo(corners[i].x, corners[i].y);
    ctx.closePath();
    ctx.stroke();
    ctx.setLineDash([]);

    for (let i = 0; i < 4; i++) {
      const pt = corners[i];
      const isDragging = state.activeCornerIndex === i;
      const isAssisted = state.assistedCornerIndex === i;

      if (isAssisted && state.assistedProgress > 0) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 20, -Math.PI * 0.5, -Math.PI * 0.5 + state.assistedProgress * Math.PI * 2);
        ctx.strokeStyle = '#2f7f6d';
        ctx.lineWidth = 3;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(pt.x, pt.y, isDragging || isAssisted ? 13 : 11, 0, Math.PI * 2);
      ctx.fillStyle = isAssisted ? '#2f7f6d' : '#da4f22';
      ctx.fill();
      ctx.strokeStyle = '#fbf9f5';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.font = '600 9px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#fbf9f5';
      ctx.fillText(CORNER_LABELS[i], pt.x, pt.y + 0.5);
    }

    ctx.restore();
  }

  private drawRipples(now: number): void {
    const ctx = this.ctx;
    ctx.save();
    for (const r of this.ripples) {
      const t = Math.min(1, (now - r.startedAt) / 540);
      const eased = 1 - (1 - t) ** 3;
      const pt = this.normToCanvas({ x: r.u, y: r.v });
      const radius = 8 + eased * 32;
      const alpha = (1 - t) * 0.9;

      ctx.beginPath();
      ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(218, 79, 34, ${alpha.toFixed(3)})`;
      ctx.lineWidth = 2.2 * (1 - t * 0.5);
      ctx.stroke();
    }
    ctx.restore();
  }
}
