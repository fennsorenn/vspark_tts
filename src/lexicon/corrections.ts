/**
 * Words whose entry in the source is wrong or a rarer variant, left to espeak
 * (found by reading the changes the lexicon makes to vspark's German help
 * text, 2026-12-08). Each says why.
 */
export const LEFT_TO_ESPEAK: Record<string, string> = {
  fast: 'listed as faːst; "almost" is fast',
  Farbe: 'listed with a long a (faːɐ̯bə); standard ˈfaʁbə',
  Höhe: 'listed with the h spoken (ˈhøːhə); standard ˈhøːə',
  Höhen: 'as Höhe',
  raten: 'listed as English-like ˈʁɛɪ̯tn̩; the verb is ˈʁaːtn̩',
  egal: 'listed stressed on the first syllable; standard eˈɡaːl',
  Kopie: 'listed in its Austrian form (ˈkoːpi̯ə); standard koˈpiː',
  Graphen: 'listed as graphene (ɡʁaˈfeːn), not the plural of Graph',
  Plugin: 'listed as plakˈʔɪn',
  Plugins: 'as Plugin',
  Start: 'listed with st; ʃtaʁt is the common German form',
  Standard: 'listed with st; ˈʃtandaʁt is the common German form',
  Status: 'listed with st; ˈʃtaːtʊs is the common German form',
  Stil: 'listed with st; ʃtiːl is the common German form',
  Stile: 'as Stil',
};
