export interface WordSpan {
  id: string;
  start: number;
  end: number;
  word: string;
  suffix: string;
}

export interface PatchOutcome {
  text: string;
  updatedSpan: WordSpan;
  shiftedSpans: WordSpan[];
  replaced: boolean;
}

/**
 * Replaces a previously committed tentative word inside `currentText` without
 * disturbing words appended after it, updating downstream span offsets.
 * Falls back gracefully without modifying text if the user manually edited that slice.
 */
export function replaceWordSpan(
  currentText: string,
  spans: WordSpan[],
  targetId: string,
  newWord: string,
): PatchOutcome {
  const idx = spans.findIndex((s) => s.id === targetId);
  if (idx === -1) {
    return {
      text: currentText,
      updatedSpan: { id: targetId, start: 0, end: 0, word: newWord, suffix: '' },
      shiftedSpans: spans,
      replaced: false,
    };
  }

  const target = spans[idx];
  const currentSlice = currentText.slice(target.start, target.end);
  if (currentSlice !== target.word) {
    return {
      text: currentText,
      updatedSpan: target,
      shiftedSpans: spans,
      replaced: false,
    };
  }

  const nextText = currentText.slice(0, target.start) + newWord + currentText.slice(target.end);
  const delta = newWord.length - target.word.length;

  const updatedSpan: WordSpan = {
    ...target,
    end: target.start + newWord.length,
    word: newWord,
  };

  const shiftedSpans = spans.map((span, i) => {
    if (i === idx) return updatedSpan;
    if (span.start >= target.end) {
      return {
        ...span,
        start: span.start + delta,
        end: span.end + delta,
      };
    }
    return span;
  });

  return {
    text: nextText,
    updatedSpan,
    shiftedSpans,
    replaced: true,
  };
}

/**
 * Computes word-by-word match count against a Spanish practice phrase (case and
 * accent tolerant for encouraging feedback, exact length prefix comparison).
 */
export function countPracticeMatches(
  targetPhrase: string,
  writtenText: string,
): { matched: number; total: number; complete: boolean } {
  const normalize = (s: string) =>
    s
      .toLowerCase()
      .replace(/[.,;:!?¿¡]/g, '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);

  const stripAccents = (w: string) =>
    [...w]
      .map((ch) => (ch === 'ñ' ? 'ñ' : ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '')))
      .join('');

  const targetWords = normalize(targetPhrase);
  const typedWords = normalize(writtenText);

  let matched = 0;
  for (let i = 0; i < targetWords.length && i < typedWords.length; i++) {
    if (stripAccents(targetWords[i]) === stripAccents(typedWords[i])) {
      matched++;
    }
  }

  return {
    matched,
    total: targetWords.length,
    complete: targetWords.length > 0 && matched === targetWords.length,
  };
}
