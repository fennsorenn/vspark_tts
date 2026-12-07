import { describe, expect, it } from 'vitest';
import { cleanIpa, phonemeSentences, sentences } from '../src/backend/local/phonemes.js';

describe('phonemes', () => {
  it('splits sentences and drops ones without letters', () => {
    expect(sentences('Hallo Welt! Wie geht es?  ...  Gut.')).toEqual(['Hallo Welt!', 'Wie geht es?', 'Gut.']);
    expect(sentences('  \n\t ')).toEqual([]);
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
});
