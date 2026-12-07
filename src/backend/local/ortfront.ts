/**
 * Model input for the native (onnxruntime) engine: text / phonemes → token
 * ids, Kokoro style vectors, pause shortening, ONNX metadata. A port of what
 * sherpa-onnx 2.0.3 does for the same models (csrc/offline-tts-kokoro-impl.h,
 * offline-tts-vits-impl.h, offline-tts-vits-model.cc, offline-tts-frontend.cc,
 * text-utils.cc, offline-tts.cc), so both engines say the same thing the same
 * way. Pure functions; no I/O.
 */

/** tokens.txt: `<symbol> <id>` per line; a line with only an id is the space. */
export interface Tokens {
  /** Whole symbols (Kokoro lexicon phonemes). */
  bySymbol: Map<string, number>;
  /** Single-code-point symbols (IPA phonemes). */
  byChar: Map<number, number>;
}

export function parseTokens(text: string): Tokens {
  const bySymbol = new Map<string, number>();
  const byChar = new Map<number, number>();
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const parts = line.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) continue;
    let sym: string;
    let id: number;
    if (parts.length === 1) {
      id = Number(parts[0]);
      if (!Number.isInteger(id)) continue;
      sym = ' ';
    } else {
      sym = parts[0]!;
      id = Number(parts[1]);
      if (!Number.isInteger(id)) continue;
    }
    bySymbol.set(sym, id);
    const cps = Array.from(sym);
    if (cps.length === 1 && !byChar.has(cps[0]!.codePointAt(0)!)) byChar.set(cps[0]!.codePointAt(0)!, id);
  }
  return { bySymbol, byChar };
}

/** Piper (VITS) ids for one sentence of IPA: `^ _ (p _)* $` — sherpa's
 *  PiperPhonemesToIdsVits. Unknown phonemes are skipped. */
export function piperIds(phonemes: string, tokens: Tokens): number[] {
  const pad = tokens.byChar.get(0x5f); // _
  const bos = tokens.byChar.get(0x5e); // ^
  const eos = tokens.byChar.get(0x24); // $
  if (pad === undefined || bos === undefined || eos === undefined)
    throw new Error("tokens.txt lacks Piper's '_', '^' or '$'");
  const out = [bos, pad];
  for (const ch of phonemes) {
    const id = tokens.byChar.get(ch.codePointAt(0)!);
    if (id !== undefined) out.push(id, pad);
  }
  out.push(eos);
  return out;
}

/** Most tokens one Kokoro run gets from phonemes (sherpa's max_token_len). */
const KOKORO_MAX_PHONEME_TOKENS = 400;

/** Kokoro ids for one sentence of IPA (non-English voices), each run wrapped
 *  in the pad id 0 — sherpa's PiperPhonemesToIdsMatcha + padding. Long
 *  sentences become several runs. */
export function kokoroPhonemeIds(phonemes: string, tokens: Tokens): number[][] {
  const runs: number[][] = [];
  let cur: number[] = [];
  for (const ch of phonemes) {
    const id = tokens.byChar.get(ch.codePointAt(0)!);
    if (id !== undefined) cur.push(id);
    if (cur.length > KOKORO_MAX_PHONEME_TOKENS + 1) {
      runs.push(cur);
      cur = [];
    }
  }
  if (cur.length > 0) runs.push(cur);
  return runs.map((r) => [0, ...r, 0]);
}

// ---------------------------------------------------------------------------
// Kokoro English: lexicon lookup (sherpa's TokenizeFromLexiconStr)

export interface Lexicon {
  entries: Map<string, string[]>;
  /** Longest key in lookup tokens (bounds the longest-match search). */
  maxPhrase: number;
}

const isCjk = (cp: number) =>
  (cp >= 0x1100 && cp <= 0x11ff) ||
  (cp >= 0x2e80 && cp <= 0xa4cf) ||
  (cp >= 0xa840 && cp <= 0xd7af) ||
  (cp >= 0xf900 && cp <= 0xfaff) ||
  (cp >= 0xfe30 && cp <= 0xfe4f) ||
  (cp >= 0xff65 && cp <= 0xffdc) ||
  (cp >= 0x20000 && cp <= 0x2ffff);
