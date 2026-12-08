/**
 * Wiktionary's German IPA → espeak-ng's notation for German (`-v de --ipa
 * --tie=^`), so a lexicon entry can stand in for espeak's own phonemes of a
 * word: same symbols, same ties, stress before the vowel as espeak writes it.
 * Build-time only (scripts/lexicon.mjs); the plugin reads the result.
 */

/** Vowel symbols that can carry stress (espeak and Wiktionary). */
const VOWELS = 'aeiouyøœɛɪʊʏɔəɜæɑʌɒɐ';
const isVowel = (c: string | undefined) => !!c && VOWELS.includes(c);

/** Wiktionary symbols → espeak's, longest first. Ties as espeak writes them
 *  with `--tie=^`; `tʃ` is never tied in German. */
const REPLACE: [string, string][] = [
  ['t͡s', 'ts'],
  ['p͡f', 'pf'],
  ['t͡ʃ', 'tʃ'],
  ['d͡ʒ', 'd^ʒ'],
  ['dʒ', 'd^ʒ'],
  ['aɪ̯', 'a^ɪ'],
  ['aɪ', 'a^ɪ'],
  ['aʊ̯', 'a^ʊ'],
  ['aʊ', 'a^ʊ'],
  ['ɔɪ̯', 'ɔ^ø'],
  ['ɔʏ̯', 'ɔ^ø'],
  ['ɔʏ', 'ɔ^ø'],
  ['ɔɪ', 'ɔ^ø'],
  ['eɪ̯', 'e^ɪ'],
  ['ɛɪ̯', 'e^ɪ'],
  ['eɪ', 'e^ɪ'],
  // English "o" (Follower, Download): German speakers say oː, and espeak's
  // German has no oʊ.
  ['oʊ̯', 'oː'],
  ['ɔʊ̯', 'oː'],
  ['oʊ', 'oː'],
  ['əʊ̯', 'oː'],
  ['i̯', 'j'],
  ['ɪ̯', 'j'],
  ['u̯', 'w'],
  ['ʊ̯', 'w'],
  ['ɐ̯', 'ɾ'],
  ['ɐ', 'ɜ'],
  ['n̩', 'ən'],
  ['l̩', 'əl'],
  ['m̩', 'əm'],
  ['ŋ̍', 'ən'],
  ['ŋ̩', 'ən'],
  ['aː', 'ɑː'],
  ['g', 'ɡ'],
  [':', 'ː'],
  // Sounds German espeak has no symbol for: the nearest German one.
  ['æ', 'ɛ'],
  ['ɲ', 'nj'],
  ['ʎ', 'lj'],
  ['ɣ', 'ɡ'],
  ['ʋ', 'v'],
  ['β', 'b'],
  ['χ', 'x'],
  ['c', 'ç'],
];

/** Every symbol German espeak writes (measured on its output for the whole
 *  lexicon); an entry with anything else is dropped. */
const ESPEAK_DE = new Set(Array.from('abdefhijklmnoprstuvwxyzçðŋøœɐɑɒɔəɛɜɡɪɹɾʃʊʌʒθˈˌː^'));

/** Removed: syllable dots, glottal stops, ties left over, and diacritics
 *  espeak's German does not write (voiceless, raised, lowered, dental,
 *  nasal, non-syllabic, syllabic, half-long). */
const DROP = /[.ʔ?‿̥̝̞̪̯̩̃̍͡ˑ]/g;

/** `word`'s pronunciation in espeak's notation, or null (several words,
 *  symbols espeak's German does not have). */
