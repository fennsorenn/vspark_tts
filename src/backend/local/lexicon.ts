/**
 * The pronunciation lexicon (built by src/lexicon, downloaded by install.ts):
 * `word<TAB>phonemes` lines sorted by the words' UTF-8 bytes (phonemes empty:
 * leave the word to espeak), kept as one
 * buffer and searched by binary search — about 17 MB in memory instead of a
 * map of half a million strings.
 */

const TAB = 0x09;
const NL = 0x0a;

export class Lexicon {
  private constructor(
    private readonly buf: Buffer,
    /** Offset of each line. */
    private readonly starts: Uint32Array
  ) {}

  /** `tsv`: the unzipped file. */
  static parse(tsv: Buffer): Lexicon {
    let n = 0;
    for (let i = 0; i < tsv.length; i++) if (tsv[i] === NL) n++;
    if (tsv.length && tsv[tsv.length - 1] !== NL) n++;
    const starts = new Uint32Array(n);
    let line = 0;
    let start = 0;
    for (let i = 0; i < tsv.length; i++) {
      if (tsv[i] !== NL) continue;
      if (i > start) starts[line++] = start;
      start = i + 1;
    }
    if (start < tsv.length) starts[line++] = start;
    return new Lexicon(tsv, starts.subarray(0, line));
  }

  get size(): number {
    return this.starts.length;
  }

  /** The phonemes of exactly `word`, if listed. */
  get(word: string): string | undefined {
    const key = Buffer.from(word, 'utf8');
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const s = this.starts[mid]!;
      const tab = this.buf.indexOf(TAB, s);
      if (tab < 0) return undefined;
      const c = Buffer.compare(this.buf.subarray(s, tab), key);
      if (c === 0) {
        const nl = this.buf.indexOf(NL, tab);
        return this.buf.toString('utf8', tab + 1, nl < 0 ? this.buf.length : nl);
      }
      if (c < 0) lo = mid + 1;
      else hi = mid - 1;
    }
    return undefined;
  }
}

/** One word of letters (with inner `-` / `'`). */
const WORD = /^\p{L}+(?:['’-]\p{L}+)*$/u;

/**
 * A word as written in text → its entry: as written, then lowercase, then
 * capitalized (sentence starts; nouns typed in lowercase in chat). An empty
 * entry ends the search: that spelling is left to espeak. Surrounding
 * punctuation is ignored. Words in capitals and single letters are left to
 * espeak (it spells them).
 */
export function lookupWord(token: string, get: (word: string) => string | undefined): string | undefined {
  const w = token.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
  if (!w || !WORD.test(w) || Array.from(w).length < 2) return undefined;
  if (w.length > 1 && w === w.toUpperCase()) return undefined;
  const lower = w.toLowerCase();
  const cap = lower.charAt(0).toUpperCase() + lower.slice(1);
  for (const v of new Set([w, lower, cap])) {
    const p = get(v);
    if (p !== undefined) return p || undefined;
  }
  return undefined;
}