const containsCjk = (s: string) => Array.from(s).some((c) => isCjk(c.codePointAt(0)!));
const isWordChar = (c: string) => /[\p{L}\p{M}\p{N}]/u.test(c);
const isSentenceBoundary = (c: string) => '.!?。！？'.includes(c);
const isChunkBoundary = (c: string) => isSentenceBoundary(c) || ',;:，；：'.includes(c);
const isSpace = (c: string) => ' \t\n\r\f\v'.includes(c);
/** C `isspace` trim (ASCII whitespace only). */
const trim = (s: string) => s.replace(/^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g, '');
const nfc = (s: string) => s.normalize('NFC');
export const lexiconKey = (s: string) => nfc(nfc(s).toLowerCase());

function countPhraseWords(key: string): number {
  let count = 0;
  let inRun = false;
  for (const c of key) {
    if (isWordChar(c) && !isCjk(c.codePointAt(0)!)) {
      if (!inRun) {
        inRun = true;
        count++;
      }
    } else {
      inRun = false;
      count++;
    }
  }
  return count;
}

/** A lexicon file: `word p h o n e s` or `word || p h o n e s` per line.
 *  Multi-character phonemes not ending in [0-9A-Za-z] are split into
 *  characters (sherpa's ParseLexiconFile). */
export function parseLexicon(text: string, into?: Lexicon): Lexicon {
  const lex = into ?? { entries: new Map<string, string[]>(), maxPhrase: 0 };
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!line || line.startsWith('#')) continue;
    let key: string;
    let phones: string[];
    const sep = line.indexOf('||');
    if (sep >= 0) {
      key = lexiconKey(trim(line.slice(0, sep)));
      phones = trim(line.slice(sep + 2)).split(/\s+/).filter(Boolean);
    } else {
      const parts = line.trim().split(/\s+/).filter(Boolean);
      if (parts.length === 0) continue;
      key = lexiconKey(parts[0]!);
      phones = parts.slice(1);
    }
    if (!key || phones.length === 0) continue;
    lex.maxPhrase = Math.max(lex.maxPhrase, countPhraseWords(key));
    const split: string[] = [];
    for (const p of phones) {
      const cps = Array.from(p);
      if (cps.length <= 1 || /[0-9A-Za-z]$/.test(p)) split.push(p);
      else split.push(...cps);
    }
    lex.entries.set(key, split);
  }
  return lex;
}

const PUNCT_REPLACE: [string, string][] = [
  ['，', ','], ['、', ','], ['；', ';'], ['：', ','], [':', ','],
  ['。', '.'], ['？', '?'], ['！', '!'], ['…', '...'],
];
const replacePunctuation = (s: string) => PUNCT_REPLACE.reduce((t, [a, b]) => t.split(a).join(b), s);
const isPunct = (s: string) => s.length === 1 && ',.;:!?'.includes(s);

function splitByAllPunctuation(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  const flush = () => {
    const s = trim(cur);
    if (s) out.push(s);
    cur = '';
  };
  for (const c of text) {
    cur += c;
    if (isChunkBoundary(c)) flush();
  }
  flush();
  return out;
}

function wordStep(c: string, inWord: boolean): [count: number, inWord: boolean] {
  if (isCjk(c.codePointAt(0)!) || isSentenceBoundary(c)) return [1, false];
  if (isSpace(c) || ',;:，；：'.includes(c)) return [0, false];
  return [inWord ? 0 : 1, true];
}

function countWords(text: string): number {
  let n = 0;
  let inWord = false;
  for (const c of text) {
    const [k, w] = wordStep(c, inWord);
    n += k;
    inWord = w;
  }
  return n;
}

function mergeShort(sentences: string[], minWords: number): string[] {
  const out: string[] = [];
  let buf = '';
  for (const s of sentences) {
    const piece = trim(s);
    if (!piece) continue;
    buf += piece; // no space: sherpa keeps the pieces' own spacing
    if (countWords(buf) >= minWords) {
      out.push(trim(buf));
      buf = '';
    }
  }
  if (buf) out.push(trim(buf));
  return out;
}

