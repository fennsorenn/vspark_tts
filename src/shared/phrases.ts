/** The sentence the test button speaks, by language (a voice's own
 *  language, or the editor's for voices whose language is not known). */
export const TEST_PHRASES: Record<string, string> = {
  en: 'Hello! This is how I sound when I read your chat.',
  de: 'Hallo! So klinge ich, wenn ich euren Chat vorlese.',
  es: '¡Hola! Así sueno cuando leo vuestro chat.',
  fr: 'Bonjour ! Voici ma voix quand je lis votre chat.',
  it: 'Ciao! Ecco come suono quando leggo la vostra chat.',
  pt: 'Olá! É assim que eu soo quando leio o seu chat.',
  hi: 'नमस्ते! यह मेरी आवाज़ है।',
};

/** The test sentence for a language code (`de`, `en-us`, `pt-br` …);
 *  English when there is none. */
export function testPhrase(lang: string | undefined): string {
  const base = (lang ?? '').toLowerCase().split(/[-_]/)[0] ?? '';
  return TEST_PHRASES[base] ?? TEST_PHRASES.en!;
}
