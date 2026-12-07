import { describe, expect, it } from 'vitest';
import {
  kokoroChunks,
  kokoroLexiconIds,
  kokoroPhonemeIds,
  kokoroStyle,
  onnxMetadata,
  parseLexicon,
  parseTokens,
  piperIds,
  scaleSilence,
} from '../src/backend/local/ortfront.js';

// Piper layout: _ ^ $ and a few IPA symbols; " 3" is the space token.
const PIPER = parseTokens('_ 0\n^ 1\n$ 2\n  3\n! 4\nh 20\na 14\nˈ 120\nl 24\no 27\n');
// Kokoro layout: pad is id 0 (implicit), punctuation and space are tokens.
const KOKORO = parseTokens('; 1\n: 2\n, 3\n. 4\n! 5\n? 6\n  16\nh 50\nə 83\nl 54\nˈ 156\nO 31\nw 65\nɜ 87\nɹ 123\nd 46\nt 62\nu 63\n');

describe('tokens.txt', () => {
  it('reads symbols, single code points and the space line', () => {
    expect(PIPER.byChar.get('h'.codePointAt(0)!)).toBe(20);
    expect(PIPER.bySymbol.get(' ')).toBe(3);
    expect(KOKORO.bySymbol.get(' ')).toBe(16);
    expect(KOKORO.byChar.get('ˈ'.codePointAt(0)!)).toBe(156);
  });
});

describe('Piper ids', () => {
  it('interleaves the pad after every phoneme between ^ and $, skipping unknown ones', () => {
    expect(piperIds('ha!', PIPER)).toEqual([1, 0, 20, 0, 14, 0, 4, 0, 2]);
    expect(piperIds('hä', PIPER)).toEqual([1, 0, 20, 0, 2]);
  });

  it('refuses a tokens.txt without the markers', () => {
    expect(() => piperIds('a', parseTokens('a 1\n'))).toThrow(/lacks/);
  });
});

describe('Kokoro ids from phonemes', () => {
  it('wraps a sentence in pad 0', () => {
    expect(kokoroPhonemeIds('hˈOl!', KOKORO)).toEqual([[0, 50, 156, 31, 54, 5, 0]]);
  });

  it('splits a long sentence into runs of at most 402 tokens', () => {
    const runs = kokoroPhonemeIds('h'.repeat(1000), KOKORO);
    expect(runs.map((r) => r.length)).toEqual([404, 404, 198]);
    expect(runs.every((r) => r[0] === 0 && r[r.length - 1] === 0)).toBe(true);
  });
});

describe('Kokoro English lexicon', () => {
  const lex = parseLexicon(['hello h ə l ˈ O', 'world w ˈɜɹ l d', 'two t ˈ u', '# a comment', 'dˈO dˈɜ'].join('\n'));

  it('splits multi-character IPA phonemes, keeps ones ending in a letter or digit', () => {
    expect(lex.entries.get('dˈo')).toEqual(['d', 'ˈ', 'ɜ']);
    expect(lex.entries.get('world')).toEqual(['w', 'ˈ', 'ɜ', 'ɹ', 'l', 'd']);
    expect(parseLexicon('ni ni3 hao3').entries.get('ni')).toEqual(['ni3', 'hao3']);
    expect(parseLexicon('x || a b').entries.get('x')).toEqual(['a', 'b']);
  });

  it('looks words up case-insensitively, keeps spaces and punctuation, skips unknown words', () => {
    // [pad] hello ␠ world , ␠ (zzz skipped) [pad] then the end mark once more (sherpa 2.0.3)
    expect(kokoroLexiconIds('Hello world, zzz.', lex, KOKORO)).toEqual([
      0, 50, 83, 54, 156, 31, 16, 65, 156, 87, 123, 54, 46, 3, 16, 4, 0, 4,
    ]);
  });

  it('splits unknown hyphenated words into known parts', () => {
    expect(kokoroLexiconIds('two-two', lex, KOKORO)).toEqual([0, 62, 156, 63, 62, 156, 63, 0]);
  });

  it('returns nothing when no word is known', () => {
    expect(kokoroLexiconIds('zzz', lex, KOKORO)).toBeUndefined();
  });

  it('chunks text like sherpa: short pieces merged (min 5 words), long ones split (max 20)', () => {
    expect(kokoroChunks('Hi. Yes, it works today. Thanks!')).toEqual(['Hi.Yes,it works today.', 'Thanks!']);
    const long = Array.from({ length: 30 }, (_, i) => `w${i}`).join(' ');
    expect(kokoroChunks(long).map((c) => c.split(' ').length)).toEqual([20, 10]);
    expect(kokoroChunks('Wait… what')).toEqual(['Wait...what']);
  });
});

describe('Kokoro style', () => {
  // 2 speakers × 4 rows × 3 dims, value = speaker*100 + row*10 + dim
  const voices = Float32Array.from({ length: 24 }, (_, i) => Math.floor(i / 12) * 100 + Math.floor((i % 12) / 3) * 10 + (i % 3));

  it('picks the speaker and the row for the token count without the pads', () => {
    expect(Array.from(kokoroStyle(voices, [4, 1, 3], 2, 1, 4))).toEqual([120, 121, 122]);
    expect(Array.from(kokoroStyle(voices, [4, 1, 3], 2, 0, 2))).toEqual([0, 1, 2]);
  });

  it('falls back to speaker 0 and clamps long inputs to the last row', () => {
    expect(Array.from(kokoroStyle(voices, [4, 1, 3], 2, 7, 99))).toEqual([30, 31, 32]);
  });

  it('refuses a voices.bin that does not match', () => {
    expect(() => kokoroStyle(voices, [5, 1, 3], 2, 0, 2)).toThrow(/voices.bin/);
  });
});

describe('pause shortening', () => {
  it('keeps a fifth of pauses over 0.2 s, leaves short ones and speech alone', () => {
    const sr = 100;
    const x = new Float32Array([...Array(10).fill(0.5), ...Array(50).fill(0), ...Array(10).fill(0.5), ...Array(10).fill(0), ...Array(5).fill(0.5)]);
    const y = scaleSilence(x, sr, 0.2);
    expect(y.length).toBe(10 + 10 + 10 + 10 + 5);
    expect(scaleSilence(x, sr, 1)).toBe(x);
  });
});

describe('ONNX metadata', () => {
  it('reads metadata_props and skips the graph', () => {
    const varint = (n: number) => {
      const out: number[] = [];
      while (n > 127) {
        out.push((n & 0x7f) | 0x80);
        n >>>= 7;
      }
      out.push(n);
      return out;
    };
    const str = (field: number, s: string) => {
      const b = [...new TextEncoder().encode(s)];
      return [(field << 3) | 2, ...varint(b.length), ...b];
    };
    const prop = (k: string, v: string) => {
      const body = [...str(1, k), ...str(2, v)];
      return [(14 << 3) | 2, ...varint(body.length), ...body];
    };
    const graph = [(7 << 3) | 2, ...varint(300), ...Array(300).fill(7)];
    const file = Uint8Array.from([8, 7, ...str(2, 'pytorch'), ...graph, ...prop('sample_rate', '24000'), ...prop('style_dim', '510,1,256')]);
    expect(onnxMetadata((p, l) => file.subarray(p, p + l), file.length)).toEqual({ sample_rate: '24000', style_dim: '510,1,256' });
  });
});
