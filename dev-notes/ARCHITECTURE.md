# Architecture

vspark Text to Speech plugin (id `tts`). It speaks text in a project's viewers
from logic nodes, Action steps and the alert section. The user-facing overview
(providers, local engine, queue, alert protocol, develop commands) is in
[README.md](../README.md); this file is the map of the code, with details in
`modules/`.

Note: this file was created on 2026-12-08 together with the advanced-mode /
effects notes. Modules other than the ones with their own module file are
summarized from README.md and the source tree only; their entries are minimal.

## Modules

| Module | Where | Status | Notes |
|---|---|---|---|
| Shared definitions | `src/shared/` | implemented | Ids, options, catalog, voice settings form (`settings.ts`), node/step/preset definitions (`index.ts`), alert section (`alert.ts`). |
| Speech service | `src/backend/service.ts` | implemented | Settings → provider call → (effects / advanced mix) → queue. |
| Queue | `src/backend/queue.ts` | implemented | Per project and channel; modes queue / overlap / interrupt / interrupt_clear. See README. |
| Logic nodes | `src/backend/nodes.ts` | implemented | `tts_speak`, `tts_control`, `tts_alert`; speak node's inputs are `VOICE_FIELDS`. |
| Providers | `src/backend/providers/` | implemented | OpenAI-compatible, ElevenLabs. |
| Local engine | `src/backend/local/` | implemented | Piper / Kokoro in a child process (native onnxruntime or wasm). See README. |
| Pronunciation lexicon | `src/lexicon/`, `src/backend/local/lexicon.ts` | implemented | [modules/lexicon.md](modules/lexicon.md) |
| Audio effects (DSP + audio worker) | `src/shared/effects.ts`, `src/backend/audio/` | implemented | [modules/audio.md](modules/audio.md) |
| Advanced mode (voice list + tags) | `src/shared/tags.ts`, `src/shared/settings.ts`, `src/backend/service.ts` | implemented | [modules/advanced-mode.md](modules/advanced-mode.md) |

## How it fits together

1. A speak request (node input, Action step, alert template) carries the voice
   settings (`VOICE_FIELDS`, `src/shared/settings.ts`).
2. `SpeechService.speak()` queues it; generation runs on submit through
   `render()`: basic mode synthesizes one voice and applies its effects;
   advanced mode parses tags, synthesizes each segment and mixes them.
3. Effects and mixing run in a `worker_threads` worker (`dist/audio-worker.mjs`)
   so the vspark server's event loop stays free; the local engine runs in a
   separate child process.
4. The finished audio goes to viewers through `ctx.media`.

## Key decisions

- **Decided (user, 2026-12-07):** the plugin stays unlicensed; only permissive
  third-party code is bundled, copyleft data / GPL tools are run-time
  downloads (see CLAUDE.md).
- **Decided (user, 2026-12-07/08):** the lexicon is converted at build time and
  downloaded separately (see [modules/lexicon.md](modules/lexicon.md)).
- **Decided (user, 2026-12-08):** advanced mode — tag syntax `[name key=value]`,
  voice list configured per step, viewer tags opt-in (off by default). Effects:
  pitch shift keeps tempo; robot variants fixed / follow / snap plus ring
  modulation; light vocoder balancing (0.5) by default; a compressor effect.
  Effects are expected to be used mostly per voice; tags are a nice-to-have.
  Details in [modules/advanced-mode.md](modules/advanced-mode.md) and
  [modules/audio.md](modules/audio.md).

## Host requirements

`plugin.json` requires vspark `>=0.18.0` (SDK 0.2.4: records form control and
step input `escape`). `package.json` still depends on `@vspark/plugin-sdk`
`^0.2.2`; `src/sdk-next.d.ts` declares the 0.2.3 / 0.2.4 additions until the
dependency moves to `^0.2.4` (then delete it and the `RECORDS` cast in
`src/shared/settings.ts`).