function splitLong(sentence: string, maxWords: number): string[] {
  const chunks: string[] = [];
  const cps = Array.from(trim(sentence));
  const len = cps.length;
  let start = 0;
  while (start < len) {
    let words = 0;
    let inWord = false;
    let end = start;
    for (let i = start; i < len; i++) {
      const [k, w] = wordStep(cps[i]!, inWord);
      words += k;
      inWord = w;
      if (words > maxWords) break;
      end = i + 1;
    }
    if (end >= len) {
      const piece = trim(cps.slice(start).join(''));
      if (piece) chunks.push(piece);
      break;
    }
    let split = end;
    let found = false;
    for (let i = end; i > start; i--) {
      const c = cps[i - 1]!;
      if (isSpace(c)) {
        split = i - 1;
        found = true;
        break;
      }
      if (isChunkBoundary(c)) {
        split = i;
        found = true;
        break;
      }
    }
    if (!found || split <= start) split = end;
    const piece = trim(cps.slice(start, split).join(''));
    if (piece) chunks.push(piece);
    start = split;
    while (start < len && isSpace(cps[start]!)) start++;
  }
  return chunks;
}

/** Text → the pieces Kokoro speaks one at a time (min 5 / max 20 words). */
export function kokoroChunks(text: string, minWords = 5, maxWords = 20): string[] {
  const normalized = nfc(replacePunctuation(text));
  const sentences = mergeShort(splitByAllPunctuation(normalized), minWords).flatMap((s) => splitLong(s, maxWords));
  const out: string[] = [];
  for (const s of sentences) {
    const t = trim(s);
    const allPunct = t.length > 0 && Array.from(t).every((c) => ',.!?;: '.includes(c));
    if (allPunct && out.length > 0) out[out.length - 1] += t;
    else out.push(s);
  }
  return out;
}

const CJK_PUNCT: Record<string, string> = { '，': ',', '、': ',', '。': '.', '！': '!', '？': '?', '；': ';', '：': ',', '…': '...' };

/** One chunk → Kokoro ids, wrapped in pad 0; undefined when nothing is
 *  known. As in sherpa-onnx 2.0.3, a chunk ending in punctuation gets that
 *  mark once more after the closing pad. Unknown words are skipped. */
export function kokoroLexiconIds(chunk: string, lex: Lexicon, tokens: Tokens): number[] | undefined {
  const normalized = nfc(replacePunctuation(chunk));
  const words: string[] = [];
  let word = '';
  const flush = () => {
    if (word) words.push(word);
    word = '';
  };
  for (const c of normalized) {
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      flush();
      words.push(' ');
    } else if (CJK_PUNCT[c]) {
      flush();
      words.push(CJK_PUNCT[c]);
    } else if (',.!?;:'.includes(c) || isCjk(c.codePointAt(0)!)) {
      flush();
      words.push(c);
    } else word += c;
  }
  flush();

  const ids: number[] = [];
  const phonesToIds = (phones: string[]) => {
    for (const p of phones) {
      const id = tokens.bySymbol.get(p);
      if (id !== undefined) ids.push(id);
    }
  };
  const n = words.length;
  for (let i = 0; i < n; ) {
    const w = words[i]!;
    if (w === ' ') {
      const id = tokens.bySymbol.get(' ');
      if (id !== undefined) ids.push(id);
      i++;
      continue;
    }
    if (isPunct(w)) {
      const id = tokens.bySymbol.get(w);
      if (id !== undefined) ids.push(id);
      i++;
      continue;
    }
    let found = false;
    for (let len = Math.min(lex.maxPhrase, n - i); len >= 1; len--) {
      let phrase = '';
      for (let j = i; j < i + len; j++) {
        const prevCjk = phrase.length > 0 && isCjk(Array.from(phrase).pop()!.codePointAt(0)!);
        const curCjk = words[j]!.length > 0 && isCjk(words[j]!.codePointAt(0)!);
        if (j > i && !(prevCjk && curCjk)) phrase += ' ';
        phrase += lexiconKey(words[j]!);
      }
      const hit = lex.entries.get(phrase);
      if (hit) {
        phonesToIds(hit);
        i += len;
        found = true;
        break;
      }
    }
    if (found) continue;
    if (containsCjk(w)) {
      for (const ch of w) {
        const hit = lex.entries.get(lexiconKey(ch));
        if (hit) phonesToIds(hit);
      }
    } else if (w.includes('-')) {
      for (const part of w.split('-').map(trim).filter(Boolean)) {
        const hit = lex.entries.get(lexiconKey(part));
        if (hit) phonesToIds(hit);
      }
    }
    i++;
  }
  if (ids.length === 0) return undefined;
  const out = [0, ...ids, 0];
  const t = trim(chunk);
  const last = t.charAt(t.length - 1);
  const punctId = isPunct(last) ? tokens.bySymbol.get(last) : undefined;
  if (punctId !== undefined && out[out.length - 1] !== punctId) out.push(punctId);
  return out;
}

