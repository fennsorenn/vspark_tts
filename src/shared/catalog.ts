/**
 * The local engine: what it downloads on first use. Everything here is pinned
 * (exact version / commit) and hash-checked; community voices (`community:`
 * voice ids) are not — the user names a Hugging Face repository themselves.
 *
 * Pure data, shared by the backend (downloads) and the editor (voice lists).
 */

/** An npm package the engine loads from the plugin's data folder. */
export interface EnginePackage {
  name: string;
  version: string;
  tarball: string;
  /** npm's `dist.integrity` (sha512, base64). */
  integrity: string;
  /** Approximate unpacked size in bytes (shown before downloading). */
  size: number;
  license: string;
}

export const ENGINE_PACKAGES: Record<'sherpa' | 'espeak', EnginePackage> = {
  sherpa: {
    name: 'sherpa-onnx',
    version: '2.0.3',
    tarball: 'https://registry.npmjs.org/sherpa-onnx/-/sherpa-onnx-2.0.3.tgz',
    integrity:
      'sha512-Tt3XNk58RwSleBw5oX5SOqsuT04uQcOb2OxpxynjJE0oRGpUUjLlIegRygJVhnsLtGRKpEtkacsOnNrjj5txyA==',
    size: 15_917_475,
    license: 'Apache-2.0',
  },
  // Turns text into phonemes for Piper voices (and Kokoro outside English).
  espeak: {
    name: 'espeak-ng',
    version: '1.0.2',
    tarball: 'https://registry.npmjs.org/espeak-ng/-/espeak-ng-1.0.2.tgz',
    integrity:
      'sha512-Xe4YC7d/+O06zYpsqrJ3LpbETdL/IO8JrnAmWcQEMoRFmMLWU+2y2HnpEkOCnqZfb40MBDVyP4ppfusKdWbPcQ==',
    size: 18_701_795,
    license: 'GPL-3.0-or-later',
  },
};

/**
 * The native engine: onnxruntime-node (CPU everywhere; DirectML is in the
 * package on Windows). Only this platform's `bin/` folder is unpacked (the
 * package holds every platform's, ~300 MB). `size` is the download.
 */
export const ORT_PACKAGES: Record<'node' | 'common', EnginePackage> = {
  node: {
    name: 'onnxruntime-node',
    version: '1.31.1',
    tarball: 'https://registry.npmjs.org/onnxruntime-node/-/onnxruntime-node-1.31.1.tgz',
    integrity:
      'sha512-ijnSghbDHVWaQ2nDPmVccPlCHI8kH1Mx1aJ4a/qzRP16bBcVs4E3EqZQKZCkhWnbqN1tuQWxagimFtDpbPYYQw==',
    size: 115_391_311,
    license: 'MIT',
  },
  common: {
    name: 'onnxruntime-common',
    version: '1.31.1',
    tarball: 'https://registry.npmjs.org/onnxruntime-common/-/onnxruntime-common-1.31.1.tgz',
    integrity:
      'sha512-F+nnYNiQtmNJ95V6R/isBJqiVpdANCrsMEg1OaF+Bkbl3GAtzWLR7Ng17Ld0QtYtYJyotOHPJzOQn1Y6PLZjpg==',
    size: 72_322,
    license: 'MIT',
  },
};

/**
 * The CUDA execution provider for Linux x64. It is not in the npm package:
 * onnxruntime-node's install script takes it from this NuGet package (same
 * version). `integrity` is NuGet's own package hash (SHA-512). It loads the
 * system's CUDA **13** runtime and cuDNN 9 (`requires`), which are not
 * downloaded.
 */
