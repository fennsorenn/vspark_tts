# Audio effects and the audio worker

Effects on generated speech (pitch, robot, ring modulation, compressor,
low-pass, radio, reverb) and the mixing of several pieces into one WAV
(advanced mode, see [advanced-mode.md](advanced-mode.md)). All processing is
mono Float32 at `RATE` = 24 kHz and runs in a worker thread.

**Decided (user, 2026-12-08):** pitch shift keeps the tempo; robot offers all
three variants (fixed / follow / snap) plus ring modulation; vocoder balancing
defaults to a light 0.5; a compressor effect is wanted.

## Pieces

| Where | What |
|---|---|
| `src/shared/effects.ts` | `Effects` type, `EFFECT_FIELDS`, `NO_EFFECTS`, `asEffects` (raw settings → clamped values), `hasEffects`, `EFFECT_FORM` (form fields, part of each single-voice form). |
| `src/backend/audio/dsp.ts` | The DSP functions (below). Pure. |
| `src/backend/audio/render.ts` | `render(job)`: pieces `{wav, effects, volume, gapMs}` → read WAV → resample to 24 kHz → optional `levelMatch` → `applyEffects` → volume → `join` → WAV. Pure; tests call it directly. `RenderError('not_wav')` for non-WAV input. |
| `src/backend/audio/worker.ts` | `worker_threads` entry; built to `dist/audio-worker.mjs` (entry `audio-worker` in `scripts/build.mjs`). |
| `src/backend/audio/mixer.ts` | `AudioMixer`: starts the worker lazily, stops it after 60 s idle, 60 s job timeout (then disposes the worker), transfers the WAV buffers. `inline: true` renders on the calling thread (tests). |

## Effects (`dsp.ts`)

`applyEffects` order: pitch → robot → ring → compress → lowpass → radio →
reverb. Each stage is wrapped in `keepLevel` so the effect does not change
loudness.

- `pitchShift`: WSOLA time stretch + resample (tempo kept).
- Robot = `vocoder` (22-band channel vocoder, PolyBLEP saw carrier, hiss in
  the top bands). Carrier pitch: `fixed` → `robotHz`; `follow` / `snap` →
  `pitchTrack` (YIN at half rate, median, hold; snap rounds to semitones;
  `robotShift` moves it). `robotBalance` (0..1) pulls each band's output
  toward a speech-like spectral reference — needed because the Thorsten and
  Kokoro voices are dark recordings (~80 % of energy below 300 Hz) and sound
  muddy through a plain vocoder.
- `ringMod`, `compress` (look-ahead RMS), `lowpass` (two biquads), `radio`,
  `reverb` (Freeverb).
- Utilities: `readWav`, `resample` (windowed sinc), `levelMatch` (−20 dBFS RMS
  over sounding blocks), `keepLevel`, `limit` (look-ahead peak limiter),
  `join` (short fades, gaps, then limiter).

## Use from the service

- Basic mode: effects only when `hasEffects`; no level matching (the voice
  keeps its own level, volume is the player's). Compressed (non-WAV) provider
  audio → effects skipped, warned once.
- Advanced mode: level matching on, per-piece volume baked in.
- The TEST command (`src/backend/index.ts`) renders one voice with its effects.

## Adding an effect

1. Add the field to `Effects`, `EFFECT_FIELDS`, `NO_EFFECTS`, `asEffects`,
   `hasEffects` and `EFFECT_FORM` (`src/shared/effects.ts`).
2. Implement it in `dsp.ts` and add it to `applyEffects` (wrapped in
   `keepLevel`).
3. Tag key and bare-flag default in `src/shared/tags.ts` (`KEYS`, `BARE`).
4. Locales en/de (`field.*`, `hint.*`), help section `{#effects}` en/de.
   The speak node gets the port automatically from `VOICE_FIELDS`.
5. Tests in `test/dsp.test.ts`.