// ---------------------------------------------------------------------------

/** Kokoro's style vector for a speaker and a token count: voices.bin is
 *  float32 `[speakers][maxLen][dim]` (sherpa: style_dim = [maxLen, 1, dim]);
 *  the row is the number of tokens without the two pads. */
export function kokoroStyle(
  voices: Float32Array,
  styleDim: readonly number[],
  speakers: number,
  sid: number,
  numTokens: number
): Float32Array {
  const [maxLen, one, dim] = styleDim as [number, number, number];
  if (styleDim.length !== 3 || one !== 1) throw new Error(`unexpected Kokoro style_dim ${styleDim.join(',')}`);
  if (voices.length !== speakers * maxLen * dim) throw new Error('voices.bin does not match the model');
  const s = sid >= 0 && sid < speakers ? sid : 0;
  const len = Math.min(Math.max(numTokens - 2, 0), maxLen - 1);
  const at = (s * maxLen + len) * dim;
  return voices.slice(at, at + dim);
}

/** Shorten pauses (|x| ≤ 0.01 for over 0.2 s) to `scale` of their length —
 *  sherpa's GeneratedAudio::ScaleSilence (default 0.2 for both models). */
export function scaleSilence(samples: Float32Array, sampleRate: number, scale: number): Float32Array {
  if (scale === 1 || !(scale >= 0.01 && scale <= 10)) return samples;
  const threshold = Math.trunc(sampleRate * 0.2);
  const intervals: [number, number][] = [];
  const n = samples.length;
  let last = -1;
  for (let i = 0; i < n; i++) {
    if (Math.abs(samples[i]!) <= 0.01) {
      if (last === -1) last = i;
      continue;
    }
    if (last !== -1 && i - last < threshold) {
      last = -1;
      continue;
    }
    if (last !== -1) {
      intervals.push([last, i]);
      last = -1;
    }
  }
  if (last !== -1 && n - last > threshold) intervals.push([last, n]);
  if (intervals.length === 0) return samples;
  const parts: Float32Array[] = [];
  let i = 0;
  for (const [start, end] of intervals) {
    parts.push(samples.subarray(i, start));
    i = end;
    const len = end - start;
    const keep = Math.trunc(len * scale);
    if (keep <= len) parts.push(samples.subarray(start, start + keep));
    else parts.push(samples.subarray(start, end), new Float32Array(keep - len));
  }
  if (i < n) parts.push(samples.subarray(i));
  return concat(parts);
}

export function concat(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((k, p) => k + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ---------------------------------------------------------------------------

/**
 * The `metadata_props` of an ONNX model (ModelProto field 14: key 1, value 2),
 * read without loading the graph: `read(pos, len)` returns file bytes.
 */
export function onnxMetadata(read: (pos: number, len: number) => Uint8Array, size: number): Record<string, string> {
  const out: Record<string, string> = {};
  let pos = 0;
  const varint = (buf: Uint8Array, at: number): [value: number, next: number] => {
    let v = 0;
    let mul = 1;
    for (let i = at; i < buf.length; i++) {
      const b = buf[i]!;
      v += (b & 0x7f) * mul;
      mul *= 128;
      if (!(b & 0x80)) return [v, i + 1];
    }
    throw new Error('bad ONNX file (varint)');
  };
  const dec = new TextDecoder();
  while (pos < size) {
    const head = read(pos, 20);
    const [tag, a] = varint(head, 0);
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (wire === 0) {
      pos += varint(head, a)[1];
    } else if (wire === 1) pos += a + 8;
    else if (wire === 5) pos += a + 4;
    else if (wire === 2) {
      const [len, b] = varint(head, a);
      if (field === 14) {
        const body = read(pos + b, len);
        let k = '';
        let v = '';
        for (let p = 0; p < body.length; ) {
          const [t, c] = varint(body, p);
          const [l, d] = varint(body, c);
          const s = dec.decode(body.subarray(d, d + l));
          if (t >> 3 === 1) k = s;
          else if (t >> 3 === 2) v = s;
          p = d + l;
        }
        out[k] = v;
      }
      pos += b + len;
    } else throw new Error(`bad ONNX file (wire type ${wire})`);
  }
  return out;
}
