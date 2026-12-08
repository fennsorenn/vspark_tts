/** What the German lexicon is built from (cli.ts), pinned. */
export const LEXICON_SOURCES = {
  /** OLaPh (MIT code; its lexicons derive from Wiktionary, CC BY-SA). */
  olaph: {
    version: '0.2.25',
    file: 'olaph-0.2.25-py3-none-any.whl',
    url: 'https://files.pythonhosted.org/packages/fe/8f/00437ac1a69263f31bda89f3754fbdf7a646cf8d62749a5109660ba3c4e7/olaph-0.2.25-py3-none-any.whl',
    sha256: 'c8ac8f9e56a529b1cbb4192d8d45365f869c2d8b532f518e080f6e3def5b4807',
    entry: 'olaph/dictionaries/de/de.txt',
    homepage: 'https://github.com/iisys-hof/olaph',
  },
  /** espeak-ng's hand-written German list: only its words are read, to
   *  leave them to espeak. */
  deList: {
    version: '1.52.0',
    url: 'https://raw.githubusercontent.com/espeak-ng/espeak-ng/1.52.0/dictsource/de_list',
    sha256: 'fb01f4837d4022ec290bc471b3ad5c4de152f1c47ed00ac7e245738c545665e0',
  },
} as const;