export const ORT_CUDA = {
  url: 'https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime.gpu.linux/1.31.1/microsoft.ml.onnxruntime.gpu.linux.1.31.1.nupkg',
  integrity: 'sha512-iB4gKnPUwfeJN01l5Yeuz40Uy1IM/8v1pj/DTrvslbqYNsMEBhw4Mp8LcJgDAGo7zkLlkSFqgJCV9zWXkMgdjQ==',
  size: 244_926_281,
  /** Archive entry → file name next to libonnxruntime. */
  files: {
    'runtimes/linux-x64/native/libonnxruntime_providers_cuda.so': 'libonnxruntime_providers_cuda.so',
    'runtimes/linux-x64/native/libonnxruntime_providers_shared.so': 'libonnxruntime_providers_shared.so',
  } as Record<string, string>,
  requires: ['libcuda.so.1', 'libcudart.so.13', 'libcublas.so.13', 'libcublasLt.so.13', 'libcurand.so.10', 'libcudnn.so.9'],
  license: 'MIT',
};

/** One file of a voice model. */
export interface ModelFile {
  /** Name in the model's folder. */
  name: string;
  url: string;
  sha256: string;
  size: number;
}

export interface ModelDef {
  /** Folder name under the data folder's `models/`. */
  id: string;
  engine: 'piper' | 'kokoro';
  files: ModelFile[];
  /** A full-precision model for the GPU (int8 runs slowly there), fetched
   *  only when the voice runs on the GPU. */
  gpuModel?: ModelFile;
  license: string;
}

export interface LocalVoice {
  /** Stored in settings, e.g. `piper-de_DE-thorsten-medium` (no `:` or `.`:
   *  it is part of its label's i18n key `option.localVoice.<id>`). */
  id: string;
  /** Shown in voice lists (not translated: names of voices). */
  label: string;
  model: string;
  /** Speaker id within the model. */
  sid: number;
  /** espeak-ng voice for phonemes; absent = the model's lexicon (Kokoro English). */
  espeak?: string;
  /** Kokoro lexicon file (English voices). */
  lexicon?: string;
}

const KOKORO_REV = '57adb37fc0e8d4bd430cfc1b8f8c2294945b9af2';
const kokoroUrl = (name: string) =>
  `https://huggingface.co/csukuangfj/kokoro-int8-multi-lang-v1_0/resolve/${KOKORO_REV}/${name}`;

/** A Piper voice as converted for sherpa-onnx (the original `.onnx` lacks the
 *  metadata sherpa-onnx needs) — `csukuangfj/vits-piper-<name>` at `rev`. */
function piper(
  name: string,
  rev: string,
  onnx: [sha256: string, size: number],
  tokens: [sha256: string, size: number]
): ModelDef {
  const url = (file: string) => `https://huggingface.co/csukuangfj/vits-piper-${name}/resolve/${rev}/${file}`;
  return {
    id: `piper-${name}`,
    engine: 'piper',
    license: 'see the voice card at huggingface.co/rhasspy/piper-voices',
    files: [
      { name: 'model.onnx', url: url(`${name}.onnx`), sha256: onnx[0], size: onnx[1] },
      { name: 'tokens.txt', url: url('tokens.txt'), sha256: tokens[0], size: tokens[1] },
    ],
  };
}

