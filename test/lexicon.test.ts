import { describe, expect, it } from 'vitest';
import { wiktionaryToEspeak } from '../src/lexicon/convert.js';
import { compareWords, espeakListedWords, espeakWord, keepDiffering, selectEntries, serialize } from '../src/lexicon/build.js';
import { Lexicon, lookupWord } from '../src/backend/local/lexicon.js';
import { atStress, clausePhonemes, misakiIpa, phonemeSentences } from '../src/backend/local/phonemes.js';

describe('wiktionaryToEspeak', () => {
  // Expected values are espeak's own notation for the same sounds.
  it.each([
    ['Hype', '/haɪ̯p/', 'hˈa^ɪp'],
    ['Raid', '/ʁɛɪ̯t/', 'rˈe^ɪt'],
    ['Streamer', '/ˈstʁiːmɐ/', 'stɾˈiːmɜ'],
    ['Hotel', '/hoˈtɛl/', 'hoːtˈɛl'],
    ['Abend', '/ˈaːbm̩t/', 'ˈɑːbənt'],
    ['Wagen', '/ˈvaːɡŋ̍/', 'vˈɑːɡən'],
    ['Gerüche', '/ɡəˈʁʏçə/', 'ɡərˈyçə'],
    ['durch', '/dʊʁç/', 'dˈʊɾç'],
    ['Zeit', '/t͡saɪ̯t/', 't^sˈa^ɪt'],
    ['Pferd', '/p͡feːɐ̯t/', 'p^fˈeːɾt'],
    ['heute', '/ˈhɔɪ̯tə/', 'hˈɔ^øtə'],
    ['Operationen', '/opəʁaˈt͡si̯oːnən/', 'oːpərat^sjˈoːnən'],
  ])('%s %s → %s', (word, ipa, want) => {
    expect(wiktionaryToEspeak(word, ipa)).toBe(want);
  });

  it('writes r as espeak does: r before a vowel, ɾ after a plosive or before a consonant', () => {
    expect(wiktionaryToEspeak('fremd', '/fʁɛmt/')).toBe('frˈɛmt');
    expect(wiktionaryToEspeak('Brett', '/bʁɛt/')).toBe('bɾˈɛt');
    expect(wiktionaryToEspeak('Wort', '/vɔʁt/')).toBe('vˈɔɾt');
    expect(wiktionaryToEspeak('Ware', '/ˈvaːʁə/')).toBe('vˈɑːrə');
  });

  it('ties ts only where the spelling has z, and pf only starting a word', () => {
    expect(wiktionaryToEspeak('nichts', '/nɪçt͡s/')).toBe('nˈɪçts');
    expect(wiktionaryToEspeak('Platz', '/plat͡s/')).toBe('plˈat^s');
    expect(wiktionaryToEspeak('Apfel', '/ˈap͡fl̩/')).toBe('ˈapfəl');
    expect(wiktionaryToEspeak('Arbeitsplatz', '/ˈaʁbaɪ̯t͡sˌplat͡s/')).toBe('ˈaɾba^ɪtsplˌat^s');
  });

  it('says final -ig as -ɪç', () => {
    expect(wiktionaryToEspeak('tägig', '/tɛːɡɪk/')).toBe('tˈɛːɡɪç');
    expect(wiktionaryToEspeak('erledigt', '/ɛɐ̯ˈleːdɪkt/')).toBe('ɛɾlˈeːdɪçt');
    expect(wiktionaryToEspeak('König', '/ˈkøːnɪç/')).toBe('kˈøːnɪç');
  });

  it('maps sounds German espeak lacks, and drops what it cannot say', () => {
    expect(wiktionaryToEspeak('Chat', '/t͡ʃæt/')).toBe('tʃˈɛt');
    expect(wiktionaryToEspeak('Bacher', '/baχɐ/')).toBe('bˈaxɜ');
    expect(wiktionaryToEspeak('Acidhouse', '/ˈæsɪd ˈhau̯s/')).toBeNull();
    expect(wiktionaryToEspeak('x', '/ʘ/')).toBeNull();
  });

  it('writes non-syllabic vowels as glides, English oʊ as oː', () => {
    expect(wiktionaryToEspeak('Nation', '/naˈt͡sɪ̯oːn/')).toBe('nat^sjˈoːn');
    expect(wiktionaryToEspeak('Follower', '/ˈfɔloʊɐ/')).toBe('fˈɔloːɜ');
    expect(wiktionaryToEspeak('Download', '/ˈdaʊ̯nˌloʊ̯t/')).toBe('dˈa^ʊnlˌoːt');
  });

  it('takes the first of several pronunciations', () => {
    expect(wiktionaryToEspeak('Liter', '/ˈliːtɐ/ˈlɪtɐ/')).toBe('lˈiːtɜ');
  });
});

