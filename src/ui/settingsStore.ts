import { cloneQuad, DEFAULT_DESK_QUAD } from '../core/homography';
import type { Quad } from '../core/homography';
import type { LayoutId } from '../core/keyboardLayout';
import type { DetectionMode } from '../core/tapDetector';
import type { GeminiModelId, GeminiThinkingLevel } from '../ai/geminiDecoder';

export type GuideVisibility = 'visible' | 'subtle' | 'invisible';
export type CameraMountPreset = 'monitor' | 'overhead' | 'front-inverted';

export const MOUNT_PRESETS: Array<{
  id: CameraMountPreset;
  label: string;
  mirrorX: boolean;
  rotate180: boolean;
}> = [
  { id: 'monitor', label: 'Monitor', mirrorX: true, rotate180: false },
  { id: 'overhead', label: 'Cenital atrás', mirrorX: false, rotate180: false },
  { id: 'front-inverted', label: 'Frente 180°', mirrorX: false, rotate180: true },
];

export interface AppSettings {
  apiKey: string;
  model: GeminiModelId;
  thinkingLevel: GeminiThinkingLevel;
  layoutId: LayoutId;
  detectionMode: DetectionMode;
  guideVisibility: GuideVisibility;
  mirrorX: boolean;
  rotate180: boolean;
  audioThreshold: number;
  visualThreshold: number;
  cooldownMs: number;
  autoDecodeEnabled: boolean;
  autoDecodeDelayMs: number;
  selectedDeviceId: string;
  simulatorNoise: boolean;
  quad: Quad;
}

const STORAGE_KEY = 'teclamesa:v1';

export const DEFAULT_SETTINGS: AppSettings = {
  apiKey: '',
  model: 'gemini-3.5-flash-lite',
  thinkingLevel: 'minimal',
  layoutId: 'es',
  detectionMode: 'hybrid',
  guideVisibility: 'visible',
  mirrorX: true,
  rotate180: false,
  audioThreshold: 0.085,
  visualThreshold: 0.85,
  cooldownMs: 140,
  autoDecodeEnabled: true,
  autoDecodeDelayMs: 950,
  selectedDeviceId: '',
  simulatorNoise: true,
  quad: cloneQuad(DEFAULT_DESK_QUAD),
};

function isValidPoint(p: unknown): p is { x: number; y: number } {
  if (!p || typeof p !== 'object') return false;
  const obj = p as Record<string, unknown>;
  return (
    typeof obj.x === 'number' &&
    typeof obj.y === 'number' &&
    Number.isFinite(obj.x) &&
    Number.isFinite(obj.y) &&
    obj.x >= 0 &&
    obj.x <= 1 &&
    obj.y >= 0 &&
    obj.y <= 1
  );
}

function isValidQuad(q: unknown): q is Quad {
  return Array.isArray(q) && q.length === 4 && q.every(isValidPoint);
}

export function loadSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_SETTINGS, quad: cloneQuad(DEFAULT_DESK_QUAD) };
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : DEFAULT_SETTINGS.apiKey,
      model:
        parsed.model === 'gemini-helium' || parsed.model === 'gemini-3.5-flash-lite'
          ? parsed.model
          : DEFAULT_SETTINGS.model,
      thinkingLevel:
        parsed.thinkingLevel === 'low' || parsed.thinkingLevel === 'minimal'
          ? parsed.thinkingLevel
          : DEFAULT_SETTINGS.thinkingLevel,
      layoutId: parsed.layoutId === 'us' || parsed.layoutId === 'es' ? parsed.layoutId : DEFAULT_SETTINGS.layoutId,
      detectionMode:
        parsed.detectionMode === 'vision' || parsed.detectionMode === 'hybrid'
          ? parsed.detectionMode
          : DEFAULT_SETTINGS.detectionMode,
      guideVisibility:
        parsed.guideVisibility === 'subtle' ||
        parsed.guideVisibility === 'invisible' ||
        parsed.guideVisibility === 'visible'
          ? parsed.guideVisibility
          : DEFAULT_SETTINGS.guideVisibility,
      mirrorX: typeof parsed.mirrorX === 'boolean' ? parsed.mirrorX : DEFAULT_SETTINGS.mirrorX,
      rotate180: typeof parsed.rotate180 === 'boolean' ? parsed.rotate180 : DEFAULT_SETTINGS.rotate180,
      audioThreshold:
        typeof parsed.audioThreshold === 'number' && Number.isFinite(parsed.audioThreshold)
          ? Math.max(0.015, Math.min(0.45, parsed.audioThreshold))
          : DEFAULT_SETTINGS.audioThreshold,
      visualThreshold:
        typeof parsed.visualThreshold === 'number' && Number.isFinite(parsed.visualThreshold)
          ? Math.max(0.25, Math.min(2.2, parsed.visualThreshold))
          : DEFAULT_SETTINGS.visualThreshold,
      cooldownMs:
        typeof parsed.cooldownMs === 'number' && Number.isFinite(parsed.cooldownMs)
          ? Math.max(60, Math.min(400, parsed.cooldownMs))
          : DEFAULT_SETTINGS.cooldownMs,
      autoDecodeEnabled:
        typeof parsed.autoDecodeEnabled === 'boolean'
          ? parsed.autoDecodeEnabled
          : DEFAULT_SETTINGS.autoDecodeEnabled,
      autoDecodeDelayMs:
        typeof parsed.autoDecodeDelayMs === 'number' && Number.isFinite(parsed.autoDecodeDelayMs)
          ? Math.max(400, Math.min(2500, parsed.autoDecodeDelayMs))
          : DEFAULT_SETTINGS.autoDecodeDelayMs,
      selectedDeviceId:
        typeof parsed.selectedDeviceId === 'string'
          ? parsed.selectedDeviceId
          : DEFAULT_SETTINGS.selectedDeviceId,
      simulatorNoise:
        typeof parsed.simulatorNoise === 'boolean' ? parsed.simulatorNoise : DEFAULT_SETTINGS.simulatorNoise,
      quad: isValidQuad(parsed.quad) ? cloneQuad(parsed.quad) : cloneQuad(DEFAULT_DESK_QUAD),
    };
  } catch {
    return { ...DEFAULT_SETTINGS, quad: cloneQuad(DEFAULT_DESK_QUAD) };
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or privacy mode errors.
  }
}
