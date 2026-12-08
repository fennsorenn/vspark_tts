# vspark Text to Speech

A [vspark](https://github.com/fennsorenn/vspark) plugin (id `tts`) that speaks
text in the project's viewers — chat messages, alerts, anything a logic graph
produces. User documentation: [help/en/index.md](help/en/index.md).

Requires vspark **0.18.0** (plugin API 2, SDK 0.2.4: `ctx.media`, `api_key`
accounts, composite extensions, field controls, the `records` field and step
input `escape`).

## What it adds

| Kind | Id | |
|---|---|---|
| Logic node | `tts_speak` | speak `text` (all voice settings are inputs, incl. `mode` per message) |
| Logic node | `tts_control` | skip / clear / stop a channel |
| Logic node | `tts_alert` | the alert section's node (wired to the alert's `show_sequencer`) |
| Action step | `tts_speak`, `tts_control` | `sinkStep`s over the nodes |
| Presets | `tts_chat_command`, `tts_skip_command` | `!tts <text>`, `!skiptts` (mods) |
| Alert section | `tts_alert` | composite extension on the built-in alert |
| Accounts | `tts:openai`, `tts:elevenlabs` | `api_key` providers |

Every voice can take effects (pitch, robot/vocoder, ring modulation,
compressor, low-pass, radio, reverb), rendered in a worker thread
(`audio-worker.mjs`). Advanced mode switches between a list of named voices
by tags in the text (`[robot speed=1.3]`). See
[dev-notes/modules/audio.md](dev-notes/modules/audio.md) and
[dev-notes/modules/advanced-mode.md](dev-notes/modules/advanced-mode.md).

## Providers

- **OpenAI-compatible** `POST <base>/audio/speech` (`response_format: wav`) —
  OpenAI, Kokoro-FastAPI, Speaches, LocalAI, … Account: base URL, optional key,
  model, default voice. Non-WAV answers are played as-is with an estimated
  length.
- **ElevenLabs** `POST /v1/text-to-speech/<voice>?output_format=pcm_24000`,
  wrapped as WAV.
