# Pronunciation lexicon (local engine, German)

The local engine (Piper and Kokoro voices) gets its phonemes from espeak-ng.
espeak reads German by spelling rules plus a small hand-written list, so it
gets loanwords (Raid, Hype, Community), many compounds and some word stress
wrong, and it cannot transcribe "ur" before a consonant (Turm, kurz). The
lexicon gives the local engine Wiktionary's pronunciation for those words.

**Decided (user, 2026-12-07/08):** the lexicon is converted to espeak's
notation **at build time** and published as a separate download, not
converted at runtime from the original dictionary. Its data is CC BY-SA
(Wiktionary), and the plugin stays unlicensed. So the lexicon is never
bundled; it is downloaded on first use, like the voices.

## Pieces

| Where | What |
|---|---|
| `src/lexicon/sources.ts` | Pinned inputs: OLaPh 0.2.25 wheel from PyPI (its `de.txt`, Wiktionary IPA) and espeak-ng 1.52.0 `de_list`, each with a SHA-256. |
| `src/lexicon/convert.ts` | `wiktionaryToEspeak(word, ipa)`: Wiktionary IPA → espeak-ng `de` IPA with ties as `^`, or `null` if a sound cannot be said. |
| `src/lexicon/build.ts` | Entry selection, comparison with espeak, tombstones, sorting/serialization. |
| `src/lexicon/corrections.ts` | `LEFT_TO_ESPEAK`: source entries found wrong on review, each with its reason. |
| `src/lexicon/cli.ts`, `scripts/lexicon.mjs` | `pnpm lexicon [outDir]`: builds `de.tsv.gz` + `de.json` into `.cache/lexicon/out/` (downloads cached in `.cache/lexicon/`). |
| `src/shared/catalog.ts` | `LEXICONS` (URL, SHA-256, size, license) and `lexiconFor(espeakVoice)`. |
| `src/backend/local/install.ts` | `ensureLexicon`: downloads to `<dataDir>/lexicons/<version>.tsv.gz`. |
| `src/backend/local/lexicon.ts` | `Lexicon` (binary search over the file) and `lookupWord`. |
| `src/backend/local/phonemes.ts` | `clausePhonemes`: merges lexicon entries into espeak's reading of a clause. |
| `src/backend/local/worker.ts`, `engine.ts` | Load the lexicon for the voice's language; pass `pronunciations: false` through when the voice setting is off. |

## File format

Gzipped UTF-8, one `word<TAB>phonemes` line per word, sorted by the words'
UTF-8 bytes. Phonemes are espeak-ng IPA as `espeak-ng -v de --ipa --tie=^`
writes it. **Empty phonemes** are a tombstone: the word is left to espeak, and
the lookup stops there (see below). `de.json` beside it lists the sources, the
counts and the SHA-256.

## Build

1. Take the first entry of each word in OLaPh's `de.txt`. Skipped:
   - entries in espeak style (containing `ɾ`, `ɜ` or `ɑ`): these come from
     OLaPh's other source (the Neurlang dataset), not Wiktionary;
   - keys that are not one word of letters (inner `-`/`'` allowed), and
     single letters (espeak spells them);
   - words in espeak's `de_list` (function words with weak forms; Wiktionary
     has dialect forms for some, e.g. `ich ɪx`);
   - pronominal adverbs (`pronominalAdverbs()`: dabei, darauf, womit …):
     Wiktionary lists the emphatic first-syllable stress first;
   - `LEFT_TO_ESPEAK`.
2. Convert each entry (`convert.ts`). The conventions were derived by
   comparing espeak's output over all ~800k words, not taken from espeak's
   documentation:
   - **r**: `r` before a vowel, but `ɾ` after `t p k ɡ b d`; `ɾ` elsewhere.
     `ɐ` → `ɜ`, `ɐ̯` → `ɾ`.
   - **Ties**: `ts` is tied only where the spelling has z/tz, `pf` only at the
     start of a word.
   - **Vowels**: unstressed tense vowels are lengthened; `aː` → `ɑː`; `ʏ` → `y`;
     diphthongs become `a^ɪ a^ʊ ɔ^ø e^ɪ`; English `oʊ`/`ɔʊ̯` becomes `oː`.
     Non-syllabic `i̯ u̯` become `j w`.
   - **Syllabic consonants**: `n̩ l̩ m̩` → `ən əl əm` (final `m̩` is `ən`
     unless the word is spelled -em).
   - **-ig** (`standardIg`): final -ig/-igs/-igt/-igst and -igkeit are
     written as `ɪç`. Wiktionary often has the southern `ɪk`.
   - **Doubled consonants** are written once, but not before a tie
     (festzulegen keeps `tt^s`).
   - **Stress**: the mark goes directly before the vowel. Entries without a
     primary stress get one.
   - Symbols German espeak lacks are mapped (`æ`→`ɛ`, `χ`→`x`, `c`→`ç` …).
     Any other symbol outside the espeak set makes the entry unconvertible.
