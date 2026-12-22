import {
  GoogleGenAI,
  MediaProcessing,
  PartMediaResolutionLevel,
  ThinkingLevel,
  Type,
} from '@google/genai';
import type { LayoutId } from '../core/keyboardLayout';
import type { TapEvent } from '../core/tapDetector';
import type { UsageStats } from '../core/textFormatting';
import { decodeWordLocally } from './localDecoder';
import type { DecodeResult } from './localDecoder';

export type GeminiModelId = 'gemini-3.5-flash-lite' | 'gemini-helium';
export type GeminiThinkingLevel = 'minimal' | 'low';

export const GEMINI_MODELS: Array<{ id: GeminiModelId; label: string; hint: string }> = [
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite',
    hint: 'Más rápido',
  },
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    hint: 'Más preciso',
  },
];

const DECODE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    word: {
      type: Type.STRING,
      description: 'La palabra más probable en español (con tildes y ñ si corresponde).',
    },
    alternatives: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Hasta 3 palabras alternativas plausibles ordenadas por probabilidad.',
    },
    confidence: {
      type: Type.NUMBER,
      description: 'Confianza estimada entre 0 y 1.',
    },
  },
  required: ['word', 'alternatives', 'confidence'],
};

const VIDEO_DECODE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    text: {
      type: Type.STRING,
      description: 'La palabra o frase española más probable tecleada en el vídeo.',
    },
    alternatives: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Hasta 3 interpretaciones alternativas plausibles.',
    },
    confidence: {
      type: Type.NUMBER,
      description: 'Confianza estimada entre 0 y 1.',
    },
    notes: {
      type: Type.STRING,
      description: 'Breve nota técnica (1 frase) de las pistas usadas (teclas vistas / sonido).',
    },
  },
  required: ['text', 'alternatives', 'confidence', 'notes'],
};

function toThinkingLevel(level: GeminiThinkingLevel): ThinkingLevel {
  return level === 'low' ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL;
}

function extractUsage(meta: unknown): UsageStats | undefined {
  if (!meta || typeof meta !== 'object') return undefined;
  const m = meta as {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    totalTokenCount?: number;
  };
  const promptTokens = Number(m.promptTokenCount ?? 0);
  const outputTokens = Number(m.candidatesTokenCount ?? 0) + Number(m.thoughtsTokenCount ?? 0);
  const totalTokens = Number(m.totalTokenCount ?? promptTokens + outputTokens);
  if (totalTokens <= 0) return undefined;
  return { promptTokens, outputTokens, totalTokens };
}

function formatTapsPrompt(taps: TapEvent[]): string {
  return taps
    .map((tap, idx) => {
      const cands = tap.candidates
        .filter((c) => c.type === 'char')
        .slice(0, 4)
        .map((c) => `${c.key}(${c.prob.toFixed(2)})`)
        .join(', ');
      return `${idx + 1}: ${cands || tap.topKey.key} [${tap.hand}:${tap.finger}]`;
    })
    .join('\n');
}

function withTimeoutSignal(timeoutMs: number): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => globalThis.clearTimeout(timer),
  };
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'AbortError') {
      return 'Tiempo de espera agotado';
    }
    const msg = err.message || 'Error desconocido';
    return msg.length > 90 ? `${msg.slice(0, 90)}…` : msg;
  }
  return 'Error al consultar Gemini';
}

export interface DecodeWordParams {
  apiKey: string;
  model: GeminiModelId;
  thinkingLevel: GeminiThinkingLevel;
  taps: TapEvent[];
  previousText: string;
  layoutId: LayoutId;
}

/**
 * Uses Gemini to decode probabilistic finger-tap sequences in Spanish context.
 * Falls back transparently to the offline local decoder on any API error.
 */