export const MODELS: ModelDef[] = [
  piper('de_DE-thorsten-medium', 'da8bed7888b27d17e1aa8fbd53e6703ab939583a',
    ['1c305abe13dda2f50a9783da3e7645396833cdf2d09f24fa9a823c91293d65a6', 63_201_421],
    ['2619c1a9de1bcf928162f40c583caf39368cfd6b2340c7bcad51dc634411ec36', 907]),
  piper('de_DE-kerstin-low', '7bc6590b34162daac7af36a49817c5ac9799eced',
    ['c68bd25ba1cf1a0e92844a72615a5739b94eb176220dd4b229e05a2187c65789', 63_104_653],
    ['42d1a69ed2b91a51928a711aa228ed9f3dc021c6d359a3e9c4f37eb1d20f80bd', 763]),
  piper('de_DE-thorsten_emotional-medium', '38681150803d0ade0cdcd0d7e36876f047772fa8',
    ['f8b4cdda9488c19f17700e61dce9ff01f765693ae63accb1b2ca7fb602d201fe', 76_746_032],
    ['87c8ef66eae5473ed0cc0366b3964c736ca6c5f676c979522ea31234e47430b9', 921]),
  piper('en_US-lessac-medium', '83f7470750b36549037551ef7007fa3b4b8697e0',
    ['ea793a648ce0370665f99fbf891eae3b3a973565c72b08534bb5b2c04e8f2332', 63_201_425],
    ['87c8ef66eae5473ed0cc0366b3964c736ca6c5f676c979522ea31234e47430b9', 921]),
  piper('en_US-amy-medium', '79936839cc9409b1a752a45c629fe21639e1c1b2',
    ['fbaa8e36d8f26fe6f3ebb65cab461e629d8b37a5b7c5fb78fb64317db73e1c25', 63_201_425],
    ['87c8ef66eae5473ed0cc0366b3964c736ca6c5f676c979522ea31234e47430b9', 921]),
  piper('en_GB-alba-medium', '7e469a54c7a4f5bd191cae788e197266e2c9c5ac',
    ['c904d007a8047ab13628b021351b983d0a2627c0d7a81c64a6fe9ad661adb1cf', 63_201_430],
    ['87c8ef66eae5473ed0cc0366b3964c736ca6c5f676c979522ea31234e47430b9', 921]),
  {
    id: 'kokoro-v1_0',
    engine: 'kokoro',
    license: 'Apache-2.0 (Kokoro-82M)',
    files: [
      { name: 'model.onnx', url: kokoroUrl('model.int8.onnx'), sha256: '75635ea3b85a32d00094dcdd61a258aba87c160f7c264c304a7b3ae9d734195e', size: 114_202_993 },
      { name: 'voices.bin', url: kokoroUrl('voices.bin'), sha256: '1c5a5b983d3d50d8586d437a51f3faa2da7919ce76a013c081e65671a3447c29', size: 28_200_960 },
      { name: 'tokens.txt', url: kokoroUrl('tokens.txt'), sha256: '6ebb6bb288f20f3ae8d004d3c2ca27697da27c037d75e81a60e2a6a663f95425', size: 687 },
      { name: 'lexicon-us-en.txt', url: kokoroUrl('lexicon-us-en.txt'), sha256: '7daaab53a181be9885b853a8582bf1838186317e5dadacbcef9c426d6fa0da14', size: 5_956_885 },
      { name: 'lexicon-gb-en.txt', url: kokoroUrl('lexicon-gb-en.txt'), sha256: 'c4cbb37316f62210dff52718a7afcaae24f50c032cc75ab47ae67b831d1049e7', size: 6_366_635 },
    ],
    // Same voices.bin / tokens / lexicons as the int8 conversion.
    gpuModel: {
      name: 'model.fp32.onnx',
      url: 'https://huggingface.co/csukuangfj/kokoro-multi-lang-v1_0/resolve/f7b96bb6bef5c5da4d3aa4f4e0498fbbf62dc78b/model.onnx',
      sha256: 'b40f62b166ac8164b0627ef48a0b358eda0985e272fb03ef5252e7206305da11',
      size: 325_560_556,
    },
  },
];

/** Kokoro v1.0 speakers, in the model's speaker-id order. */
const KOKORO_SPEAKERS =
  'af_alloy,af_aoede,af_bella,af_heart,af_jessica,af_kore,af_nicole,af_nova,af_river,af_sarah,af_sky,am_adam,am_echo,am_eric,am_fenrir,am_liam,am_michael,am_onyx,am_puck,am_santa,bf_alice,bf_emma,bf_isabella,bf_lily,bm_daniel,bm_fable,bm_george,bm_lewis,ef_dora,em_alex,ff_siwis,hf_alpha,hf_beta,hm_omega,hm_psi,if_sara,im_nicola,jf_alpha,jf_gongitsune,jf_nezumi,jf_tebukuro,jm_kumo,pf_dora,pm_alex,pm_santa,zf_xiaobei,zf_xiaoni,zf_xiaoxiao,zf_xiaoyi,zm_yunjian,zm_yunxi,zm_yunxia,zm_yunyang,em_santa'.split(
    ','
  );

/** Kokoro's language letter → how its text becomes phonemes. Japanese and
 *  Chinese voices are left out (sherpa-onnx 2.x has no phonemizer for them
 *  that runs here). */
