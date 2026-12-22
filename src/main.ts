import './style.css';
import {
  cloneQuad,
  computeHomography,
  DEFAULT_DESK_QUAD,
  invertHomography,
  UNIT_QUAD,
} from './core/homography';
import type { Matrix3x3, Point2D } from './core/homography';
import { LAYOUT_LABELS, mapPointToCandidates, updateDriftOffset } from './core/keyboardLayout';
import type { DriftOffset, LayoutId } from './core/keyboardLayout';
import { TapDetector } from './core/tapDetector';
import type { HandFrameInput, TapEvent } from './core/tapDetector';
import {
  computeInsertPrefix,
  EMPTY_SESSION_USAGE,
  estimateRequestCostUsd,
  formatEstimatedUsd,
  formatTokenCount,
  formatWordForContext,
  shouldSuppressDuplicateSpace,
} from './core/textFormatting';
import type { SessionUsage, UsageStats } from './core/textFormatting';
import { countPracticeMatches, replaceWordSpan } from './core/textPatch';
import type { WordSpan } from './core/textPatch';
import {
  decodeVideoClipWithGemini,
  decodeWordWithGemini,
  GEMINI_MODELS,
  refineTextWithGemini,
  testGeminiConnection,
} from './ai/geminiDecoder';
import type { GeminiModelId, GeminiThinkingLevel } from './ai/geminiDecoder';
import { decodeWordLocally } from './ai/localDecoder';
import { AudioTapSensor } from './sensors/audioTapSensor';
import { ClipRecorder } from './sensors/clipRecorder';
import type { RecordedClip } from './sensors/clipRecorder';
import { HandTracker } from './sensors/handTracker';
import { DeskRenderer } from './ui/deskRenderer';
import { loadSettings, MOUNT_PRESETS, saveSettings } from './ui/settingsStore';
import type { AppSettings, GuideVisibility } from './ui/settingsStore';

const FINGER_SHORT: Record<TapEvent['finger'], string> = {
  thumb: 'pul',
  index: 'índ',
  middle: 'med',
  ring: 'anu',
  pinky: 'meñ',
};

const SOURCE_LABELS: Record<TapEvent['source'], string> = {
  hybrid: 'híbrido',
  vision: 'visión',
  simulated: 'simulado',
};

const PRACTICE_PHRASES: string[] = [
  'hola estoy probando el teclado en la mesa',
  'mañana quiero probar la cámara nueva',
  'funciona increíble con gemini en español',
  'gracias por crear este proyecto conmigo',
  'escribir sin teclado físico parece magia',
];

const GUIDE_CYCLE: GuideVisibility[] = ['visible', 'subtle', 'invisible'];
const GUIDE_LABELS: Record<GuideVisibility, string> = {
  visible: 'Guía: Visible',
  subtle: 'Guía: Sutil',
  invisible: 'Guía: Invisible',
};

const ASSISTED_HOLD_MS = 700;
const ASSISTED_STABILITY_RADIUS = 0.045;

