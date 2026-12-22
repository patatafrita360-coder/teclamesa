export interface UsageStats {
  promptTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface SessionUsage {
  calls: number;
  promptTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedUsd: number;
}

export const EMPTY_SESSION_USAGE: SessionUsage = {
  calls: 0,
  promptTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  estimatedUsd: 0,
};

/**
 * Returns true if the next word should begin with an uppercase letter based on
 * the text immediately preceding it (start of document, newline, or sentence end).
 */
export function shouldCapitalizeNext(precedingText: string): boolean {
  if (precedingText.trim().length === 0) {
    return true;
  }
  return /([.!?]\s*|\n\s*)$/.test(precedingText);
}

/**
 * Formats a decoded word or punctuation mark in Spanish context:
 * - capitalizes first alphabetic character at sentence start (supports ñ, á, é, í, ó, ú)
 * - keeps standalone punctuation clean
 */
export function formatWordForContext(rawWord: string, precedingText: string): string {
  const word = rawWord.trim();
  if (!word) return '';

  if (/^[.,;:!?]+$/.test(word)) {
    return word;
  }

  if (!shouldCapitalizeNext(precedingText)) {
    return word;
  }

  // Capitalize first letter while preserving leading Spanish punctuation (¿, ¡).
  const chars = [...word];
  for (let i = 0; i < chars.length; i++) {
    if (/[a-záéíóúüñ]/i.test(chars[i])) {
      chars[i] = chars[i].toLocaleUpperCase('es-ES');
      break;
    }
  }
  return chars.join('');
}

/**
 * Joins a word onto existing text without stray spaces before punctuation.
 */
export function computeInsertPrefix(existingText: string, word: string): string {
  if (existingText.length === 0) return '';
  if (/^[.,;:!?]+$/.test(word)) return '';
  if (/[\s\n]$/.test(existingText)) return '';
  return ' ';
}

/**
 * Prevents accidental double spaces when the user taps Space immediately after
 * an automatic pause-decode already inserted a trailing space.
 */
export function shouldSuppressDuplicateSpace(
  currentText: string,
  lastAutoCommitAt: number,
  now: number,
  windowMs = 1800,
): boolean {
  return currentText.endsWith(' ') && lastAutoCommitAt > 0 && now - lastAutoCommitAt < windowMs;
}

/**
 * Estimates approximate USD cost using conservative Dec 2026 Paid Tier rates
 * so users can track usage against their Google AI Pro $10/month credit.
 */
export function estimateRequestCostUsd(
  model: string,
  promptTokens: number,
  outputTokens: number,
): number {
  const isHelium = model.includes('helium');
  const inputRatePer1M = isHelium ? 0.75 : 0.25;
  const outputRatePer1M = isHelium ? 3.75 : 1.5;
  const cost =
    (Math.max(0, promptTokens) / 1_000_000) * inputRatePer1M +
    (Math.max(0, outputTokens) / 1_000_000) * outputRatePer1M;
  return Number.isFinite(cost) ? cost : 0;
}

export function formatTokenCount(tokens: number): string {
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(1)}k`;
  }
  return `${tokens}`;
}

export function formatEstimatedUsd(usd: number): string {
  if (usd <= 0) return '$0.000';
  if (usd < 0.001) return '<$0.001';
  if (usd < 0.1) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}