export async function decodeWordWithGemini(params: DecodeWordParams): Promise<DecodeResult> {
  const { apiKey, model, thinkingLevel, taps, previousText, layoutId } = params;
  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    return decodeWordLocally(taps, layoutId);
  }

  const start = performance.now();
  const contextTail = previousText.trim().slice(-140);
  const prompt = [
    'Eres el decodificador lingüístico de un teclado invisible sobre una mesa (TeclaMesa).',
    `Distribución física: QWERTY ${layoutId === 'es' ? 'Español (con Ñ)' : 'US'}.`,
    contextTail
      ? `Contexto previo escrito: "${contextTail}"`
      : 'Contexto previo escrito: (inicio de frase)',
    `Pulsaciones registradas (${taps.length} toques, con probabilidad por proximidad geométrica y mano):`,
    formatTapsPrompt(taps),
    '',
    'Deduce la palabra española más probable que quiso escribir el usuario.',
    '- Aplica tildes y ñ naturales del español cuando corresponda.',
    '- Respeta normalmente el número de toques, salvo un doble toque o toque omitido evidente.',
    '- Devuelve solo el JSON con word, alternatives (máx 3) y confidence (0 a 1).',
  ].join('\n');

  const { signal, cleanup } = withTimeoutSignal(8000);
  try {
    const ai = new GoogleGenAI({ apiKey: trimmedKey });
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        abortSignal: signal,
        responseMimeType: 'application/json',
        responseSchema: DECODE_RESPONSE_SCHEMA,
        thinkingConfig: { thinkingLevel: toThinkingLevel(thinkingLevel) },
        maxOutputTokens: 256,
      },
    });

    const rawText = (response.text ?? '').trim();
    if (!rawText) {
      throw new Error('Respuesta vacía de Gemini');
    }

    const parsed = JSON.parse(rawText) as {
      word?: unknown;
      alternatives?: unknown;
      confidence?: unknown;
    };

    const word = typeof parsed.word === 'string' ? parsed.word.trim() : '';
    if (!word) {
      throw new Error('JSON sin palabra válida');
    }

    const alternatives = Array.isArray(parsed.alternatives)
      ? parsed.alternatives
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim())
          .filter((item) => item !== word)
          .slice(0, 3)
      : [];

    const confidence =
      typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence)
        ? Math.max(0, Math.min(1, parsed.confidence))
        : 0.78;

    return {
      word,
      alternatives,
      confidence,
      engine: 'gemini',
      latencyMs: Math.round(performance.now() - start),
      usage: extractUsage(response.usageMetadata),
    };
  } catch (err) {
    const fallback = decodeWordLocally(taps, layoutId);
    return {
      ...fallback,
      warning: `Fallback local (${formatErrorMessage(err)})`,
    };
  } finally {
    cleanup();
  }
}

export interface DecodeVideoClipParams {
  apiKey: string;
  model: GeminiModelId;
  base64Video: string;
  mimeType: 'video/webm' | 'video/mp4';
  fps?: number;
  layoutId: LayoutId;
  previousText: string;
}

export interface VideoDecodeResult {
  text: string;
  alternatives: string[];
  confidence: number;
  notes: string;
  latencyMs: number;
  usage?: UsageStats;
}

/**
 * Experimental native video+audio analysis: sends a short clip to Gemini in
 * explicit STATIC mode (required when setting custom videoMetadata.fps) with
 * high media resolution so rapid finger taps remain crisp.
 */
