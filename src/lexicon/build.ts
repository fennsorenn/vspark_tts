/**
 * Builds the German pronunciation lexicon the local engine downloads: OLaPh's
 * Wiktionary-derived `de.txt` converted to espeak-ng's notation (convert.ts),
 * minus what espeak already says the same way and minus the words espeak's
 * own hand-written German list covers. Build-time only (scripts/lexicon.mjs).
 *
 * Output: one `word<TAB>phonemes` line per word, sorted by the words' UTF-8
 * bytes (the plugin looks words up by binary search, dictionary.ts).
 */
import { wiktionaryToEspeak } from './convert.js';

export interface Candidate {
  word: string;
  /** espeak notation, ties as `^` (as `--tie=^` writes them). */
  phonemes: string;
}

export interface SelectStats {
  lines: number;
  /** Entries in espeak's style (from OLaPh's other source, not Wiktionary). */
  espeakStyle: number;
  /** Keys of several words, or with characters other than letters, `-`, `'`. */
  notAWord: number;
  /** A later entry for a word already taken. */
  duplicate: number;
  /** In espeak's own German list (`de_list`). */
  espeakListed: number;
  /** Not convertible (convert.ts returned null). */
  unconvertible: number;
}

/** OLaPh mixes Wiktionary's transcriptions with espeak-style ones from
 *  another dataset; those use symbols Wiktionary's German never does. */
const ESPEAK_STYLE = /[ɾɜɑ]/;

/** A key worth a lookup: one word of letters (with inner `-` or `'`). */
const WORD = /^\p{L}+(?:['’-]\p{L}+)*$/u;

/** The words espeak's hand-written German list (`de_list`) has an entry
 *  for, lowercased. Those stay espeak's: the function words are there, with
 *  their weak forms, and Wiktionary has dialect forms for some (`ich ɪx`). */
export function espeakListedWords(deList: string): Set<string> {
  const out = new Set<string>();
  for (const raw of deList.split('\n')) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    if (!line || line.startsWith('(') || line.startsWith('$')) continue;
    const tokens = line.split(/\s+/);
    // Conditional entries start with `?<n>`.
    const word = /^\?\d+$/.test(tokens[0]!) ? tokens[1] : tokens[0];
    if (word && !word.startsWith('_')) out.add(word.toLowerCase());
  }
  return out;
}

/** The first convertible Wiktionary entry of each word in OLaPh's `de.txt`
 *  (`word<TAB>/ipa/[<TAB>pos]` lines). */
export function selectEntries(deTxt: string, listed: Set<string>): { entries: Candidate[]; stats: SelectStats } {
  const stats: SelectStats = { lines: 0, espeakStyle: 0, notAWord: 0, duplicate: 0, espeakListed: 0, unconvertible: 0 };
  const seen = new Set<string>();
  const entries: Candidate[] = [];
  for (const line of deTxt.split('\n')) {
    const [word, ipa] = line.replace(/\r$/, '').split('\t');
    if (!word || !ipa) continue;
    stats.lines++;
    if (ESPEAK_STYLE.test(ipa)) {
      stats.espeakStyle++;
      continue;
    }
    if (!WORD.test(word)) {
      stats.notAWord++;
      continue;
    }
    if (seen.has(word)) {
      stats.duplicate++;
      continue;
    }
    seen.add(word);
    if (listed.has(word.toLowerCase())) {
      stats.espeakListed++;
      continue;
    }
    const phonemes = wiktionaryToEspeak(word, ipa);
    if (!phonemes) {
      stats.unconvertible++;
      continue;
    }
    entries.push({ word, phonemes });
  }
  return { entries, stats };
}

/** espeak's output for one word (`--ipa --tie=^`), as a lexicon entry would
 *  replace it: language switches and trailing hyphens removed. */
export function espeakWord(ipa: string): string {
  return ipa
    .replace(/\(\^?[a-z]{2,3}(-[a-z0-9-]+)?\)/gi, '')
    .replace(/\^?-(?=\s|$)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Entries that say something espeak does not (differing sounds or stress). */
export function keepDiffering(entries: Candidate[], espeak: Map<string, string>): Candidate[] {
  return entries.filter((e) => {
    const own = espeak.get(e.word);
    return own === undefined || espeakWord(own) !== e.phonemes;
  });
}

const utf8 = new TextEncoder();

/** Sort by the words' UTF-8 bytes (dictionary.ts compares bytes). */
export function compareWords(a: string, b: string): number {
  const x = utf8.encode(a);
  const y = utf8.encode(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return x.length - y.length;
}

export function serialize(entries: Candidate[]): string {
  return [...entries]
    .sort((a, b) => compareWords(a.word, b.word))
    .map((e) => `${e.word}\t${e.phonemes}\n`)
    .join('');
}