3. Run espeak (the same wasm build the plugin uses, 8 worker threads, about
   100 s) on every remaining word. Drop entries whose phonemes equal
   espeak's: about 43% are dropped.
4. Add **tombstones**. `lookupWord` tries the written form, then lowercase,
   then capitalized. Without a tombstone, a word left to espeak could fall
   through to a different word's entry ("Daten" → "daten", "aktiv" → the
   grammar term "Aktiv", "allen" → the name "Allen"). A tombstone is added
   only where such a fallthrough would happen.
5. Sort by UTF-8 bytes and gzip at level 9. The same inputs give a
   byte-identical file.

de-1 as built on 2026-12-08: 450,090 entries plus 11,934 tombstones,
3.0 MB gzipped.

## Runtime

- **Loading**: the worker parses the unzipped file once per path into one
  `Buffer` plus a `Uint32Array` of line offsets. That takes about 65 ms and
  about 46 MB RSS; a lookup takes about 2 µs.
- **`lookupWord(token)`**: strips surrounding punctuation, then tries the
  token as written, lowercase, and capitalized. The first hit wins, and an
  empty entry means "espeak". Tokens in capitals (abbreviations) and single
  letters are not looked up.
- **`clausePhonemes(clause, espeak, lookup)`**: espeak always reads the whole
  clause, so its sentence-level choices (weak forms, numbers) stay.
  - If every token is a plain word (letters, maybe in quotes or brackets,
    not in capitals) and espeak returns as many words as there are tokens,
    each listed word replaces espeak's word in place. It is fitted to the
    stress espeak gave that position (`atStress`): stressed means the entry
    as is; secondary means the entry is demoted; unstressed means espeak's
    weak form is kept.
  - Otherwise (numbers, abbreviations, a lone dash: tokens espeak reads as
    several words or none) the clause is read in pieces between the listed
    words.
- **Notation per voice**: Piper strips `^` (then `piperPhonemes` applies NFD);
  Kokoro gets the entry through `misakiIpa`.
- **Failure**: if the download fails, the engine logs one warning and speaks
  without the lexicon.
- **Setting**: the per-voice "Pronunciation dictionary" toggle
  (`pronunciations`, default on). It is shown only for local voices whose
  language has a lexicon (`hasLexicon`).

## Publishing a new version

1. `pnpm lexicon`. Check `de.json` (counts) and listen to a few sentences.
2. Create a new release tag in the lexicon repository
   (`fennsorenn/vspark_tts_lexicon`, e.g. `de-2`) with `de.tsv.gz` and
   `de.json`. Update the README there (entry count, list of changes: CC BY-SA
   requires the changes to be indicated).
3. Add or replace the entry in `LEXICONS` (`version`, `url`, `sha256`,
   `size`). A new `version` is a new file name, so installed plugins download
   it alongside the old one.

## Known limitations

- **Homographs**: one entry per spelling, whatever the sentence means.
  Graphen (graphene vs. plural of Graph), Montage, Hochzeit, Band and Sub get
  whatever the entry (or espeak) says. In a test of 10 such words in both
  meanings, 10 of 20 sentences fit. **Decided (user, 2026-12-08):** accepted
  as good enough for a lightweight solution; no hand-written overrides or
  context-based choice.
- **Secondary stress**: about 107k entries differ from espeak only in where
  the secondary stress falls (Wiktionary often has none). They are kept;
  whether to leave them to espeak is open.
- **`??` from espeak**: espeak-ng prints `??` for German `UR` ("ur" before a
  consonant: Turm, durch), a phoneme it has no IPA for. `fixEspeakIpa`
  (phonemes.ts) writes it as `ʊɾ`, for German voices only, in the worker and
  in the build's comparison. Checked on 300 affected words: every `??` was
  `UR`. Piper's Thorsten says `??` right as well: it was trained on espeak's
  output, `??` included (heard by the user, 2026-12-08). The fix is for
  voices that were not, such as Kokoro's Anna, and is harmless for Thorsten.
- **Review**: the curated list comes from reading the changes the lexicon
  makes to vspark's German help text (about 25k words, about 10% changed).
  Other text will surface other bad source entries. Add them to
  `LEFT_TO_ESPEAK` with a reason and rebuild.
