# vspark Text to Speech

A [vspark](https://github.com/fennsorenn/vspark) plugin (id `tts`) that speaks
text in the project's viewers — chat messages, alerts, anything a logic graph
produces. User documentation: [help/en/index.md](help/en/index.md).

Requires vspark **0.17.0** (plugin API 2, SDK 0.2.2: `ctx.media`, `api_key`
accounts, composite extensions).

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

## Providers

- **OpenAI-compatible** `POST <base>/audio/speech` (`response_format: wav`) —
  OpenAI, Kokoro-FastAPI, Speaches, LocalAI, … Account: base URL, optional key,
  model, default voice. Non-WAV answers are played as-is with an estimated
  length.
- **ElevenLabs** `POST /v1/text-to-speech/<voice>?output_format=pcm_24000`,
  wrapped as WAV.
- **Local**: sherpa-onnx 2.x (WebAssembly) in a worker thread. Nothing is
  bundled: on first use the engine (`sherpa-onnx`, and `espeak-ng` for phoneme
  voices — GPL-3.0, downloaded separately at run time) and the chosen voice
  are downloaded into `ctx.dataDir`, pinned and hash-checked
  ([src/shared/catalog.ts](src/shared/catalog.ts)). Piper voices come from the
  sherpa-onnx conversions (`csukuangfj/vits-piper-*`, which carry the metadata
  sherpa-onnx needs); Kokoro v1.0 int8. Text → phonemes through espeak-ng per
  clause (sherpa-onnx 2.x has no built-in espeak); Kokoro English uses its
  lexicons. Community voices: any Hugging Face repo in sherpa-onnx layout
  (`community:<owner>/<repo>[#sid][@espeak-lang]`), not pinned.

Measured on a 16-core x64 CPU (one wasm thread): Piper ≈ 0.3 s per second of
speech; Kokoro ≈ 2–3 s per second.

## Queue

Per project and channel ([src/backend/queue.ts](src/backend/queue.ts)): modes
`queue` / `overlap` / `interrupt` / `interrupt_clear`; utterances are generated
on submit (ahead of their turn); "finished" is the audio's length after it was
sent (viewers report nothing back). Config (`config.json` → `plugins.config.tts`):
`maxQueue` (default 20 waiting per channel), `maxChars` (default 500).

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
```

`@vspark/plugin-sdk` is linked from a local vspark checkout
(`link:../vspark-tts/packages/plugin-sdk`) until SDK 0.2.2 is published; then
switch it to `^0.2.2` (CI needs the published package).