interface DecodeJob {
  spanId: string;
  taps: TapEvent[];
  precedingText: string;
  layoutId: LayoutId;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildAppHtml(settings: AppSettings): string {
  const modelOptions = GEMINI_MODELS.map(
    (m) =>
      `<option value="${m.id}" ${settings.model === m.id ? 'selected' : ''}>${escapeHtml(m.label)} — ${escapeHtml(m.hint)}</option>`,
  ).join('');

  const mountPresetButtons = MOUNT_PRESETS.map((p) => {
    const active = settings.mirrorX === p.mirrorX && settings.rotate180 === p.rotate180;
    return `<button type="button" class="mount-chip" data-preset="${p.id}" aria-pressed="${active}">${escapeHtml(p.label)}</button>`;
  }).join('');

  const hasKey = settings.apiKey.trim().length > 0;

  return `
    <div class="studio-shell">
      <header class="studio-header">
        <div class="brand-group">
          <h1 class="brand-title">TeclaMesa</h1>
          <p class="brand-subtitle">Teclado invisible sobre tu mesa · MediaPipe + Audio + Gemini</p>
        </div>
        <div class="header-right">
          <div class="status-strip" aria-label="Estado del sistema">
            <span class="status-item">
              <span class="status-dot" id="dot-camera" data-state="off"></span>
              <span id="status-camera">Cámara inactiva</span>
            </span>
            <span class="status-item">
              <span class="status-dot" id="dot-mic" data-state="off"></span>
              <span id="status-mic">Micro inactivo</span>
            </span>
            <span class="status-item">
              <span class="status-dot" id="dot-decoder" data-state="${hasKey ? 'ok' : 'warn'}"></span>
              <span id="status-decoder">${hasKey ? 'Gemini listo' : 'Modo local'}</span>
            </span>
          </div>
          <div class="header-actions">
            <button type="button" class="btn" id="btn-calibrate" aria-pressed="false">Calibrar</button>
            <button type="button" class="btn" id="btn-settings" aria-expanded="false" aria-controls="settings-drawer">Ajustes</button>
          </div>
        </div>
      </header>

      <main class="workspace-grid">
        <section class="panel desk-stage" aria-label="Vista de la mesa y teclado proyectado">
          <div class="viewport-frame">
            <video id="desk-video" autoplay playsinline muted></video>
            <canvas id="desk-canvas" aria-label="Lienzo interactivo de la mesa"></canvas>
            <div class="calibration-banner" id="calibration-banner" hidden>
              <span id="calibration-text">Arrastra las 4 esquinas sobre tu mesa (SI, SD, ID, II).</span>
              <div class="mount-presets" role="group" aria-label="Colocación rápida de webcam externa">
                ${mountPresetButtons}
              </div>
              <div class="calibration-actions">
                <button type="button" class="btn btn-dark" id="btn-assist-corners">Tocar 4 esquinas</button>
                <button type="button" class="btn btn-dark" id="btn-reset-quad">Restablecer</button>
                <button type="button" class="btn btn-verify" id="btn-cal-done">Listo</button>
              </div>
            </div>
          </div>

          <div class="inline-notice" id="desk-notice" role="status" hidden></div>

          <div class="control-bar">
            <div class="control-row">
              <div class="control-cluster">
                <button type="button" class="btn btn-primary" id="btn-camera">Iniciar cámara</button>
                <button type="button" class="btn btn-toggle" id="btn-simulator" aria-pressed="false">Probar sin cámara</button>
                <button
                  type="button"
                  class="btn btn-compact"
                  id="btn-record-clip"
                  disabled
                  title="Inicia la cámara para grabar un clip corto y analizarlo con Gemini a 16 FPS"
                >Grabar clip (16 FPS)</button>
                <label class="sim-noise-label" id="sim-noise-wrap" hidden>
                  <input type="checkbox" id="chk-sim-noise" ${settings.simulatorNoise ? 'checked' : ''} />
                  <span>Simular imprecisión</span>
                </label>
              </div>

              <div class="control-cluster">
                <select id="quick-camera-select" class="quick-camera-select" aria-label="Seleccionar webcam" hidden></select>
                <button type="button" class="btn btn-compact" id="btn-guide">${GUIDE_LABELS[settings.guideVisibility]}</button>
                <button type="button" class="btn btn-compact btn-toggle" id="btn-mirror" aria-pressed="${settings.mirrorX}">Espejo</button>
                <button type="button" class="btn btn-compact btn-toggle" id="btn-rotate" aria-pressed="${settings.rotate180}">180°</button>
              </div>
            </div>

            <div class="control-row">
              <div class="segmented" role="group" aria-label="Modo de detección de pulsación">
                <button type="button" class="segmented-btn" id="mode-hybrid" aria-pressed="${settings.detectionMode === 'hybrid'}">Híbrido (Visión + Micro)</button>
                <button type="button" class="segmented-btn" id="mode-vision" aria-pressed="${settings.detectionMode === 'vision'}">Solo Visión</button>
              </div>

              <span class="field-value" id="layout-badge">${escapeHtml(LAYOUT_LABELS[settings.layoutId])}</span>
            </div>

            <div class="mic-meter-row">
              <span class="mic-label">Micrófono</span>
              <div class="mic-track" id="mic-track" title="Arrastra para ajustar el umbral del golpe en mesa" aria-label="Medidor de nivel y umbral de micrófono">
                <div class="mic-fill" id="mic-fill"></div>
                <div class="mic-threshold-marker" id="mic-threshold-marker"></div>
              </div>
              <span class="mic-value" id="mic-value">${Math.round(settings.audioThreshold * 100)}%</span>
              <button type="button" class="btn btn-compact" id="btn-cal-noise">Calibrar ruido</button>
            </div>
          </div>
        </section>

        <section class="panel writing-sheet" aria-label="Texto escrito y decodificador">
          <div class="sheet-topbar">
            <h2 class="sheet-label">Texto</h2>
            <div class="sheet-actions">
              <button type="button" class="btn btn-compact btn-toggle" id="btn-practice" aria-pressed="false">Frase de prueba</button>
              <button type="button" class="btn btn-compact" id="btn-refine">Refinar con Gemini</button>
              <button type="button" class="btn btn-compact" id="btn-copy">Copiar</button>
              <button type="button" class="btn btn-compact btn-ghost" id="btn-clear">Limpiar</button>
            </div>
          </div>

          <div class="quick-connect-bar" id="quick-connect-bar" ${hasKey ? 'hidden' : ''}>
            <div class="quick-connect-row">
              <input
                type="password"
                id="quick-api-key"
                class="input"
                placeholder="Pega tu API key de Google AI Studio…"
                autocomplete="off"
              />
              <button type="button" class="btn btn-compact btn-primary" id="btn-quick-connect">Conectar</button>
            </div>
            <div class="quick-connect-meta">
              <span>Con Google AI Pro tienes $10/mes en créditos API · <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">Obtener clave</a></span>
              <span class="quick-connect-status" id="quick-connect-status" role="status"></span>
            </div>
          </div>

          <div class="practice-bar" id="practice-bar" hidden>
            <span class="practice-phrase" id="practice-phrase">${escapeHtml(PRACTICE_PHRASES[0])}</span>
            <span class="practice-progress" id="practice-progress">0 / 7 palabras</span>
            <button type="button" class="btn btn-compact" id="btn-next-phrase">Siguiente</button>
          </div>

          <div class="output-wrap">
            <textarea
              id="output-text"
              placeholder="Aquí aparecerá lo que escribas sobre la mesa…"
              spellcheck="true"
            ></textarea>
          </div>

          <div class="buffer-section">
            <div class="buffer-row">
              <div class="buffer-taps" id="buffer-taps">
                <span class="buffer-empty">Esperando pulsaciones…</span>
              </div>
              <div class="control-cluster">
                <button type="button" class="btn btn-compact" id="btn-decode-now" disabled>Decodificar ahora</button>
                <button type="button" class="btn btn-compact" id="btn-space">Espacio</button>
              </div>
            </div>

            <div class="candidate-probs" id="candidate-probs"></div>

            <div class="suggestions-row">
              <div class="suggestion-chips" id="suggestion-chips"></div>
              <span class="decoder-meta" id="decoder-meta">${hasKey ? `${escapeHtml(settings.model)} listo` : 'Modo local · Conecta Gemini arriba'}</span>
            </div>
          </div>

          <footer class="telemetry-footer">
            <div class="telemetry-head">
              <span class="telemetry-title">Últimos toques</span>
              <div class="drift-readout">
                <span id="drift-value">Deriva Δx 0.000 · Δy 0.000</span>
                <button type="button" class="btn btn-compact btn-ghost" id="btn-reset-drift">Reset deriva</button>
              </div>
            </div>
            <ul class="tap-log" id="tap-log">
              <li class="tap-log-empty">Todavía no hay toques registrados.</li>
            </ul>
            <div class="usage-row" id="usage-row" hidden>
              <span id="usage-text">Sesión: 0 llamadas</span>
              <span id="usage-budget">Est. vs crédito $10/mes</span>
            </div>
          </footer>
        </section>
      </main>
    </div>

    <div class="drawer-backdrop" id="drawer-backdrop" data-open="false"></div>
    <aside class="settings-drawer" id="settings-drawer" data-open="false" aria-label="Ajustes de TeclaMesa">
      <div class="drawer-header">
        <h2 class="drawer-title">Ajustes</h2>
        <button type="button" class="btn btn-compact btn-ghost" id="btn-close-settings">Cerrar</button>
      </div>
      <div class="drawer-body">
        <div class="drawer-section">
          <h3 class="section-heading">Decodificador Gemini</h3>
          <div class="field">
            <label class="field-label" for="input-api-key">API key de Google AI Studio</label>
            <div class="key-input-row">
              <input type="password" id="input-api-key" class="input" placeholder="AIza…" value="${escapeHtml(settings.apiKey)}" autocomplete="off" />
              <button type="button" class="btn btn-compact" id="btn-toggle-key">Ver</button>
            </div>
            <p class="field-hint">
              Se guarda solo en tu navegador (localStorage). Con Google AI Pro tienes $10/mes en
              <a href="https://aistudio.google.com/billing" target="_blank" rel="noopener noreferrer">aistudio.google.com/billing</a>.
            </p>
          </div>

          <div class="control-cluster">
            <button type="button" class="btn btn-compact btn-primary" id="btn-test-gemini">Probar conexión</button>
            <button type="button" class="btn btn-compact" id="btn-clear-key">Borrar clave</button>
          </div>
          <div class="connection-status" id="connection-status" role="status"></div>

          <div class="field">
            <label class="field-label" for="select-model">Modelo</label>
            <select id="select-model" class="select">${modelOptions}</select>
          </div>

          <div class="field">
            <label class="field-label" for="select-thinking">Nivel de razonamiento</label>
            <select id="select-thinking" class="select">
              <option value="minimal" ${settings.thinkingLevel === 'minimal' ? 'selected' : ''}>Mínimo (latencia más baja)</option>
              <option value="low" ${settings.thinkingLevel === 'low' ? 'selected' : ''}>Bajo (algo más preciso)</option>
            </select>
          </div>
        </div>

        <div class="drawer-section">
          <h3 class="section-heading">Teclado y Webcam Externa</h3>
          <div class="field">
            <label class="field-label" for="select-layout">Distribución</label>
            <select id="select-layout" class="select">
              <option value="es" ${settings.layoutId === 'es' ? 'selected' : ''}>QWERTY Español (Ñ)</option>
              <option value="us" ${settings.layoutId === 'us' ? 'selected' : ''}>QWERTY US</option>
            </select>
          </div>

          <div class="field">
            <label class="field-label" for="select-camera">Dispositivo de cámara</label>
            <select id="select-camera" class="select">
              <option value="">Automática (prefiere externa USB)</option>
            </select>
          </div>
        </div>

        <div class="drawer-section">
          <h3 class="section-heading">Calibración fina</h3>
          <div class="field">
            <label class="field-label" for="range-audio">
              <span>Umbral micrófono</span>
              <span class="field-value" id="val-audio">${settings.audioThreshold.toFixed(3)}</span>
            </label>
            <input type="range" id="range-audio" class="range" min="0.02" max="0.40" step="0.005" value="${settings.audioThreshold}" />
          </div>

          <div class="field">
            <label class="field-label" for="range-visual">
              <span>Sensibilidad visual (Solo Visión)</span>
              <span class="field-value" id="val-visual">${settings.visualThreshold.toFixed(2)}</span>
            </label>
            <input type="range" id="range-visual" class="range" min="0.30" max="1.90" step="0.05" value="${settings.visualThreshold}" />
          </div>

          <div class="field">
            <label class="field-label" for="range-cooldown">
              <span>Cooldown entre toques (ms)</span>
              <span class="field-value" id="val-cooldown">${settings.cooldownMs} ms</span>
            </label>
            <input type="range" id="range-cooldown" class="range" min="60" max="320" step="10" value="${settings.cooldownMs}" />
          </div>

          <label class="checkbox-row">
            <input type="checkbox" id="chk-auto-decode" ${settings.autoDecodeEnabled ? 'checked' : ''} />
            <span>Auto-decodificar tras pausa</span>
          </label>

          <div class="field">
            <label class="field-label" for="range-auto-delay">
              <span>Pausa antes de decodificar</span>
              <span class="field-value" id="val-auto-delay">${settings.autoDecodeDelayMs} ms</span>
            </label>
            <input type="range" id="range-auto-delay" class="range" min="450" max="2200" step="50" value="${settings.autoDecodeDelayMs}" />
          </div>
        </div>

        <div class="drawer-section">
          <h3 class="section-heading">Cómo colocar tu webcam externa</h3>
          <ul class="placement-tips">
            <li>Usa el ajuste <strong>Monitor</strong> si está encima de la pantalla mirando hacia ti, <strong>Cenital atrás</strong> desde un brazo superior, o <strong>Frente 180°</strong> si está colgada boca abajo.</li>
            <li>Una inclinación de 45°–90° evita que unos dedos tapen a otros.</li>
            <li>En modo <strong>Híbrido (Visión + Micro)</strong> desactivamos la supresión de ruido para oír el golpe en la mesa.</li>
            <li>Prueba también <strong>Grabar clip (16 FPS)</strong> para comparar la decodificación directa de vídeo de Gemini.</li>
          </ul>
        </div>
      </div>
    </aside>
  `;
}

function getEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Elemento requerido no encontrado: #${id}`);
  }
  return el as T;
}

const settings: AppSettings = loadSettings();
const appRoot = getEl<HTMLDivElement>('app');
appRoot.innerHTML = buildAppHtml(settings);