- **Local**: Piper and Kokoro voices in a child process of the server, on one of two
  engines ([src/backend/local/](src/backend/local/)). Nothing is bundled: on
  first use the engine, `espeak-ng` for phoneme voices (GPL-3.0, downloaded
  separately at run time) and the chosen voice are downloaded into
  `ctx.dataDir`, pinned and hash-checked
  ([src/shared/catalog.ts](src/shared/catalog.ts)).
  - **Native** (default): `onnxruntime-node` 1.31.1 — only this platform's
    `bin/` folder is unpacked (115 MB download, ~48 MB on disk). GPU through
    CUDA on Linux x64 (the CUDA provider comes from onnxruntime's NuGet
    package `Microsoft.ML.OnnxRuntime.Gpu.Linux`, as its own installer does:
    245 MB download, 284 MB on disk; it needs the system's **CUDA 13**
    runtime and **cuDNN 9**) or DirectML on Windows (in the npm package);
    otherwise the CPU with up to 4 threads. The input handling is ours
    ([ortfront.ts](src/backend/local/ortfront.ts)), ported from sherpa-onnx
    2.0.3 so both engines produce the same speech. Kokoro on the GPU uses the
    fp32 model (`csukuangfj/kokoro-multi-lang-v1_0`, 326 MB, fetched only
    then): the int8 model is slower on CUDA than on the CPU.
  - **WebAssembly**: sherpa-onnx 2.x, one thread — when `accel` is `wasm`, or
    when onnxruntime cannot be installed or loaded (then installed on demand).

  Piper voices come from the sherpa-onnx conversions (`csukuangfj/vits-piper-*`,
  which carry the metadata both engines read); Kokoro v1.0 int8. German
  Kokoro ("Anna"): the Software Mansion fine-tune as exported by
  `ovas10/kokoro-82m-german-onnx` (uint8 on the CPU, fp32 on the GPU) with
  Kokoro v1.0's `tokens.txt`; it has no sherpa-onnx metadata, so it is
  `nativeOnly` (never sent to wasm) and reads espeak's IPA in Kokoro's own
  notation (`phonemes: 'misaki'`: `--tie=^`, tied pairs → one symbol, as
  misaki's espeak fallback writes them). Text → phonemes through espeak-ng
  per clause; Kokoro English uses its lexicons. German voices also take
  words from a pronunciation lexicon (Wiktionary via OLaPh, in espeak's
  notation, 3 MB, CC BY-SA — downloaded from its own repository, never
  bundled): espeak reads each clause, listed words are swapped in at the
  stress it gives them (`src/lexicon/`, `src/backend/local/lexicon.ts`).
  Community voices: any Hugging Face repo in sherpa-onnx layout
  (`community:<owner>/<repo>[#sid][@espeak-lang]`), not pinned.

Measured (16-core x64, RTX 3090; seconds of compute per second of speech,
espeak included; Piper ≈ 0.06 of it is espeak):

| | Piper (de, thorsten) | Kokoro (en, lexicon) | Kokoro (fr, espeak) |
|---|---|---|---|
| WebAssembly (1 thread) | 0.27 | 2.0 | 1.9 |
| Native CPU (4 threads) | 0.08 | 0.21 | 0.25 |
| Native GPU, CUDA (fp32 Kokoro) | 0.10 | 0.06 | 0.11 |

`accel` (`config.json` → `plugins.config.tts.accel`, [accel.ts](src/backend/local/accel.ts)):
`auto` (default: GPU for catalog Kokoro voices — the ones with an fp32
model — when the GPU libraries are found, else CPU; Piper and community
voices on the CPU, where Piper and int8 models are faster), `gpu` (GPU for every voice), `cpu`,
`wasm`. Each falls back down the list (GPU → CPU → wasm) when a backend does
not load; the server log says why.

The engine runs in a child process (`child_process.fork` of
`dist/local-engine.mjs`, IPC with `serialization: 'advanced'` so the samples
travel as typed arrays), not a worker thread: stopping a thread while
onnxruntime runs aborts the whole process, and native code can crash. A crash
ends only the child — the current message fails (the queue and alerts move
on), the log says so, and the next message starts a new child. A timeout,
the idle timer and plugin unload stop it (SIGTERM, SIGKILL after 2 s); the
child kills itself when the server goes away (IPC disconnect).

## Queue

Per project and channel ([src/backend/queue.ts](src/backend/queue.ts)): modes
`queue` / `overlap` / `interrupt` / `interrupt_clear`; utterances are generated
on submit (ahead of their turn); "finished" is the audio's length after it was
sent (viewers report nothing back). Config (`config.json` → `plugins.config.tts`):
`maxQueue` (default 20 waiting per channel), `maxChars` (default 500),
`accel` (above).

## Alert protocol

The alert's `seq` node sends `prepare {instance, item}`; `tts_alert` renders
its template over `item.data` + `message` (`item.text`) with
`sdk.text.render`, answers `claim` synchronously, generates the speech held,
sends `ready`, speaks on `started`, stops on `stop`, and sends `done` when the
speech ended (also on failure, so the alert never waits for a broken voice).

## Develop

```bash
pnpm install
pnpm lint && pnpm test
pnpm dev     # watch build into dist/ — add dist/ to vspark's config.json "plugins.dev"
pnpm package # release/tts-<version>.zip + registry entry
pnpm lexicon # .cache/lexicon/out/de.tsv.gz: the German pronunciation lexicon
```

The lexicon is built from pinned sources (`src/lexicon/sources.ts`) and
published as a release of `vspark_tts_lexicon`, not with the plugin: it is
CC BY-SA. After a rebuild, update `LEXICONS` in `src/shared/catalog.ts`
(version, URL, `sha256`, size).

Typings: `@vspark/plugin-sdk` `^0.2.2` from npm, with the 0.2.3 / 0.2.4
additions declared in `src/sdk-next.d.ts` until 0.2.4 is published.
