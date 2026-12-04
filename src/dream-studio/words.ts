// The dream words: per widget, a short prompt for the dream model (lab/dream-words.json). Pure.

export type DreamWordsBy = 'owner' | 'claude';
export type DreamWords = Map<string, { words: string; by: DreamWordsBy }>;

/** Parse the words file text; entries that are not objects are skipped, a bad `by` is kept for validateWords. */
export function parseWords(text: string): DreamWords {
  const out: DreamWords = new Map();
  const raw = JSON.parse(text) as Record<string, { words?: unknown; by?: unknown } | null>;
  for (const [id, e] of Object.entries(raw)) {
    if (!e || typeof e !== 'object') continue;
    out.set(id, { words: typeof e.words === 'string' ? e.words : '', by: e.by as DreamWordsBy });
  }
  return out;
}

/** Problems found (empty = fine): a widget without words, an unknown id, dream itself, empty words, a bad `by`. */
export function validateWords(words: DreamWords, widgetIds: readonly string[]): string[] {
  const errs: string[] = [];
  const known = new Set(widgetIds);
  for (const id of widgetIds) if (id !== 'dream' && !words.has(id)) errs.push(`${id}: no words`);
  for (const [id, e] of words) {
    if (id === 'dream') errs.push('dream: must not have words');
    else if (!known.has(id)) errs.push(`${id}: unknown widget`);
    if (!e.words.trim()) errs.push(`${id}: empty words`);
    if (e.by !== 'owner' && e.by !== 'claude') errs.push(`${id}: by must be owner or claude`);
  }
  return errs;
}