export function wiktionaryToEspeak(word: string, ipa: string): string | null {
  let p = ipa.trim().replace(/^\[|^\/|\/$|\]$/g, '').split('/')[0]!.trim();
  if (!p || /\s/.test(p)) return null;
  // A schwa written before a syllabic consonant too (Winkel ˈvɪŋkəl̩).
  p = p.replace(/ə([lmnŋ])[̩̍]/g, 'ə$1');
  // Syllabic m / ŋ are "-en" said after a labial / velar (Abend ˈaːbm̩t,
  // laufen ˈlaʊ̯fm̩, Wagen ˈvaːɡŋ̍): espeak writes ən. Not a final "-em".
  p = p.replace(/m̩(?=$)/, /em$/i.test(word) ? 'əm' : 'ən').replace(/m̩/g, 'ən').replace(/([ɡgk])ŋ̍/g, '$1ən');
  for (const [a, b] of REPLACE) p = p.split(a).join(b);
  p = p.replace(DROP, '');
  // espeak's German writes unstressed tense vowels long too (Hotel hoˈtɛl →
  // hoːtˈɛl); not the second half of a tied pair.
  p = p.replace(/(?<!\^)([eiouyø])(?![ː^])/g, '$1ː');
  // Short ü: espeak writes `y` (long: `yː`).
  p = p.replace(/ʏ/g, 'y');
  p = rhotics(p);
  p = affricates(word, p);
  p = standardIg(word, p);
  // espeak never doubles a consonant (Grafikkarte ˈɡʁaːfɪkˌkaʁtə).
  // Not before a tie: fest + zu keeps both t (fɛstt^suː).
  p = p.replace(/([bdfhjklmnprstvxzçŋʃʒɡ])([ˈˌ]?)\1(?!\^)/g, '$2$1');
  p = moveStress(p);
  if (!/ˈ/.test(p)) p = p.includes('ˌ') ? p.replace('ˌ', 'ˈ') : p.replace(/[aeiouyøœɛɪʊɔəɜæɑʌɒ]/, 'ˈ$&');
  if (/[^a-zçðŋøœɐɑɒɔəɛɜɡɣɪɲʃʊʋʌʎʏʒʝθχβæɾɹʁʀˈˌː^]/.test(p)) return null;
  return p;
}

/** After these, an `r` before a vowel is espeak's `ɾ` (a plosive), else `r`. */
const PLOSIVES = 'tpkɡbd';

/** `ʁ` / `r` → espeak's: before a vowel `r` (`ɾ` right after a plosive),
 *  elsewhere `ɾ` — as espeak's own output has it, without exception. */
function rhotics(p: string): string {
  const chars = Array.from(p);
  const next = (i: number) => {
    for (let j = i + 1; j < chars.length; j++) if (chars[j] !== 'ˈ' && chars[j] !== 'ˌ') return chars[j];
    return undefined;
  };
  const prev = (i: number) => {
    for (let j = i - 1; j >= 0; j--) if (chars[j] !== 'ˈ' && chars[j] !== 'ˌ') return chars[j];
    return undefined;
  };
  return chars
    .map((c, i) => {
      if (c !== 'ʁ' && c !== 'r' && c !== 'ʀ' && c !== 'ɹ') return c;
      if (!isVowel(next(i))) return 'ɾ';
      const b = prev(i);
      return b !== undefined && PLOSIVES.includes(b) ? 'ɾ' : 'r';
    })
    .join('');
}

/** espeak ties `ts` where the spelling has z / tz (Zeit, Platz, Zwölf),
 *  not written ts / ds (nichts, Arbeitsamt), and `pf` only starting a word
 *  (Pferd, not Apfel). Each `ts` of the pronunciation is matched with those
 *  spellings in order; when the counts differ, all are tied (espeak's most
 *  common case). */
function affricates(word: string, p: string): string {
  const spelled = Array.from(word.toLowerCase().matchAll(/t?z|[td]+s/g), (m) => m[0].endsWith('z'));
  const count = (p.match(/ts/g) ?? []).length;
  let i = 0;
  p = p.replace(/ts/g, () => ((count === spelled.length ? spelled[i++] : true) ? 't^s' : 'ts'));
  return p.replace(/^([ˈˌ]?)pf/, '$1p^f');
}

/** Word-final `-ig` (also `-igs`, `-igt`, `-igst`) and `-igkeit`:
 *  Wiktionary often has the southern `-ɪk`, espeak and the voices the
 *  standard `-ɪç`. */
function standardIg(word: string, p: string): string {
  if (/igkeit/i.test(word)) p = p.replace(/(?<!\^)ɪk([ˈˌ]?)k/, 'ɪç$1k');
  const m = /ig(s|t|st)?$/i.exec(word);
  if (!m) return p;
  const tail = m[1] ?? '';
  const k = `ɪk${tail}`;
  // Not the ɪ of a diphthong (zeigt t͡saɪ̯kt).
  return p.endsWith(k) && p.charAt(p.length - k.length - 1) !== '^' ? `${p.slice(0, -k.length)}ɪç${tail}` : p;
}

/** Wiktionary marks stress at the syllable's start, espeak right before its
 *  vowel: move each mark past the consonants that follow it. */
function moveStress(p: string): string {
  return p.replace(/([ˈˌ])([^ˈˌaeiouyøœɛɪʊɔəɜæɑʌɒ]*)/g, '$2$1');
}