// Elements
const videoEl = getEl<HTMLVideoElement>('desk-video');
const canvasEl = getEl<HTMLCanvasElement>('desk-canvas');
const dotCamera = getEl<HTMLSpanElement>('dot-camera');
const dotMic = getEl<HTMLSpanElement>('dot-mic');
const dotDecoder = getEl<HTMLSpanElement>('dot-decoder');
const statusCamera = getEl<HTMLSpanElement>('status-camera');
const statusMic = getEl<HTMLSpanElement>('status-mic');
const statusDecoder = getEl<HTMLSpanElement>('status-decoder');
const deskNotice = getEl<HTMLDivElement>('desk-notice');
const calibrationBanner = getEl<HTMLDivElement>('calibration-banner');
const calibrationText = getEl<HTMLSpanElement>('calibration-text');
const btnAssistCorners = getEl<HTMLButtonElement>('btn-assist-corners');
const btnResetQuad = getEl<HTMLButtonElement>('btn-reset-quad');
const btnCalDone = getEl<HTMLButtonElement>('btn-cal-done');
const btnCalibrate = getEl<HTMLButtonElement>('btn-calibrate');
const btnSettings = getEl<HTMLButtonElement>('btn-settings');
const btnCloseSettings = getEl<HTMLButtonElement>('btn-close-settings');
const drawerBackdrop = getEl<HTMLDivElement>('drawer-backdrop');
const settingsDrawer = getEl<HTMLElement>('settings-drawer');
const btnCamera = getEl<HTMLButtonElement>('btn-camera');
const btnSimulator = getEl<HTMLButtonElement>('btn-simulator');
const btnRecordClip = getEl<HTMLButtonElement>('btn-record-clip');
const quickCameraSelect = getEl<HTMLSelectElement>('quick-camera-select');
const simNoiseWrap = getEl<HTMLLabelElement>('sim-noise-wrap');
const chkSimNoise = getEl<HTMLInputElement>('chk-sim-noise');
const btnGuide = getEl<HTMLButtonElement>('btn-guide');
const btnMirror = getEl<HTMLButtonElement>('btn-mirror');
const btnRotate = getEl<HTMLButtonElement>('btn-rotate');
const modeHybrid = getEl<HTMLButtonElement>('mode-hybrid');
const modeVision = getEl<HTMLButtonElement>('mode-vision');
const layoutBadge = getEl<HTMLSpanElement>('layout-badge');
const micTrack = getEl<HTMLDivElement>('mic-track');
const micFill = getEl<HTMLDivElement>('mic-fill');
const micThresholdMarker = getEl<HTMLDivElement>('mic-threshold-marker');
const micValue = getEl<HTMLSpanElement>('mic-value');
const btnCalNoise = getEl<HTMLButtonElement>('btn-cal-noise');
const btnPractice = getEl<HTMLButtonElement>('btn-practice');
const practiceBar = getEl<HTMLDivElement>('practice-bar');
const practicePhraseEl = getEl<HTMLSpanElement>('practice-phrase');
const practiceProgressEl = getEl<HTMLSpanElement>('practice-progress');
const btnNextPhrase = getEl<HTMLButtonElement>('btn-next-phrase');
const quickConnectBar = getEl<HTMLDivElement>('quick-connect-bar');
const quickApiKey = getEl<HTMLInputElement>('quick-api-key');
const btnQuickConnect = getEl<HTMLButtonElement>('btn-quick-connect');
const quickConnectStatus = getEl<HTMLSpanElement>('quick-connect-status');
const btnRefine = getEl<HTMLButtonElement>('btn-refine');
const btnCopy = getEl<HTMLButtonElement>('btn-copy');
const btnClear = getEl<HTMLButtonElement>('btn-clear');
const outputText = getEl<HTMLTextAreaElement>('output-text');
const bufferTapsEl = getEl<HTMLDivElement>('buffer-taps');
const btnDecodeNow = getEl<HTMLButtonElement>('btn-decode-now');
const btnSpace = getEl<HTMLButtonElement>('btn-space');
const candidateProbsEl = getEl<HTMLDivElement>('candidate-probs');
const suggestionChipsEl = getEl<HTMLDivElement>('suggestion-chips');
const decoderMetaEl = getEl<HTMLSpanElement>('decoder-meta');
const driftValueEl = getEl<HTMLSpanElement>('drift-value');
const btnResetDrift = getEl<HTMLButtonElement>('btn-reset-drift');
const tapLogEl = getEl<HTMLUListElement>('tap-log');
const usageRow = getEl<HTMLDivElement>('usage-row');
const usageText = getEl<HTMLSpanElement>('usage-text');

// Drawer inputs
const inputApiKey = getEl<HTMLInputElement>('input-api-key');
const btnToggleKey = getEl<HTMLButtonElement>('btn-toggle-key');
const btnTestGemini = getEl<HTMLButtonElement>('btn-test-gemini');
const btnClearKey = getEl<HTMLButtonElement>('btn-clear-key');
const connectionStatus = getEl<HTMLDivElement>('connection-status');
const selectModel = getEl<HTMLSelectElement>('select-model');
const selectThinking = getEl<HTMLSelectElement>('select-thinking');
const selectLayout = getEl<HTMLSelectElement>('select-layout');
const selectCamera = getEl<HTMLSelectElement>('select-camera');
const rangeAudio = getEl<HTMLInputElement>('range-audio');
const valAudio = getEl<HTMLSpanElement>('val-audio');
const rangeVisual = getEl<HTMLInputElement>('range-visual');
const valVisual = getEl<HTMLSpanElement>('val-visual');
const rangeCooldown = getEl<HTMLInputElement>('range-cooldown');
const valCooldown = getEl<HTMLSpanElement>('val-cooldown');
const chkAutoDecode = getEl<HTMLInputElement>('chk-auto-decode');
const rangeAutoDelay = getEl<HTMLInputElement>('range-auto-delay');
const valAutoDelay = getEl<HTMLSpanElement>('val-auto-delay');

// Core state
let H_keyToCam: Matrix3x3 =
  computeHomography(UNIT_QUAD, settings.quad) ?? computeHomography(UNIT_QUAD, DEFAULT_DESK_QUAD)!;
let H_camToKey: Matrix3x3 = invertHomography(H_keyToCam) ?? H_keyToCam;
let drift: DriftOffset = { dx: 0, dy: 0 };
let latestHands: HandFrameInput[] = [];
let hoverKeys = new Set<string>();
let cameraActive = false;
let simulatorMode = false;
let calibrating = false;
let draggingCornerIndex: number | null = null;
let draggingMicThreshold = false;
let assistedCornerIndex: number | null = null;
let assistedAnchor: Point2D | null = null;
let assistedHoldStart = 0;
let assistedProgress = 0;
let pendingTaps: TapEvent[] = [];
let recentTaps: TapEvent[] = [];
let autoDecodeTimer: number | null = null;
let lastAutoCommitAt = 0;
let spanSeq = 0;
let wordSpans: WordSpan[] = [];
let decodeQueue: DecodeJob[] = [];
let queueRunning = false;
let lastCommittedSuggestions: { spanId: string; options: string[]; activeWord: string } | null = null;
let practiceOpen = false;
let practiceIndex = 0;
let sessionUsage: SessionUsage = { ...EMPTY_SESSION_USAGE };
let clipTimerId: number | null = null;
let rafId: number | null = null;
let tickAudioCtx: AudioContext | null = null;

const renderer = new DeskRenderer(canvasEl);
const handTracker = new HandTracker();
const clipRecorder = new ClipRecorder();
const tapDetector = new TapDetector({
  mode: settings.detectionMode,
  visualThreshold: settings.visualThreshold,
  cooldownMs: settings.cooldownMs,
  globalCooldownMs: 45,
  layoutId: settings.layoutId,
  drift,
});
const audioSensor = new AudioTapSensor((ts, strength) => {
  if (!cameraActive || calibrating || settings.detectionMode !== 'hybrid') return;
  const tap = tapDetector.onAudioOnset(ts, strength, H_camToKey);
  if (tap) {
    handleTapEvent(tap);
  }
}, settings.audioThreshold);

function playSubtleTick(): void {
  // Never emit synthetic clicks while the mic onset sensor is listening in Hybrid mode.
  if (audioSensor.active) return;
  try {
    if (!tickAudioCtx) {
      tickAudioCtx = new AudioContext();
    }
    if (tickAudioCtx.state === 'suspended') {
      void tickAudioCtx.resume();
    }
    const now = tickAudioCtx.currentTime;
    const osc = tickAudioCtx.createOscillator();
    const gain = tickAudioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1050, now);
    osc.frequency.exponentialRampToValueAtTime(340, now + 0.008);
    gain.gain.setValueAtTime(0.035, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.01);
    osc.connect(gain);
    gain.connect(tickAudioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.012);
  } catch {
    // Ignore audio context autoplay restrictions.
  }
}

function recomputeHomographies(): void {
  const keyToCam = computeHomography(UNIT_QUAD, settings.quad);
  const camToKey = keyToCam ? invertHomography(keyToCam) : null;
  if (keyToCam && camToKey) {
    H_keyToCam = keyToCam;
    H_camToKey = camToKey;
  }
}

function showNotice(message: string | null): void {
  if (!message) {
    deskNotice.hidden = true;
    deskNotice.textContent = '';
    return;
  }
  deskNotice.textContent = message;
  deskNotice.hidden = false;
}

