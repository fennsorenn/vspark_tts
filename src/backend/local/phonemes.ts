/**
 * Text → phonemes for the local engine, one espeak-ng call per sentence (as
 * Piper's own phonemizer does), keeping each sentence's end punctuation —
 * espeak drops it, and the models use it for intonation.
 */

/** Split text into sentences, each with its end mark (`.`, `!`, `?`, …). */
export function sentences(text: string): string[] {
  const clean = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  return (clean.match(/[^.!?…]+[.!?…]*/g) ?? []).map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s));
}

/** espeak's IPA output → one line of phonemes: language-switch markers like
 *  `(en)` / `(de)` and the hyphens it puts between words removed. */
export function cleanIpa(ipa: string): string {
  return ipa
    .replace(/\([a-z]{2,3}(-[a-z0-9-]+)?\)/gi, '')
    .replace(/-(?=\s|$)/g, '')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function phonemeSentences(text: string, espeak: (sentence: string) => Promise<string>): Promise<string[]> {
  const out: string[] = [];
  for (const s of sentences(text)) {
    // Clauses too: espeak drops commas, the models pause on them.
    const parts: string[] = [];
    for (const m of s.matchAll(/([^,;:]+)([,;:]?)/g)) {
      const clause = m[1]!.replace(/[.!?…]+$/, '').trim();
      if (!/[\p{L}\p{N}]/u.test(clause)) continue;
      const ipa = cleanIpa(await espeak(clause));
      if (ipa) parts.push(`${ipa}${m[2] ?? ''}`);
    }
    const ipa = parts.join(' ').replace(/[,;:]$/, '');
    if (!ipa) continue;
    const end = /[.!?…]+$/.exec(s)?.[0];
    out.push(end ? `${ipa}${end.charAt(0) === '…' ? '.' : end.charAt(0)}` : ipa);
  }
  return out;
}
