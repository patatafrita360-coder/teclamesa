import { describe, expect, it } from 'vitest';
import {
  computeInsertPrefix,
  estimateRequestCostUsd,
  formatWordForContext,
  shouldCapitalizeNext,
  shouldSuppressDuplicateSpace,
} from '../textFormatting';
import { countPracticeMatches, replaceWordSpan } from '../textPatch';
import type { WordSpan } from '../textPatch';

describe('textFormatting', () => {
  it('capitalizes first word and words after sentence punctuation or newline', () => {
    expect(shouldCapitalizeNext('')).toBe(true);
    expect(shouldCapitalizeNext('hola. ')).toBe(true);
    expect(shouldCapitalizeNext('¿qué tal? ')).toBe(true);
    expect(shouldCapitalizeNext('línea uno\n')).toBe(true);
    expect(shouldCapitalizeNext('hola ')).toBe(false);

    expect(formatWordForContext('hola', '')).toBe('Hola');
    expect(formatWordForContext('ñoño', '')).toBe('Ñoño');
    expect(formatWordForContext('árbol', 'bien. ')).toBe('Árbol');
    expect(formatWordForContext('¿cómo', '')).toBe('¿Cómo');
    expect(formatWordForContext('mesa', 'en la ')).toBe('mesa');
  });

  it('attaches punctuation without leading space', () => {
    expect(computeInsertPrefix('Hola', ',')).toBe('');
    expect(computeInsertPrefix('Hola', '.')).toBe('');
    expect(computeInsertPrefix('Hola', 'mundo')).toBe(' ');
    expect(computeInsertPrefix('Hola ', 'mundo')).toBe('');
    expect(computeInsertPrefix('', 'Hola')).toBe('');
  });

  it('suppresses duplicate space right after auto-decode', () => {
    expect(shouldSuppressDuplicateSpace('Hola ', 1000, 1400)).toBe(true);
    expect(shouldSuppressDuplicateSpace('Hola ', 1000, 3500)).toBe(false);
    expect(shouldSuppressDuplicateSpace('Hola', 1000, 1400)).toBe(false);
  });

  it('estimates API cost conservatively for Flash-Lite and Helium', () => {
    const lite = estimateRequestCostUsd('gemini-3.5-flash-lite', 1_000_000, 1_000_000);
    const helium = estimateRequestCostUsd('gemini-helium', 1_000_000, 1_000_000);
    expect(lite).toBeCloseTo(1.75, 4);
    expect(helium).toBeCloseTo(4.5, 4);
    expect(helium).toBeGreaterThan(lite);
  });
});

describe('textPatch', () => {
  it('replaces an earlier tentative span and shifts downstream word offsets cleanly', () => {
    const text = 'Hla munfo ';
    const spans: WordSpan[] = [
      { id: 'w-1', start: 0, end: 3, word: 'Hla', suffix: ' ' },
      { id: 'w-2', start: 4, end: 9, word: 'munfo', suffix: ' ' },
    ];

    const first = replaceWordSpan(text, spans, 'w-1', 'Hola');
    expect(first.replaced).toBe(true);
    expect(first.text).toBe('Hola munfo ');
    expect(first.shiftedSpans[1]).toEqual({
      id: 'w-2',
      start: 5,
      end: 10,
      word: 'munfo',
      suffix: ' ',
    });

    const second = replaceWordSpan(first.text, first.shiftedSpans, 'w-2', 'mundo');
    expect(second.replaced).toBe(true);
    expect(second.text).toBe('Hola mundo ');
  });

  it('skips replacement gracefully if user manually modified that word slice', () => {
    const spans: WordSpan[] = [{ id: 'w-1', start: 0, end: 4, word: 'Hola', suffix: ' ' }];
    const out = replaceWordSpan('Adiós ', spans, 'w-1', 'Buenas');
    expect(out.replaced).toBe(false);
    expect(out.text).toBe('Adiós ');
  });

  it('counts Spanish practice phrase matches ignoring case and accents', () => {
    const res = countPracticeMatches(
      'mañana quiero probar la cámara',
      'Mañana quiero probar la camara',
    );
    expect(res).toEqual({ matched: 5, total: 5, complete: true });

    const partial = countPracticeMatches('hola estoy probando esto', 'Hola estoy');
    expect(partial).toEqual({ matched: 2, total: 4, complete: false });
  });
});