function recordUsage(model: GeminiModelId, usage?: UsageStats): void {
  if (!usage) return;
  sessionUsage.calls += 1;
  sessionUsage.promptTokens += usage.promptTokens;
  sessionUsage.outputTokens += usage.outputTokens;
  sessionUsage.totalTokens += usage.totalTokens;
  sessionUsage.estimatedUsd += estimateRequestCostUsd(model, usage.promptTokens, usage.outputTokens);

  usageRow.hidden = false;
  usageText.textContent = `Sesión: ${sessionUsage.calls} ${sessionUsage.calls === 1 ? 'llamada' : 'llamadas'} · ${formatTokenCount(sessionUsage.totalTokens)} tokens (~${formatEstimatedUsd(sessionUsage.estimatedUsd)})`;
}

function updateThresholdMarkerUI(): void {
  const maxMeter = 0.45;
  const pct = Math.max(0, Math.min(100, (settings.audioThreshold / maxMeter) * 100));
  micThresholdMarker.style.left = `${pct}%`;
  micValue.textContent = `${Math.round(settings.audioThreshold * 100)}%`;
  valAudio.textContent = settings.audioThreshold.toFixed(3);
  rangeAudio.value = String(settings.audioThreshold);
}

function syncMountPresetButtons(): void {
  document.querySelectorAll<HTMLButtonElement>('.mount-chip').forEach((btn) => {
    const preset = MOUNT_PRESETS.find((p) => p.id === btn.dataset.preset);
    if (!preset) return;
    const isMatch = settings.mirrorX === preset.mirrorX && settings.rotate180 === preset.rotate180;
    btn.setAttribute('aria-pressed', String(isMatch));
  });
}

function updateStatusStrip(): void {
  if (cameraActive) {
    dotCamera.dataset.state = 'ok';
    const del = handTracker.activeDelegate ? ` (${handTracker.activeDelegate})` : '';
    statusCamera.textContent = `Cámara activa${del}`;
  } else if (simulatorMode) {
    dotCamera.dataset.state = 'active';
    statusCamera.textContent = 'Simulador';
  } else {
    dotCamera.dataset.state = 'off';
    statusCamera.textContent = 'Cámara inactiva';
  }

  if (audioSensor.active) {
    dotMic.dataset.state = settings.detectionMode === 'hybrid' ? 'ok' : 'warn';
    statusMic.textContent = settings.detectionMode === 'hybrid' ? 'Micro activo' : 'Micro en espera';
  } else {
    dotMic.dataset.state = 'off';
    statusMic.textContent = 'Micro inactivo';
  }

  const hasKey = settings.apiKey.trim().length > 0;
  if (hasKey) {
    dotDecoder.dataset.state = 'ok';
    statusDecoder.textContent = settings.model === 'gemini-helium' ? 'Gemini Helium' : 'Gemini 3.5 Flash-Lite';
  } else {
    dotDecoder.dataset.state = 'warn';
    statusDecoder.textContent = 'Modo local';
  }
  quickConnectBar.hidden = hasKey;
  btnRecordClip.disabled = !cameraActive;
}

function updatePracticeUI(): void {
  if (!practiceOpen) return;
  const phrase = PRACTICE_PHRASES[practiceIndex % PRACTICE_PHRASES.length];
  practicePhraseEl.textContent = phrase;
  const stats = countPracticeMatches(phrase, outputText.value);
  practiceProgressEl.textContent = stats.complete
    ? `¡Completada! ${stats.matched} / ${stats.total}`
    : `${stats.matched} / ${stats.total} palabras`;
  practiceProgressEl.dataset.complete = String(stats.complete);
}

function renderBufferAndTelemetry(): void {
  if (pendingTaps.length === 0) {
    bufferTapsEl.innerHTML = '<span class="buffer-empty">Esperando pulsaciones…</span>';
    btnDecodeNow.disabled = true;
  } else {
    bufferTapsEl.innerHTML = pendingTaps
      .map((t) => `<span class="raw-key">${escapeHtml(t.topKey.label)}</span>`)
      .join('');
    btnDecodeNow.disabled = false;
  }

  const lastTap = recentTaps[0];
  if (lastTap) {
    candidateProbsEl.innerHTML = lastTap.candidates
      .slice(0, 4)
      .map((c) => `<span>${escapeHtml(c.label)} ${Math.round(c.prob * 100)}%</span>`)
      .join('');
  } else {
    candidateProbsEl.textContent = '';
  }

  driftValueEl.textContent = `Deriva Δx ${drift.dx >= 0 ? '+' : ''}${drift.dx.toFixed(3)} · Δy ${drift.dy >= 0 ? '+' : ''}${drift.dy.toFixed(3)}`;

  if (recentTaps.length === 0) {
    tapLogEl.innerHTML = '<li class="tap-log-empty">Todavía no hay toques registrados.</li>';
  } else {
    tapLogEl.innerHTML = recentTaps
      .slice(0, 4)
      .map(
        (t) => `
          <li class="tap-log-item">
            <span>${t.hand}:${FINGER_SHORT[t.finger]}</span>
            <span class="tap-log-key">${escapeHtml(t.topKey.label)}</span>
            <span>${Math.round(t.topKey.prob * 100)}%</span>
            <span class="tap-log-source">${SOURCE_LABELS[t.source]}</span>
          </li>
        `,
      )
      .join('');
  }
}

function renderSuggestions(): void {
  if (!lastCommittedSuggestions || lastCommittedSuggestions.options.length === 0) {
    suggestionChipsEl.innerHTML = '';
    return;
  }

  const { spanId, options, activeWord } = lastCommittedSuggestions;
  suggestionChipsEl.innerHTML = options
    .map(
      (opt) =>
        `<button type="button" class="chip ${opt === activeWord ? 'chip-active' : ''}" data-word="${escapeHtml(opt)}">${escapeHtml(opt)}</button>`,
    )
    .join('');

  suggestionChipsEl.querySelectorAll<HTMLButtonElement>('.chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const replacement = btn.dataset.word;
      if (!replacement) return;
      const outcome = replaceWordSpan(outputText.value, wordSpans, spanId, replacement);
      if (!outcome.replaced) return;
      outputText.value = outcome.text;
      wordSpans = outcome.shiftedSpans;
      lastCommittedSuggestions = {
        ...lastCommittedSuggestions!,
        activeWord: replacement,
      };
      renderSuggestions();
      updatePracticeUI();
    });
  });
}

function clearAutoDecodeTimer(): void {
  if (autoDecodeTimer !== null) {
    window.clearTimeout(autoDecodeTimer);
    autoDecodeTimer = null;
  }
}

function scheduleAutoDecode(): void {
  clearAutoDecodeTimer();
  if (!settings.autoDecodeEnabled || pendingTaps.length === 0) return;
  autoDecodeTimer = window.setTimeout(() => {
    commitPendingWord(' ', true);
  }, settings.autoDecodeDelayMs);
}

function insertLiteralAtEnd(text: string): void {
  outputText.value += text;
  outputText.scrollTop = outputText.scrollHeight;
  if (text !== ' ') {
    lastCommittedSuggestions = null;
    renderSuggestions();
  }
  updatePracticeUI();
}

function commitPendingWord(suffix = ' ', fromAuto = false): void {
  clearAutoDecodeTimer();
  if (pendingTaps.length === 0) return;

  const tapsSnapshot = pendingTaps;
  pendingTaps = [];
  renderBufferAndTelemetry();

  const existing = outputText.value;
  const localResult = decodeWordLocally(tapsSnapshot, settings.layoutId);
  if (!localResult.word) return;

  const formattedWord = formatWordForContext(localResult.word, existing);
  const prefix = computeInsertPrefix(existing, formattedWord);
  const start = existing.length + prefix.length;
  const end = start + formattedWord.length;
  const spanId = `w-${++spanSeq}`;

  outputText.value = `${existing}${prefix}${formattedWord}${suffix}`;
  outputText.scrollTop = outputText.scrollHeight;
  if (fromAuto && suffix === ' ') {
    lastAutoCommitAt = performance.now();
  }

  const newSpan: WordSpan = { id: spanId, start, end, word: formattedWord, suffix };
  wordSpans = [...wordSpans.slice(-29), newSpan];

  const options = [
    formattedWord,
    ...localResult.alternatives
      .map((a) => formatWordForContext(a, existing))
      .filter((a) => a && a !== formattedWord),
  ].slice(0, 4);

  lastCommittedSuggestions = {
    spanId,
    options,
    activeWord: formattedWord,
  };
  renderSuggestions();
  updatePracticeUI();

  if (localResult.confidence >= 0.52) {
    drift = updateDriftOffset(tapsSnapshot, localResult.word, settings.layoutId, drift);
    tapDetector.updateConfig({ drift });
  }

  if (!settings.apiKey.trim()) {
    decoderMetaEl.dataset.engine = 'local';
    decoderMetaEl.dataset.state = 'local';
    decoderMetaEl.textContent = `Local · ${localResult.latencyMs} ms · ${Math.round(localResult.confidence * 100)}%`;
    renderBufferAndTelemetry();
    return;
  }

  // Enqueue non-blocking Gemini refinement so continuous typing never stalls.
  decodeQueue.push({
    spanId,
    taps: tapsSnapshot,
    precedingText: existing,
    layoutId: settings.layoutId,
  });
  decoderMetaEl.dataset.engine = 'gemini';
  decoderMetaEl.dataset.state = 'busy';
  decoderMetaEl.textContent =
    decodeQueue.length > 1
      ? `Refinando con Gemini (${decodeQueue.length} en cola)…`
      : `Refinando con ${settings.model}…`;
  renderBufferAndTelemetry();
  void drainDecodeQueue();
}

