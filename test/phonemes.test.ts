import { describe, expect, it } from 'vitest';
import { cleanIpa, fixEspeakIpa, misakiIpa, phonemeSentences, piperPhonemes, sentences } from '../src/backend/local/phonemes.js';
import { parseTokens, piperIds } from '../src/backend/local/ortfront.js';

describe('phonemes', () => {
  it('writes tied espeak IPA in Kokoro (misaki) notation', () => {
    // espeak-ng -v de --ipa --tie=^ "Heute bauen wir zwei Brücken, tschüss"
    expect(misakiIpa('hˈɔ^ɪtə bˈa^ʊən viːɾ t^svˈa^ɪ bɾˈʏkən, t^ʃˈʏs')).toBe('hˈYtə bˈWən viːɾ ʦvˈI bɾˈykən, ʧˈys');
    expect(misakiIpa('plain')).toBe('plain');
  });

  it('splits sentences and drops ones without letters', () => {
    expect(sentences('Hallo Welt! Wie geht es?  ...  Gut.')).toEqual(['Hallo Welt!', 'Wie geht es?', 'Gut.']);
    expect(sentences('  \n\t ')).toEqual([]);
  });

  it('writes the German phoneme espeak prints as ?? (UR) as ʊɾ, in German only', () => {
    expect(fixEspeakIpa('dɛɾ tˈ??m', 'de')).toBe('dɛɾ tˈʊɾm');
    expect(fixEspeakIpa('kˈ??t^s', 'de-de')).toBe('kˈʊɾt^s');
    expect(fixEspeakIpa('a??b', 'en-us')).toBe('a??b');
    expect(fixEspeakIpa('a??b', 'dev')).toBe('a??b');
  });

  it('cleans espeak output', () => {
    expect(cleanIpa('(en)hˈɛloʊ(de) vˈɛlt\n')).toBe('hˈɛloʊ vˈɛlt');
    expect(cleanIpa('lə- syivˈi')).toBe('lə syivˈi');
  });

  it('phonemizes clause by clause, keeping commas and the end mark', async () => {
    const calls: string[] = [];
    const out = await phonemeSentences('Danke, Max! Bis bald', async (s) => {
      calls.push(s);
      return s.toLowerCase();
    });
    expect(calls).toEqual(['Danke', 'Max', 'Bis bald']);
    expect(out).toEqual(['danke, max!', 'bis bald']);
  });

  it('gives Piper ç as c + combining cedilla, the form its voices were trained on', () => {
    // Piper's tokens.txt lists ç (40) as well as c (31) and U+0327 (138).
    const tokens = parseTokens('_ 0\n^ 1\n$ 2\nɪ 74\nç 40\nc 31\n\u0327 138\n');
    expect(piperPhonemes('ɪç')).toBe('ɪc\u0327');
    expect(piperIds(piperPhonemes('ɪç'), tokens)).toEqual([1, 0, 74, 0, 31, 0, 138, 0, 2]);
    expect(piperPhonemes('ʃˈøːnə ʁˈʏkən')).toBe('ʃˈøːnə ʁˈʏkən');
  });
});
