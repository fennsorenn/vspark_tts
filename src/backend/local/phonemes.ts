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

/** Phonemes espeak-ng knows but has no IPA for print as `??`. German has
 *  one: `UR`, "ur" before a consonant (Turm, durch, kurz), written like its
 *  siblings `Or` → `ɔɾ`, `Ir` → `ɪɾ`. `lang`: the espeak voice. */
export function fixEspeakIpa(ipa: string, lang: string): string {
  return /^de\b/.test(lang) ? ipa.replace(/\?\?/g, 'ʊɾ') : ipa;
}

/** espeak's tied pairs (`--tie=^`) → the one symbol Kokoro's own G2P
 *  (misaki's espeak fallback) uses for them. */
const MISAKI_TIES: [string, string][] = [
  ['a^ɪ', 'I'], ['a^ʊ', 'W'], ['d^z', 'ʣ'], ['d^ʒ', 'ʤ'], ['e^ɪ', 'A'], ['o^ʊ', 'O'],
  ['ə^ʊ', 'Q'], ['s^s', 'S'], ['t^s', 'ʦ'], ['t^ʃ', 'ʧ'], ['ɔ^ɪ', 'Y'],
];

/** IPA from espeak run with `--tie=^` → Kokoro's notation, as models
 *  trained with misaki expect (the German fine-tune): tied pairs as one
 *  symbol, other ties dropped, `ʏ` → `y`. */
export function misakiIpa(ipa: string): string {
  let p = ipa;
  for (const [a, b] of MISAKI_TIES) p = p.split(a).join(b);
  return p.replace(/\^/g, '').replace(/ʏ/g, 'y');
}

/** Phonemes as Piper models were trained on them: Piper's phonemizer
 *  decomposes (NFD) espeak's output, so `ç` reached training as `c` plus a
 *  combining cedilla, and the voices never learned the single `ç` symbol
 *  their tokens.txt also lists. `ç` is the only symbol in the tables that
 *  NFD changes. Kokoro was trained on the composed forms: not for it. */
export function piperPhonemes(phonemes: string): string {
  return phonemes.normalize('NFD');
}

/** A word's lexicon entry in the voice's notation, if it has one. */
export type Lookup = (token: string) => string | undefined;

/** A lexicon entry at the stress espeak gives the word in its clause:
 *  stressed as is, secondary stress demoted; unstressed (a weak form, as in
 *  a function word) → none, espeak's own form stays. */
export function atStress(entry: string, espeakWord: string): string | undefined {
  if (espeakWord.includes('ˈ')) return entry;
  if (espeakWord.includes('ˌ')) return entry.replace(/ˌ/g, '').replace('ˈ', 'ˌ');
  return undefined;
}

/** A token espeak reads as exactly one word: letters (inner `-` / `'`),
 *  maybe in quotes or brackets; not in capitals (spelled), no digits. */
const PLAIN = /^[^\p{L}\p{N}]*(\p{L}+(?:['’-]\p{L}+)*)[^\p{L}\p{N}]*$/u;
const plainWord = (t: string) => {
  const w = PLAIN.exec(t)?.[1];
  return !!w && (w.length < 2 || w !== w.toUpperCase());
};

/**
 * One clause's phonemes, words in the lexicon taken from it. espeak still
 * reads the whole clause: when every token is a plain word and espeak's
 * words line up with them, each listed word is swapped in at the stress
 * espeak gave it. Otherwise (numbers, abbreviations, a lone dash: a token
 * espeak reads as several words or none) the clause is read in pieces
 * between the listed words instead.
 */
export async function clausePhonemes(
  clause: string,
  espeak: (text: string) => Promise<string>,
  lookup?: Lookup
): Promise<string> {
  const tokens = clause.split(/\s+/).filter(Boolean);
  const hits = lookup ? tokens.map((t) => lookup(t)) : [];
  if (!hits.some(Boolean)) return cleanIpa(await espeak(clause));
  const words = cleanIpa(await espeak(clause)).split(' ');
  if (words.length === tokens.length && tokens.every(plainWord)) return words.map((w, i) => (hits[i] ? atStress(hits[i]!, w) ?? w : w)).join(' ');
  const out: string[] = [];
  let run: string[] = [];
  const flush = async () => {
    if (!run.length) return;
    const ipa = cleanIpa(await espeak(run.join(' ')));
    if (ipa) out.push(ipa);
    run = [];
  };
  for (const [i, t] of tokens.entries()) {
    if (!hits[i]) {
      run.push(t);
      continue;
    }
    await flush();
    out.push(hits[i]!);
  }
  await flush();
  return out.join(' ');
}

export async function phonemeSentences(
  text: string,
  espeak: (sentence: string) => Promise<string>,
  lookup?: Lookup
): Promise<string[]> {
  const out: string[] = [];
  for (const s of sentences(text)) {
    // Clauses too: espeak drops commas, the models pause on them.
    const parts: string[] = [];
    for (const m of s.matchAll(/([^,;:]+)([,;:]?)/g)) {
      const clause = m[1]!.replace(/[.!?…]+$/, '').trim();
      if (!/[\p{L}\p{N}]/u.test(clause)) continue;
      const ipa = await clausePhonemes(clause, espeak, lookup);
      if (ipa) parts.push(`${ipa}${m[2] ?? ''}`);
    }
    const ipa = parts.join(' ').replace(/[,;:]$/, '');
    if (!ipa) continue;
    const end = /[.!?…]+$/.exec(s)?.[0];
    out.push(end ? `${ipa}${end.charAt(0) === '…' ? '.' : end.charAt(0)}` : ipa);
  }
  return out;
}