async function drainDecodeQueue(): Promise<void> {
  if (queueRunning) return;
  queueRunning = true;

  try {
    while (decodeQueue.length > 0) {
      const job = decodeQueue.shift()!;
      if (!settings.apiKey.trim()) continue;

      const result = await decodeWordWithGemini({
        apiKey: settings.apiKey,
        model: settings.model,
        thinkingLevel: settings.thinkingLevel,
        taps: job.taps,
        previousText: job.precedingText,
        layoutId: job.layoutId,
      });

      recordUsage(settings.model, result.usage);

      const refinedWord = formatWordForContext(result.word, job.precedingText);
      if (refinedWord) {
        const outcome = replaceWordSpan(outputText.value, wordSpans, job.spanId, refinedWord);
        if (outcome.replaced) {
          outputText.value = outcome.text;
          wordSpans = outcome.shiftedSpans;

          if (lastCommittedSuggestions && lastCommittedSuggestions.spanId === job.spanId) {
            const options = [
              refinedWord,
              ...result.alternatives
                .map((a) => formatWordForContext(a, job.precedingText))
                .filter((a) => a && a !== refinedWord),
            ].slice(0, 4);
            lastCommittedSuggestions = {
              spanId: job.spanId,
              options,
              activeWord: refinedWord,
            };
            renderSuggestions();
          }
          updatePracticeUI();
        }
      }

      if (result.confidence >= 0.58) {
        drift = updateDriftOffset(job.taps, result.word, job.layoutId, drift);
        tapDetector.updateConfig({ drift });
      }

      decoderMetaEl.dataset.engine = result.engine;
      if (result.warning) {
        decoderMetaEl.dataset.state = 'warn';
        decoderMetaEl.textContent = result.warning;
      } else if (result.engine === 'gemini') {
        decoderMetaEl.dataset.state = 'ok';
        decoderMetaEl.textContent = `${settings.model} · ${result.latencyMs} ms · ${Math.round(result.confidence * 100)}%`;
      } else {
        decoderMetaEl.dataset.state = 'local';
        decoderMetaEl.textContent = `Local · ${result.latencyMs} ms · ${Math.round(result.confidence * 100)}%`;
      }
      renderBufferAndTelemetry();
    }
  } finally {
    queueRunning = false;
  }
}

function handleTapEvent(tap: TapEvent): void {
  renderer.addRipple(tap.u, tap.v, tap.topKey.key);
  playSubtleTick();
  recentTaps = [tap, ...recentTaps].slice(0, 12);

  if (tap.topKey.type === 'space') {
    if (pendingTaps.length > 0) {
      commitPendingWord(' ', false);
    } else if (!shouldSuppressDuplicateSpace(outputText.value, lastAutoCommitAt, performance.now())) {
      insertLiteralAtEnd(' ');
    }
    renderBufferAndTelemetry();
    return;
  }

  if (tap.topKey.type === 'enter') {
    if (pendingTaps.length > 0) {
      commitPendingWord('\n', false);
    } else {
      insertLiteralAtEnd('\n');
    }
    renderBufferAndTelemetry();
    return;
  }

  if (tap.topKey.type === 'backspace') {
    clearAutoDecodeTimer();
    if (pendingTaps.length > 0) {
      pendingTaps.pop();
      scheduleAutoDecode();
    } else if (outputText.value.length > 0) {
      outputText.value = outputText.value.slice(0, -1);
      lastCommittedSuggestions = null;
      renderSuggestions();
      updatePracticeUI();
    }
    renderBufferAndTelemetry();
    return;
  }

  pendingTaps.push(tap);
  renderBufferAndTelemetry();
  scheduleAutoDecode();
}

function updateHoverKeysFromHands(hands: HandFrameInput[]): void {
  const nextHover = new Set<string>();
  const tipIndices = [4, 8, 12, 16, 20];
  for (const h of hands) {
    for (const idx of tipIndices) {
      const lm = h.landmarks[idx];
      if (!lm) continue;
      const p = H_camToKey;
      const w = p[6] * lm.x + p[7] * lm.y + p[8];
      if (Math.abs(w) < 1e-9) continue;
      const kx = (p[0] * lm.x + p[1] * lm.y + p[2]) / w;
      const ky = (p[3] * lm.x + p[4] * lm.y + p[5]) / w;
      const mapped = mapPointToCandidates(kx, ky, settings.layoutId, { drift, hand: h.hand, topN: 1 });
      if (mapped[0] && mapped[0].prob > 0.25) {
        nextHover.add(mapped[0].key);
      }
    }
  }
  hoverKeys = nextHover;
}

function stepAssistedCalibration(hands: HandFrameInput[], now: number): void {
  if (assistedCornerIndex === null) return;
  const cornerNames = [
    'Superior Izquierda (SI)',
    'Superior Derecha (SD)',
    'Inferior Derecha (ID)',
    'Inferior Izquierda (II)',
  ];

  const firstHand = hands[0];
  if (!firstHand || !firstHand.landmarks[8]) {
    assistedAnchor = null;
    assistedProgress = 0;
    calibrationText.textContent = `Mantén un dedo índice quieto en la esquina ${cornerNames[assistedCornerIndex]}.`;
    return;
  }

  const tip = firstHand.landmarks[8];
  const current: Point2D = { x: tip.x, y: tip.y };

  if (
    !assistedAnchor ||
    Math.hypot(current.x - assistedAnchor.x, current.y - assistedAnchor.y) > ASSISTED_STABILITY_RADIUS
  ) {
    assistedAnchor = current;
    assistedHoldStart = now;
    assistedProgress = 0;
    calibrationText.textContent = `Mantén firme el índice en la esquina ${cornerNames[assistedCornerIndex]}…`;
    return;
  }

  const elapsed = now - assistedHoldStart;
  assistedProgress = Math.min(1, elapsed / ASSISTED_HOLD_MS);

  if (elapsed >= ASSISTED_HOLD_MS) {
    settings.quad[assistedCornerIndex] = { x: current.x, y: current.y };
    recomputeHomographies();
    saveSettings(settings);
    renderer.addRipple(current.x, current.y, null);

    if (assistedCornerIndex < 3) {
      assistedCornerIndex += 1;
      assistedAnchor = null;
      assistedProgress = 0;
      calibrationText.textContent = `Esquina fijada. Ahora mantén el índice en ${cornerNames[assistedCornerIndex]}.`;
    } else {
      assistedCornerIndex = null;
      assistedAnchor = null;
      assistedProgress = 0;
      btnAssistCorners.textContent = 'Tocar 4 esquinas';
      calibrationText.textContent = '4 esquinas capturadas. Puedes ajustarlas arrastrando o pulsar «Listo».';
    }
  }
}

function renderLoop(): void {
  const now = performance.now();

  if (cameraActive) {
    const detected = handTracker.detectFrame(videoEl, {
      mirrorX: settings.mirrorX,
      rotate180: settings.rotate180,
    });

    if (detected) {
      latestHands = detected.hands;
      if (calibrating && assistedCornerIndex !== null) {
        stepAssistedCalibration(latestHands, now);
      } else if (!calibrating) {
        updateHoverKeysFromHands(latestHands);
        const events = tapDetector.pushFrame(detected.timestampMs, latestHands, H_camToKey);
        for (const ev of events) {
          handleTapEvent(ev);
        }
      }
    }
  }

  if (audioSensor.active) {
    const t = audioSensor.getTelemetry();
    const pct = Math.max(0, Math.min(100, (t.level / 0.45) * 100));
    micFill.style.width = `${pct.toFixed(1)}%`;
    micFill.dataset.hot = t.level >= settings.audioThreshold ? 'true' : 'false';
  } else {
    micFill.style.width = '0%';
    micFill.dataset.hot = 'false';
  }

  let hudText: string | undefined;
  if (cameraActive && !calibrating) {
    const stats = handTracker.getVideoStats(videoEl);
    const handsLabel = latestHands.length === 1 ? '1 mano' : `${latestHands.length} manos`;
    const del = handTracker.activeDelegate ?? 'CPU';
    const fpsPart = stats.fps > 0 ? `${stats.fps} fps · ` : '';
    const recPart = clipRecorder.isRecording ? 'REC · ' : '';
    hudText = `${recPart}${fpsPart}${handsLabel} · ${del}`;
  }

  renderer.render({
    video: videoEl,
    hasLiveVideo: cameraActive,
    simulatorMode,
    mirrorX: settings.mirrorX,
    rotate180: settings.rotate180,
    quad: settings.quad,
    H_keyToCam,
    layoutId: settings.layoutId,
    guideVisibility: settings.guideVisibility,
    calibrating,
    activeCornerIndex: draggingCornerIndex,
    assistedCornerIndex,
    assistedProgress,
    hands: cameraActive ? latestHands : [],
    hoverKeys,
    drift,
    fingerVelocities: tapDetector.getActiveVelocities(),
    visualThreshold: settings.visualThreshold,
    hudText,
  });

  rafId = window.requestAnimationFrame(renderLoop);
}