describe('lexicon build', () => {
  it('reads the words of espeak de_list, skipping comments, phrases and conditions', () => {
    const listed = espeakListedWords('// comment\nder\t%dEr\n(an der)\t...\n?3 Ich\t...\n_1\tains\nweg\tv\'Ek // adverb\n');
    expect([...listed].sort()).toEqual(['der', 'ich', 'weg']);
  });

  it('selects the first convertible Wiktionary entry of each word', () => {
    const de = [
      'Hype\t/haɪ̯p/',
      'Hype\t/hiːp/',
      'ich\t/ɪx/',
      'ziseliertest\t/tsˌiːzəlˈiːɾtəst/',
      '1-Meter-Brett\t/aɪ̯nˈmeːtɐˌbʁɛt/',
      'Weg\t/veːk/\tNOUN',
      'Acidhouse\t/ˈæsɪd ˈhau̯s/',
    ].join('\n');
    const { entries, stats } = selectEntries(de, new Set(['ich']));
    expect(entries).toEqual([
      { word: 'Hype', phonemes: 'hˈa^ɪp' },
      { word: 'Weg', phonemes: 'vˈeːk' },
    ]);
    expect(stats).toMatchObject({ duplicate: 1, espeakListed: 1, espeakStyle: 1, notAWord: 1, unconvertible: 1 });
  });

  it('keeps entries espeak says differently', () => {
    const entries = [
      { word: 'Abend', phonemes: 'ˈɑːbənt' },
      { word: 'Hotel', phonemes: 'hoːtˈɛl' },
      { word: 'neu', phonemes: 'nˈɔ^ø' },
    ];
    const espeak = new Map([
      ['Abend', 'ˈɑːbənt'],
      ['Hotel', 'hˈoːtəl'],
    ]);
    expect(keepDiffering(entries, espeak).map((e) => e.word)).toEqual(['Hotel', 'neu']);
    expect(espeakWord('(en)rˈe^ɪd(^de)- ')).toBe('rˈe^ɪd');
  });

  it('sorts by UTF-8 bytes, as the lookup compares them', () => {
    expect(['ä', 'z', 'Z', 'a'].sort(compareWords)).toEqual(['Z', 'a', 'z', 'ä']);
    expect(serialize([{ word: 'b', phonemes: '2' }, { word: 'a', phonemes: '1' }])).toBe('a\t1\nb\t2\n');
  });
});

describe('Lexicon', () => {
  const words = ['Abend', 'Hotel', 'Hype', 'Raid', 'Streamer', 'raid', 'Äpfel', 'über'];
  const lex = Lexicon.parse(Buffer.from(serialize(words.map((w, i) => ({ word: w, phonemes: `p${i}` })))));

  it('finds every word, and only those', () => {
    expect(lex.size).toBe(words.length);
    words.forEach((w, i) => expect(lex.get(w)).toBe(`p${i}`));
    expect(lex.get('Hyp')).toBeUndefined();
    expect(lex.get('Zebra')).toBeUndefined();
    expect(lex.get('')).toBeUndefined();
  });

  it('reads a file without a final newline', () => {
    expect(Lexicon.parse(Buffer.from('a\t1\nb\t2')).get('b')).toBe('2');
  });

  it('looks a written word up as written, lowercase, then capitalized', () => {
    const get = (w: string) => lex.get(w);
    expect(lookupWord('Raid', get)).toBe('p3');
    expect(lookupWord('hype!', get)).toBe('p2');
    expect(lookupWord('„Hotel“', get)).toBe('p1');
    expect(lookupWord('HYPE', get)).toBeUndefined();
    expect(lookupWord('3', get)).toBeUndefined();
  });
});

describe('clausePhonemes', () => {
  // A fake espeak: one "word" per written word, stress on all but "die".
  const fake = (calls: string[]) => async (text: string) => {
    calls.push(text);
    return text
      .split(' ')
      .map((w) => (w === 'die' ? 'diː' : w === '24' ? 'fˈiːɾ ʊnt t^svˈant^sɪç' : `ˈ${w.toLowerCase()}`))
      .join(' ');
  };
  const lookup = (t: string) => ({ Hype: 'hˈa^ɪp', die: 'dˈiː', Raid: 'rˈe^ɪt' })[t];

  it('swaps listed words in at the stress espeak gives them', async () => {
    const calls: string[] = [];
    expect(await clausePhonemes('danke für die Hype', fake(calls), lookup)).toBe('ˈdanke ˈfür diː hˈa^ɪp');
    expect(calls).toEqual(['danke für die Hype']);
  });

  it('reads the clause in pieces when espeak says more words than are written', async () => {
    const calls: string[] = [];
    expect(await clausePhonemes('24 Raid gestern', fake(calls), lookup)).toBe('fˈiːɾ ʊnt t^svˈant^sɪç rˈe^ɪt ˈgestern');
    expect(calls).toEqual(['24 Raid gestern', '24', 'gestern']);
  });

  it('is espeak alone without a lookup or a listed word', async () => {
    expect(await clausePhonemes('danke schön', fake([]), lookup)).toBe('ˈdanke ˈschön');
    expect(await clausePhonemes('danke Hype', fake([]))).toBe('ˈdanke ˈhype');
  });

  it('demotes an entry to secondary stress and keeps espeak weak forms', () => {
    expect(atStress('hˈa^ɪpˌtʁa^ɪn', 'hˌypə')).toBe('hˌa^ɪptʁa^ɪn');
    expect(atStress('dˈiː', 'diː')).toBeUndefined();
  });

  it('runs through phonemeSentences, clause by clause', async () => {
    expect(await phonemeSentences('Danke für den Raid, Hype!', fake([]), lookup)).toEqual(['ˈdanke ˈfür ˈden rˈe^ɪt, hˈa^ɪp!']);
  });

  it('entries reach Kokoro in its notation', () => {
    expect(misakiIpa('hˈa^ɪp')).toBe('hˈIp');
  });
});