export async function decodeVideoClipWithGemini(
  params: DecodeVideoClipParams,
): Promise<VideoDecodeResult> {
  const start = performance.now();
  const fps = Math.max(4, Math.min(24, Math.round(params.fps ?? 16)));
  const contextTail = params.previousText.trim().slice(-140);

  const instruction = [
    'Analiza este vídeo corto (y su pista de audio si existe) de unas manos escribiendo sobre una mesa.',
    `El teclado imaginario o proyectado sigue la distribución QWERTY ${params.layoutId === 'es' ? 'Español (con Ñ)' : 'US'}.`,
    contextTail ? `Texto previo en pantalla: "${contextTail}"` : 'Texto previo: (inicio de frase)',
    'Observa qué dedo baja en cada momento y escúchalo contra la mesa para deducir la palabra o frase española escrita.',
    'Devuelve únicamente el JSON solicitado con text, alternatives (máx 3), confidence (0 a 1) y notes (breve).',
  ].join('\n');

  const { signal, cleanup } = withTimeoutSignal(30000);
  try {
    const ai = new GoogleGenAI({ apiKey: params.apiKey.trim() });
    const response = await ai.models.generateContent({
      model: params.model,
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                data: params.base64Video,
                mimeType: params.mimeType,
              },
              mediaProcessing: MediaProcessing.STATIC,
              videoMetadata: { fps },
              mediaResolution: { level: PartMediaResolutionLevel.MEDIA_RESOLUTION_HIGH },
            },
            { text: instruction },
          ],
        },
      ],
      config: {
        abortSignal: signal,
        responseMimeType: 'application/json',
        responseSchema: VIDEO_DECODE_RESPONSE_SCHEMA,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        maxOutputTokens: 512,
      },
    });

    const rawText = (response.text ?? '').trim();
    if (!rawText) {
      throw new Error('Gemini no devolvió contenido para el vídeo.');
    }

    const parsed = JSON.parse(rawText) as {
      text?: unknown;
      alternatives?: unknown;
      confidence?: unknown;
      notes?: unknown;
    };

    const text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
    const alternatives = Array.isArray(parsed.alternatives)
      ? parsed.alternatives
          .filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
          .map((a) => a.trim())
          .filter((a) => a !== text)
          .slice(0, 3)
      : [];

    const confidence =
      typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence)
        ? Math.max(0, Math.min(1, parsed.confidence))
        : 0.5;

    return {
      text,
      alternatives,
      confidence,
      notes: typeof parsed.notes === 'string' ? parsed.notes.trim() : '',
      latencyMs: Math.round(performance.now() - start),
      usage: extractUsage(response.usageMetadata),
    };
  } finally {
    cleanup();
  }
}

export interface RefineTextParams {
  apiKey: string;
  model: GeminiModelId;
  thinkingLevel: GeminiThinkingLevel;
  text: string;
}

export async function refineTextWithGemini(
  params: RefineTextParams,
): Promise<{ refinedText: string; latencyMs: number; usage?: UsageStats }> {
  const start = performance.now();
  const { signal, cleanup } = withTimeoutSignal(12000);
  try {
    const ai = new GoogleGenAI({ apiKey: params.apiKey.trim() });
    const response = await ai.models.generateContent({
      model: params.model,
      contents: [
        'Revisa y pule el siguiente texto escrito mediante un teclado invisible en mesa.',
        'Corrige únicamente tildes, mayúsculas, erratas claras de teclas vecinas y puntuación ligera.',
        'No cambies el significado ni añadas explicaciones; devuelve únicamente el texto final.',
        '',
        params.text,
      ].join('\n'),
      config: {
        abortSignal: signal,
        thinkingConfig: { thinkingLevel: toThinkingLevel(params.thinkingLevel) },
        maxOutputTokens: 1024,
      },
    });
    const refined = (response.text ?? '').trim();
    if (!refined) {
      throw new Error('Gemini devolvió un texto vacío.');
    }
    return {
      refinedText: refined,
      latencyMs: Math.round(performance.now() - start),
      usage: extractUsage(response.usageMetadata),
    };
  } finally {
    cleanup();
  }
}

export async function testGeminiConnection(
  apiKey: string,
  model: GeminiModelId,
): Promise<{ ok: boolean; latencyMs: number; message: string; usage?: UsageStats }> {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    return { ok: false, latencyMs: 0, message: 'Introduce una API key primero.' };
  }

  const start = performance.now();
  const { signal, cleanup } = withTimeoutSignal(8000);
  try {
    const ai = new GoogleGenAI({ apiKey: trimmed });
    const response = await ai.models.generateContent({
      model,
      contents: 'Responde solo "ok"',
      config: {
        abortSignal: signal,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        maxOutputTokens: 16,
      },
    });
    const latencyMs = Math.round(performance.now() - start);
    const reply = (response.text ?? '').trim();
    return {
      ok: true,
      latencyMs,
      message: `Conectado (${model} · ${latencyMs} ms${reply ? ` · "${reply.slice(0, 12)}"` : ''})`,
      usage: extractUsage(response.usageMetadata),
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - start),
      message: formatErrorMessage(err),
    };
  } finally {
    cleanup();
  }
}