async function populateCameras(): Promise<void> {
  try {
    const devices = await handTracker.enumerateCameras();
    const selected = settings.selectedDeviceId || handTracker.currentDeviceId;
    const optionsHtml =
      '<option value="">Automática (prefiere externa USB)</option>' +
      devices
        .map((d) => {
          const tag = d.isLikelyExternal ? ' · Externa' : '';
          return `<option value="${escapeHtml(d.deviceId)}" ${selected === d.deviceId ? 'selected' : ''}>${escapeHtml(d.label + tag)}</option>`;
        })
        .join('');
    selectCamera.innerHTML = optionsHtml;

    if (devices.length >= 2) {
      quickCameraSelect.innerHTML = devices
        .map((d) => {
          const tag = d.isLikelyExternal ? ' (USB)' : '';
          return `<option value="${escapeHtml(d.deviceId)}" ${selected === d.deviceId ? 'selected' : ''}>${escapeHtml(d.label + tag)}</option>`;
        })
        .join('');
      quickCameraSelect.hidden = false;
    } else {
      quickCameraSelect.hidden = true;
    }
  } catch {
    // Ignore device enumeration errors.
  }
}

async function startCameraSession(): Promise<void> {
  showNotice(null);
  btnCamera.disabled = true;
  btnCamera.textContent = 'Cargando modelo…';

  if (simulatorMode) {
    simulatorMode = false;
    btnSimulator.setAttribute('aria-pressed', 'false');
    simNoiseWrap.hidden = true;
  }

  try {
    const activeId = await handTracker.startCamera(videoEl, settings.selectedDeviceId || undefined);
    if (!settings.selectedDeviceId && activeId) {
      settings.selectedDeviceId = activeId;
      saveSettings(settings);
    }
    await populateCameras();
    await handTracker.ensureLoaded();
    cameraActive = true;
    tapDetector.reset();
    btnCamera.textContent = 'Detener';
    btnCamera.classList.remove('btn-primary');
    btnCamera.classList.add('btn-toggle');
    btnCamera.setAttribute('aria-pressed', 'true');

    if (settings.detectionMode === 'hybrid') {
      try {
        await audioSensor.start();
      } catch {
        settings.detectionMode = 'vision';
        saveSettings(settings);
        syncDetectionModeButtons();
        showNotice('No se pudo activar el micrófono. Cambiado temporalmente a modo Solo Visión.');
      }
    }
  } catch (err) {
    handTracker.stopCamera(videoEl);
    cameraActive = false;
    btnCamera.textContent = 'Iniciar cámara';
    btnCamera.classList.add('btn-primary');
    btnCamera.classList.remove('btn-toggle');
    btnCamera.setAttribute('aria-pressed', 'false');
    const msg = err instanceof Error ? err.message : 'Permiso denegado o cámara no disponible.';
    showNotice(`No se pudo iniciar la cámara (${msg}). Puedes usar «Probar sin cámara» para probar el teclado.`);
  } finally {
    btnCamera.disabled = false;
    updateStatusStrip();
  }
}

function stopCameraSession(): void {
  if (clipRecorder.isRecording) {
    clipRecorder.dispose();
    resetRecordButton();
  }
  handTracker.stopCamera(videoEl);
  audioSensor.stop();
  cameraActive = false;
  latestHands = [];
  hoverKeys.clear();
  assistedCornerIndex = null;
  assistedProgress = 0;
  btnCamera.textContent = 'Iniciar cámara';
  btnCamera.classList.add('btn-primary');
  btnCamera.classList.remove('btn-toggle');
  btnCamera.setAttribute('aria-pressed', 'false');
  updateStatusStrip();
}

function resetRecordButton(): void {
  if (clipTimerId !== null) {
    window.clearInterval(clipTimerId);
    clipTimerId = null;
  }
  btnRecordClip.classList.remove('btn-recording');
  btnRecordClip.textContent = 'Grabar clip (16 FPS)';
  btnRecordClip.disabled = !cameraActive;
}

async function analyzeRecordedClip(clip: RecordedClip | null): Promise<void> {
  resetRecordButton();
  if (!clip) {
    showNotice('No se grabó ningún vídeo.');
    return;
  }
  if (!settings.apiKey.trim()) {
    showNotice('Conecta tu API key de Gemini para analizar clips de vídeo a 16 FPS.');
    return;
  }

  btnRecordClip.disabled = true;
  btnRecordClip.textContent = 'Analizando clip…';
  decoderMetaEl.dataset.engine = 'gemini';
  decoderMetaEl.dataset.state = 'busy';
  decoderMetaEl.textContent = `Analizando vídeo (${clip.sizeKb} KB · 16 FPS)…`;

  try {
    const res = await decodeVideoClipWithGemini({
      apiKey: settings.apiKey,
      model: settings.model,
      base64Video: clip.base64,
      mimeType: clip.mimeType,
      fps: 16,
      layoutId: settings.layoutId,
      previousText: outputText.value,
    });
    recordUsage(settings.model, res.usage);

    if (res.text) {
      const existing = outputText.value;
      const formatted = formatWordForContext(res.text, existing);
      const prefix = computeInsertPrefix(existing, formatted);
      const start = existing.length + prefix.length;
      const end = start + formatted.length;
      outputText.value = `${existing}${prefix}${formatted} `;
      outputText.scrollTop = outputText.scrollHeight;

      const spanId = `clip-${++spanSeq}`;
      wordSpans = [...wordSpans.slice(-29), { id: spanId, start, end, word: formatted, suffix: ' ' }];
      lastCommittedSuggestions = {
        spanId,
        options: [formatted, ...res.alternatives.filter((a) => a !== formatted)].slice(0, 4),
        activeWord: formatted,
      };
      renderSuggestions();
      updatePracticeUI();
    }

    decoderMetaEl.dataset.engine = 'gemini';
    decoderMetaEl.dataset.state = 'ok';
    decoderMetaEl.textContent = `Clip 16 FPS · ${res.latencyMs} ms · ${Math.round(res.confidence * 100)}%`;
    if (res.notes) {
      showNotice(`Análisis de vídeo: ${res.notes}`);
    }
  } catch (err) {
    decoderMetaEl.dataset.state = 'warn';
    decoderMetaEl.textContent = 'Error analizando clip';
    showNotice(err instanceof Error ? `No se pudo analizar el clip: ${err.message}` : 'Error al analizar vídeo.');
  } finally {
    resetRecordButton();
  }
}

function syncDetectionModeButtons(): void {
  modeHybrid.setAttribute('aria-pressed', String(settings.detectionMode === 'hybrid'));
  modeVision.setAttribute('aria-pressed', String(settings.detectionMode === 'vision'));
  tapDetector.updateConfig({ mode: settings.detectionMode });
}

function setCalibrating(active: boolean): void {
  calibrating = active;
  btnCalibrate.setAttribute('aria-pressed', String(active));
  calibrationBanner.hidden = !active;
  if (!active) {
    draggingCornerIndex = null;
    assistedCornerIndex = null;
    assistedAnchor = null;
    assistedProgress = 0;
    btnAssistCorners.textContent = 'Tocar 4 esquinas';
    canvasEl.dataset.cursor = simulatorMode ? 'pointer' : 'default';
  } else {
    syncMountPresetButtons();
    calibrationText.textContent = 'Arrastra las 4 esquinas sobre tu mesa (SI, SD, ID, II).';
  }
}

function setDrawerOpen(open: boolean): void {
  settingsDrawer.dataset.open = String(open);
  drawerBackdrop.dataset.open = String(open);
  btnSettings.setAttribute('aria-expanded', String(open));
  if (open) {
    void populateCameras();
  }
}

// Event bindings
btnCamera.addEventListener('click', () => {
  if (cameraActive) {
    stopCameraSession();
  } else {
    void startCameraSession();
  }
});

btnSimulator.addEventListener('click', () => {
  if (cameraActive) {
    stopCameraSession();
  }
  simulatorMode = !simulatorMode;
  btnSimulator.setAttribute('aria-pressed', String(simulatorMode));
  simNoiseWrap.hidden = !simulatorMode;
  showNotice(null);
  canvasEl.dataset.cursor = simulatorMode && !calibrating ? 'pointer' : 'default';
  if (simulatorMode && settings.guideVisibility === 'invisible') {
    settings.guideVisibility = 'visible';
    btnGuide.textContent = GUIDE_LABELS.visible;
    saveSettings(settings);
  } else if (!simulatorMode) {
    hoverKeys.clear();
  }
  updateStatusStrip();
});