const KOKORO_LANG: Record<string, { label: string; lexicon?: string; espeak?: string }> = {
  a: { label: 'English (US)', lexicon: 'lexicon-us-en.txt' },
  b: { label: 'English (UK)', lexicon: 'lexicon-gb-en.txt' },
  e: { label: 'Español', espeak: 'es' },
  f: { label: 'Français', espeak: 'fr-fr' },
  h: { label: 'हिन्दी', espeak: 'hi' },
  i: { label: 'Italiano', espeak: 'it' },
  p: { label: 'Português (BR)', espeak: 'pt-br' },
};

const pretty = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const LOCAL_VOICES: LocalVoice[] = [
  { id: 'piper-de_DE-thorsten-medium', label: 'Piper · Deutsch · Thorsten', model: 'piper-de_DE-thorsten-medium', sid: 0, espeak: 'de' },
  { id: 'piper-de_DE-kerstin-low', label: 'Piper · Deutsch · Kerstin', model: 'piper-de_DE-kerstin-low', sid: 0, espeak: 'de' },
  ...['amused', 'angry', 'disgusted', 'drunk', 'neutral', 'sleepy', 'surprised', 'whisper'].map(
    (emotion, sid): LocalVoice => ({
      id: `piper-de_DE-thorsten_emotional-medium-${emotion}`,
      label: `Piper · Deutsch · Thorsten (${emotion})`,
      model: 'piper-de_DE-thorsten_emotional-medium',
      sid,
      espeak: 'de',
    })
  ),
  { id: 'piper-en_US-lessac-medium', label: 'Piper · English (US) · Lessac', model: 'piper-en_US-lessac-medium', sid: 0, espeak: 'en-us' },
  { id: 'piper-en_US-amy-medium', label: 'Piper · English (US) · Amy', model: 'piper-en_US-amy-medium', sid: 0, espeak: 'en-us' },
  { id: 'piper-en_GB-alba-medium', label: 'Piper · English (UK) · Alba', model: 'piper-en_GB-alba-medium', sid: 0, espeak: 'en-gb-x-rp' },
  ...KOKORO_SPEAKERS.flatMap((name, sid): LocalVoice[] => {
    const lang = KOKORO_LANG[name[0]!];
    if (!lang) return [];
    return [
      {
        id: `kokoro-${name}`,
        label: `Kokoro · ${lang.label} · ${pretty(name.slice(3))}`,
        model: 'kokoro-v1_0',
        sid,
        ...(lang.lexicon ? { lexicon: lang.lexicon } : { espeak: lang.espeak }),
      },
    ];
  }),
];

export const DEFAULT_LOCAL_VOICE = 'piper-de_DE-thorsten-medium';

/** Prefix of a community voice id: `community:<owner>/<repo>[#<speaker id>]`. */
export const COMMUNITY_PREFIX = 'community:';

export const localVoice = (id: string): LocalVoice | undefined =>
  LOCAL_VOICES.find((v) => v.id === id);
export const modelDef = (id: string): ModelDef | undefined => MODELS.find((m) => m.id === id);

/** Bytes to download for a catalog voice (model files; the engine comes on top). */
export const voiceDownloadSize = (voiceId: string): number => {
  const v = localVoice(voiceId);
  const m = v ? modelDef(v.model) : undefined;
  return m ? m.files.reduce((n, f) => n + f.size, 0) : 0;
};

/** Parse a community voice id; undefined when it is not one. */
export function parseCommunityVoice(
  id: string
): { repo: string; sid: number; espeak?: string } | undefined {
  if (!id.startsWith(COMMUNITY_PREFIX)) return undefined;
  const m = /^([\w.-]+\/[\w.-]+)(?:#(\d+))?(?:@([\w-]+))?$/.exec(id.slice(COMMUNITY_PREFIX.length).trim());
  if (!m) return undefined;
  return { repo: m[1]!, sid: m[2] ? Number(m[2]) : 0, ...(m[3] ? { espeak: m[3] } : {}) };
}
