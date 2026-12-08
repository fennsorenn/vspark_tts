/**
 * Advanced mode's tags: `[name key=value flag]` inside the text switch the
 * voice (a name from the voice list) and change speed, volume and effects
 * until the next tag. Switching to a voice starts from that voice's own
 * settings; `[reset]` goes back to them.
 *
 * Escapes: `\[`, `\]` and `\\` are literal characters. vspark escapes the
 * values it fills into a step's text (`${message}`, …), and the alert does the
 * same, so viewers' brackets stay text — unless the step allows viewer tags,
 * which removes that escaping before parsing.
 */

/** A segment: text and the settings it is spoken with (the voice entry's own
 *  values with the tags' changes on top; raw, normalized by the caller). */
export interface Segment {
  text: string;
  /** Index in the voice list. */
  voice: number;
  settings: Record<string, unknown>;
}

export interface VoiceEntry {
  name?: unknown;
  [key: string]: unknown;
}

/** At most this many segments; later tags are ignored. */
export const MAX_SEGMENTS = 20;

/** Bare flags' values. */
const BARE: Record<string, unknown> = {
  robot: 'fixed',
  radio: true,
  ring: 40,
  compress: 0.5,
  lowpass: 1500,
  reverb: 0.35,
};

/** Tag keys (lower case) → setting. */
const KEYS: Record<string, string> = {
  speed: 'speed',
  volume: 'volume',
  pitch: 'pitch',
  robot: 'robot',
  robothz: 'robotHz',
  robotshift: 'robotShift',
  robotbalance: 'robotBalance',
  ring: 'ring',
  compress: 'compress',
  lowpass: 'lowpass',
  radio: 'radio',
  reverb: 'reverb',
};

/** A tag's `key=value` (or bare `key`) as setting changes; none if unknown. */
function change(key: string, value: string | undefined): Record<string, unknown> {
  const setting = KEYS[key];
  if (!setting) return {};
  if (value === undefined) return key in BARE ? { [setting]: BARE[key] } : {};
  const v = value.toLowerCase();
  if (setting === 'radio') return { radio: !['off', 'false', '0', 'no'].includes(v) };
  if (setting === 'robot') {
    if (['off', 'fixed', 'follow', 'snap'].includes(v)) return { robot: v };
    const hz = Number(v);
    return Number.isFinite(hz) ? { robot: 'fixed', robotHz: hz } : {};
  }
  if (v === 'off') return { [setting]: 0 };
  const n = Number(v);
  return Number.isFinite(n) ? { [setting]: n } : {};
}

/** Remove the escaping vspark adds (`\[` → `[`). */
export const unescapeText = (s: string): string => s.replace(/\\([\s\S])/g, '$1');

type Piece = { text: string } | { tag: string };

/** Split into text and tags; escaped characters are text. */
function scan(input: string): Piece[] {
  const out: Piece[] = [];
  let text = '';
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (ch === '\\' && i + 1 < input.length) {
      text += input[++i];
      continue;
    }
    if (ch === '[') {
      let j = i + 1;
      let inner = '';
      let ok = false;
      for (; j < input.length; j++) {
        const c = input[j]!;
        if (c === '\\' || c === '[') break;
        if (c === ']') {
          ok = true;
          break;
        }
        inner += c;
      }
      if (ok) {
        out.push({ text }, { tag: inner });
        text = '';
        i = j;
        continue;
      }
    }
    text += ch;
  }
  out.push({ text });
  return out;
}

const speakable = (s: string) => /[\p{L}\p{N}]/u.test(s);

/**
 * The segments of a tagged text. The text starts with the first voice;
 * unknown names and keys are ignored (never spoken). Neighbouring segments
 * with the same voice and settings are joined.
 */
export function parseTagged(input: string, voices: readonly VoiceEntry[], opts: { viewerTags?: boolean } = {}): Segment[] {
  if (!voices.length) return [];
  const names = voices.map((v) => (typeof v.name === 'string' ? v.name.trim().toLowerCase() : ''));
  const text = opts.viewerTags ? unescapeText(input) : input;
  let voice = 0;
  let over: Record<string, unknown> = {};
  let tags = 0;
  const out: Segment[] = [];
  const push = (t: string) => {
    const clean = t.replace(/\s+/g, ' ').trim();
    if (!speakable(clean)) return;
    const settings = { ...voices[voice], ...over };
    const last = out[out.length - 1];
    if (last && last.voice === voice && JSON.stringify(last.settings) === JSON.stringify(settings)) last.text += ` ${clean}`;
    else out.push({ text: clean, voice, settings });
  };
  for (const p of scan(text)) {
    if ('text' in p) {
      push(p.text);
      continue;
    }
    if (out.length >= MAX_SEGMENTS || ++tags > MAX_SEGMENTS * 4) continue;
    for (const tok of p.tag.trim().split(/\s+/).filter(Boolean)) {
      const eq = tok.indexOf('=');
      const key = (eq < 0 ? tok : tok.slice(0, eq)).toLowerCase();
      const value = eq < 0 ? undefined : tok.slice(eq + 1);
      const named = value === undefined && key ? names.indexOf(key) : -1;
      if (named >= 0) {
        voice = named;
        over = {};
      } else if (key === 'reset' && value === undefined) over = {};
      else over = { ...over, ...change(key, value) };
    }
  }
  return out;
}

/** The text without tags or escapes (what basic mode speaks). */
export const plainText = (input: string): string => unescapeText(input);