btnRecordClip.addEventListener('click', async () => {
  if (!cameraActive) return;

  if (clipRecorder.isRecording) {
    const clip = await clipRecorder.stop();
    await analyzeRecordedClip(clip);
    return;
  }

  if (!settings.apiKey.trim()) {
    showNotice('Conecta primero tu API key de Gemini en la barra superior o en Ajustes para analizar clips.');
    return;
  }

  showNotice(null);
  try {
    await clipRecorder.start(canvasEl, (autoClip) => {
      void analyzeRecordedClip(autoClip);
    });
    btnRecordClip.classList.add('btn-recording');
    btnRecordClip.textContent = 'Grabando 0.0s · Analizar';
    clipTimerId = window.setInterval(() => {
      const secs = (clipRecorder.elapsedMs / 1000).toFixed(1);
      btnRecordClip.textContent = `Grabando ${secs}s · Analizar`;
    }, 100);
  } catch (err) {
    resetRecordButton();
    showNotice(err instanceof Error ? err.message : 'No se pudo iniciar la grabación de vídeo.');
  }
});

chkSimNoise.addEventListener('change', () => {
  settings.simulatorNoise = chkSimNoise.checked;
  saveSettings(settings);
});

btnGuide.addEventListener('click', () => {
  const idx = GUIDE_CYCLE.indexOf(settings.guideVisibility);
  settings.guideVisibility = GUIDE_CYCLE[(idx + 1) % GUIDE_CYCLE.length];
  btnGuide.textContent = GUIDE_LABELS[settings.guideVisibility];
  saveSettings(settings);
});

btnMirror.addEventListener('click', () => {
  settings.mirrorX = !settings.mirrorX;
  btnMirror.setAttribute('aria-pressed', String(settings.mirrorX));
  syncMountPresetButtons();
  saveSettings(settings);
});

btnRotate.addEventListener('click', () => {
  settings.rotate180 = !settings.rotate180;
  btnRotate.setAttribute('aria-pressed', String(settings.rotate180));
  syncMountPresetButtons();
  saveSettings(settings);
});

document.querySelectorAll<HTMLButtonElement>('.mount-chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    const preset = MOUNT_PRESETS.find((p) => p.id === btn.dataset.preset);
    if (!preset) return;
    settings.mirrorX = preset.mirrorX;
    settings.rotate180 = preset.rotate180;
    btnMirror.setAttribute('aria-pressed', String(settings.mirrorX));
    btnRotate.setAttribute('aria-pressed', String(settings.rotate180));
    syncMountPresetButtons();
    saveSettings(settings);
  });
});

modeHybrid.addEventListener('click', async () => {
  settings.detectionMode = 'hybrid';
  syncDetectionModeButtons();
  saveSettings(settings);
  if (cameraActive && !audioSensor.active) {
    try {
      await audioSensor.start();
      showNotice(null);
    } catch {
      showNotice('No se pudo abrir el micrófono. Revisa los permisos del navegador.');
    }
  }
  updateStatusStrip();
});

modeVision.addEventListener('click', () => {
  settings.detectionMode = 'vision';
  syncDetectionModeButtons();
  saveSettings(settings);
  updateStatusStrip();
});

btnCalibrate.addEventListener('click', () => setCalibrating(!calibrating));
btnCalDone.addEventListener('click', () => setCalibrating(false));

btnResetQuad.addEventListener('click', () => {
  settings.quad = cloneQuad(DEFAULT_DESK_QUAD);
  recomputeHomographies();
  saveSettings(settings);
});

btnAssistCorners.addEventListener('click', () => {
  if (!cameraActive) {
    showNotice('Inicia la cámara para usar la captura asistida con dedo índice, o arrastra las 4 esquinas directamente.');
    return;
  }
  if (assistedCornerIndex !== null) {
    assistedCornerIndex = null;
    assistedAnchor = null;
    assistedProgress = 0;
    btnAssistCorners.textContent = 'Tocar 4 esquinas';
    calibrationText.textContent = 'Arrastra las 4 esquinas sobre tu mesa (SI, SD, ID, II).';
    return;
  }
  assistedCornerIndex = 0;
  assistedAnchor = null;
  assistedHoldStart = performance.now();
  assistedProgress = 0;
  btnAssistCorners.textContent = 'Cancelar captura';
  calibrationText.textContent = 'Mantén un dedo índice quieto en la esquina Superior Izquierda (SI).';
});

btnCalNoise.addEventListener('click', async () => {
  btnCalNoise.disabled = true;
  btnCalNoise.textContent = 'Midiendo…';
  try {
    if (!audioSensor.active) {
      await audioSensor.start();
    }
    const recommended = await audioSensor.calibrateFromAmbient(1000);
    settings.audioThreshold = recommended;
    saveSettings(settings);
    updateThresholdMarkerUI();
    showNotice(`Umbral acústico calibrado en ${Math.round(recommended * 100)}%.`);
  } catch {
    showNotice('No se pudo acceder al micrófono para calibrar el ruido ambiente.');
  } finally {
    btnCalNoise.disabled = false;
    btnCalNoise.textContent = 'Calibrar ruido';
    updateStatusStrip();
  }
});

// Dragging threshold directly on the mic bar
function updateThresholdFromPointer(clientX: number): void {
  const rect = micTrack.getBoundingClientRect();
  const ratio = Math.max(0.04, Math.min(0.95, (clientX - rect.left) / Math.max(1, rect.width)));
  const threshold = Number((ratio * 0.45).toFixed(3));
  settings.audioThreshold = threshold;
  audioSensor.setThreshold(threshold);
  updateThresholdMarkerUI();
  saveSettings(settings);
}

micTrack.addEventListener('pointerdown', (e) => {
  draggingMicThreshold = true;
  micTrack.setPointerCapture(e.pointerId);
  updateThresholdFromPointer(e.clientX);
});

micTrack.addEventListener('pointermove', (e) => {
  if (!draggingMicThreshold) return;
  updateThresholdFromPointer(e.clientX);
});

micTrack.addEventListener('pointerup', () => {
  draggingMicThreshold = false;
});

// Canvas pointer interactions (calibration drag + simulator clicks)
canvasEl.addEventListener('pointerdown', (e) => {
  if (calibrating) {
    const idx = renderer.findCornerHandleAt(e.clientX, e.clientY, settings.quad, 26);
    if (idx !== null) {
      draggingCornerIndex = idx;
      assistedCornerIndex = null;
      canvasEl.setPointerCapture(e.pointerId);
      canvasEl.dataset.cursor = 'grabbing';
    }
    return;
  }

  if (simulatorMode) {
    const uv = renderer.clientToNormalized(e.clientX, e.clientY);
    const p = H_camToKey;
    const w = p[6] * uv.x + p[7] * uv.y + p[8];
    const kx = (p[0] * uv.x + p[1] * uv.y + p[2]) / w;
    const ky = (p[3] * uv.x + p[4] * uv.y + p[5]) / w;
    if (kx >= -0.05 && kx <= 1.05 && ky >= -0.05 && ky <= 1.05) {
      const jitter = settings.simulatorNoise ? 0.022 : 0;
      const tap = tapDetector.createSimulatedTap(kx, ky, uv.x, uv.y, jitter);
      handleTapEvent(tap);
    }
  }
});

canvasEl.addEventListener('pointermove', (e) => {
  if (calibrating) {
    if (draggingCornerIndex !== null) {
      const uv = renderer.clientToNormalized(e.clientX, e.clientY);
      settings.quad[draggingCornerIndex] = uv;
      recomputeHomographies();
      return;
    }
    const over = renderer.findCornerHandleAt(e.clientX, e.clientY, settings.quad, 24);
    canvasEl.dataset.cursor = over !== null ? 'grab' : 'default';
    return;
  }

  if (simulatorMode) {
    const uv = renderer.clientToNormalized(e.clientX, e.clientY);
    const p = H_camToKey;
    const w = p[6] * uv.x + p[7] * uv.y + p[8];
    const kx = (p[0] * uv.x + p[1] * uv.y + p[2]) / w;
    const ky = (p[3] * uv.x + p[4] * uv.y + p[5]) / w;
    if (kx >= -0.05 && kx <= 1.05 && ky >= -0.05 && ky <= 1.05) {
      const mapped = mapPointToCandidates(kx, ky, settings.layoutId, { drift, topN: 1 });
      hoverKeys = new Set(mapped[0] ? [mapped[0].key] : []);
      canvasEl.dataset.cursor = 'pointer';
    } else {
      hoverKeys.clear();
      canvasEl.dataset.cursor = 'default';
    }
  }
});

canvasEl.addEventListener('pointerup', () => {
  if (draggingCornerIndex !== null) {
    draggingCornerIndex = null;
    canvasEl.dataset.cursor = 'grab';
    saveSettings(settings);
  }
});

canvasEl.addEventListener('pointerleave', () => {
  if (!cameraActive && !calibrating) {
    hoverKeys.clear();
  }
});

// Quick-connect 1-step Gemini API key bar
btnQuickConnect.addEventListener('click', async () => {
  const key = quickApiKey.value.trim();
  if (!key) {
    quickConnectStatus.textContent = 'Pega una clave primero.';
    return;
  }
  btnQuickConnect.disabled = true;
  btnQuickConnect.textContent = 'Probando…';
  quickConnectStatus.textContent = '';

  try {
    const res = await testGeminiConnection(key, settings.model);
    if (res.ok) {
      settings.apiKey = key;
      inputApiKey.value = key;
      quickApiKey.value = '';
      saveSettings(settings);
      recordUsage(settings.model, res.usage);
      updateStatusStrip();
      decoderMetaEl.dataset.engine = 'gemini';
      decoderMetaEl.dataset.state = 'ok';
      decoderMetaEl.textContent = `${settings.model} · conectado (${res.latencyMs} ms)`;
    } else {
      quickConnectStatus.textContent = res.message;
    }
  } finally {
    btnQuickConnect.disabled = false;
    btnQuickConnect.textContent = 'Conectar';
  }
});

quickApiKey.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    btnQuickConnect.click();
  }
});

// Practice phrase toggle & live match tracker
btnPractice.addEventListener('click', () => {
  practiceOpen = !practiceOpen;
  btnPractice.setAttribute('aria-pressed', String(practiceOpen));
  practiceBar.hidden = !practiceOpen;
  updatePracticeUI();
});

btnNextPhrase.addEventListener('click', () => {
  practiceIndex = (practiceIndex + 1) % PRACTICE_PHRASES.length;
  updatePracticeUI();
});

outputText.addEventListener('input', () => {
  updatePracticeUI();
});

// Writing sheet buttons
btnDecodeNow.addEventListener('click', () => {
  commitPendingWord(' ', false);
});

btnSpace.addEventListener('click', () => {
  if (pendingTaps.length > 0) {
    commitPendingWord(' ', false);
  } else if (!shouldSuppressDuplicateSpace(outputText.value, lastAutoCommitAt, performance.now())) {
    insertLiteralAtEnd(' ');
  }
});

btnCopy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(outputText.value);
    const prev = btnCopy.textContent;
    btnCopy.textContent = 'Copiado';
    window.setTimeout(() => {
      btnCopy.textContent = prev;
    }, 1200);
  } catch {
    showNotice('No se pudo copiar automáticamente al portapapeles.');
  }
});

btnClear.addEventListener('click', () => {
  clearAutoDecodeTimer();
  pendingTaps = [];
  decodeQueue = [];
  wordSpans = [];
  outputText.value = '';
  lastCommittedSuggestions = null;
  lastAutoCommitAt = 0;
  renderSuggestions();
  renderBufferAndTelemetry();
  updatePracticeUI();
});

btnRefine.addEventListener('click', async () => {
  const current = outputText.value.trim();
  if (!current) return;
  if (!settings.apiKey.trim()) {
    quickConnectBar.hidden = false;
    quickApiKey.focus();
    quickConnectStatus.textContent = 'Conecta tu clave para refinar con Gemini.';
    return;
  }

  btnRefine.disabled = true;
  btnRefine.textContent = 'Refinando…';
  try {
    const res = await refineTextWithGemini({
      apiKey: settings.apiKey,
      model: settings.model,
      thinkingLevel: settings.thinkingLevel,
      text: current,
    });
    recordUsage(settings.model, res.usage);
    outputText.value = res.refinedText;
    wordSpans = [];
    decoderMetaEl.dataset.engine = 'gemini';
    decoderMetaEl.dataset.state = 'ok';
    decoderMetaEl.textContent = `Texto refinado · ${res.latencyMs} ms`;
    lastCommittedSuggestions = null;
    renderSuggestions();
    updatePracticeUI();
  } catch (err) {
    showNotice(err instanceof Error ? `No se pudo refinar: ${err.message}` : 'Error al refinar con Gemini.');
  } finally {
    btnRefine.disabled = false;
    btnRefine.textContent = 'Refinar con Gemini';
  }
});

btnResetDrift.addEventListener('click', () => {
  drift = { dx: 0, dy: 0 };
  tapDetector.updateConfig({ drift });
  renderBufferAndTelemetry();
});

// Settings Drawer bindings
btnSettings.addEventListener('click', () => setDrawerOpen(true));
btnCloseSettings.addEventListener('click', () => setDrawerOpen(false));
drawerBackdrop.addEventListener('click', () => setDrawerOpen(false));
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && settingsDrawer.dataset.open === 'true') {
    setDrawerOpen(false);
  }
});

inputApiKey.addEventListener('input', () => {
  settings.apiKey = inputApiKey.value.trim();
  saveSettings(settings);
  updateStatusStrip();
  if (!settings.apiKey) {
    decoderMetaEl.dataset.engine = 'local';
    decoderMetaEl.dataset.state = 'local';
    decoderMetaEl.textContent = 'Modo local · Conecta Gemini arriba';
  } else {
    decoderMetaEl.dataset.engine = 'gemini';
    decoderMetaEl.dataset.state = 'ok';
    decoderMetaEl.textContent = `${settings.model} listo`;
  }
});

btnToggleKey.addEventListener('click', () => {
  const hidden = inputApiKey.type === 'password';
  inputApiKey.type = hidden ? 'text' : 'password';
  btnToggleKey.textContent = hidden ? 'Ocultar' : 'Ver';
});

btnClearKey.addEventListener('click', () => {
  inputApiKey.value = '';
  settings.apiKey = '';
  saveSettings(settings);
  connectionStatus.textContent = 'Clave eliminada.';
  connectionStatus.dataset.ok = '';
  updateStatusStrip();
});

btnTestGemini.addEventListener('click', async () => {
  btnTestGemini.disabled = true;
  connectionStatus.dataset.ok = '';
  connectionStatus.textContent = 'Probando conexión…';
  try {
    const res = await testGeminiConnection(inputApiKey.value, settings.model);
    recordUsage(settings.model, res.usage);
    connectionStatus.dataset.ok = String(res.ok);
    connectionStatus.textContent = res.message;
  } finally {
    btnTestGemini.disabled = false;
  }
});

selectModel.addEventListener('change', () => {
  settings.model = selectModel.value as GeminiModelId;
  saveSettings(settings);
  updateStatusStrip();
});

selectThinking.addEventListener('change', () => {
  settings.thinkingLevel = selectThinking.value as GeminiThinkingLevel;
  saveSettings(settings);
});

selectLayout.addEventListener('change', () => {
  settings.layoutId = selectLayout.value as LayoutId;
  tapDetector.updateConfig({ layoutId: settings.layoutId });
  layoutBadge.textContent = LAYOUT_LABELS[settings.layoutId];
  saveSettings(settings);
});

function handleCameraSwitch(deviceId: string): void {
  settings.selectedDeviceId = deviceId;
  selectCamera.value = deviceId;
  if (!quickCameraSelect.hidden) {
    quickCameraSelect.value = deviceId;
  }
  saveSettings(settings);
  if (cameraActive) {
    void startCameraSession();
  }
}

selectCamera.addEventListener('change', () => handleCameraSwitch(selectCamera.value));
quickCameraSelect.addEventListener('change', () => handleCameraSwitch(quickCameraSelect.value));

rangeAudio.addEventListener('input', () => {
  settings.audioThreshold = Number(rangeAudio.value);
  audioSensor.setThreshold(settings.audioThreshold);
  updateThresholdMarkerUI();
  saveSettings(settings);
});

rangeVisual.addEventListener('input', () => {
  settings.visualThreshold = Number(rangeVisual.value);
  valVisual.textContent = settings.visualThreshold.toFixed(2);
  tapDetector.updateConfig({ visualThreshold: settings.visualThreshold });
  saveSettings(settings);
});

rangeCooldown.addEventListener('input', () => {
  settings.cooldownMs = Number(rangeCooldown.value);
  valCooldown.textContent = `${settings.cooldownMs} ms`;
  tapDetector.updateConfig({ cooldownMs: settings.cooldownMs });
  saveSettings(settings);
});

chkAutoDecode.addEventListener('change', () => {
  settings.autoDecodeEnabled = chkAutoDecode.checked;
  saveSettings(settings);
});

rangeAutoDelay.addEventListener('input', () => {
  settings.autoDecodeDelayMs = Number(rangeAutoDelay.value);
  valAutoDelay.textContent = `${settings.autoDecodeDelayMs} ms`;
  saveSettings(settings);
});

window.addEventListener('beforeunload', () => {
  clearAutoDecodeTimer();
  if (rafId !== null) window.cancelAnimationFrame(rafId);
  clipRecorder.dispose();
  audioSensor.stop();
  handTracker.dispose();
  if (tickAudioCtx) {
    void tickAudioCtx.close().catch(() => {});
  }
});

// Initialize UI & start animation loop
updateThresholdMarkerUI();
syncMountPresetButtons();
updateStatusStrip();
renderBufferAndTelemetry();
rafId = window.requestAnimationFrame(renderLoop);
