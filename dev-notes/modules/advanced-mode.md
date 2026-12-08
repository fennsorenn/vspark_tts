# Advanced mode: voice list and tags

With `advanced` on, a step has a list of named voices (each with its own
provider, voice, speed, volume and effects) and the text switches between
them with tags. Audio processing is in [audio.md](audio.md).

**Decided (user, 2026-12-08):** tag syntax `[name key=value flag]`; the voice
list is configured per step (records form control); viewer tags are an opt-in
toggle, off by default. Effects are expected to be used mostly per voice;
tags are a nice-to-have.

## Settings and form (`src/shared/settings.ts`)

- `VOICE_FIELDS` includes `advanced`, `voices`, `viewerTags` and the effect
  fields. The speak node gets an input port for each (`voices` is `Any`).
- `VOICE_FORM`: `advanced` toggle; `voices` records field (entry = `name` +
  the single-voice fields + effects, `newVoiceEntry()` for new rows);
  `viewerTags` toggle. Single-voice fields show only when not advanced;
  `mode` and `channel` always.
- `RECORDS` is a TEMPORARY cast (`FieldControl` is a type alias, so
  `'records'` cannot be declared in `src/sdk-next.d.ts`); remove both once
  `package.json` depends on `@vspark/plugin-sdk` `^0.2.4`.

## Tags (`src/shared/tags.ts`)

`parseTagged(text, voices, { viewerTags })` → `Segment[]` `{text, voice
(index), settings}`; settings = the entry's own values with tag overrides on
top (raw; the service normalizes them).

- A voice name (case-insensitive) switches voice and drops overrides;
  `[reset]` drops overrides.
- Keys: `speed`, `volume`, `pitch`, `robot` (`fixed|follow|snap|off|<Hz>`),
  `robothz`, `robotshift`, `robotbalance`, `ring`, `compress`, `lowpass`,
  `radio`, `reverb`. `off` → 0. Bare flags: robot fixed, radio on, ring 40,
  compress 0.5, lowpass 1500, reverb 0.35.
- Unknown names/keys are ignored (never spoken). Text without letters or
  digits is dropped. Neighbouring identical segments merge.
  `MAX_SEGMENTS` = 20.
- `plainText()` (basic mode) only unescapes.

## Escaping (viewer text)

`\[`, `\]`, `\\` are literal. Viewers' text must not inject tags:

- The speak step's `text` input declares `escape: '[]'` (`src/shared/index.ts`),
  so vspark escapes placeholder values (`${message}` …). Needs vspark
  `>=0.18.0`, hence `plugin.json`.
- The alert node escapes template values (`escapeTags`, `src/backend/nodes.ts`)
  before `sdk.text.render`.
- `viewerTags: true` unescapes the whole text before parsing, letting viewers'
  tags through.

## Render path (`src/backend/service.ts`)

- `renderTagged`: empty voice list → the form's own single voice is the only
  entry (tags still change speed/volume/effects). Segments limited to
  `maxChars` of spoken text (`limitSegments`), synthesized in parallel; any
  non-WAV piece → `TtsError`. Mixed with level matching, gaps 140 ms on a
  voice switch, 60 ms otherwise, per-piece volume baked in.
- `speak()` in advanced mode plays at volume 1 and does not cut the text
  (`limitText`) before parsing.
- The TEST command forces `advanced` off, so a list entry's play button
  speaks that entry alone.

## Tests

`test/tags.test.ts`, advanced cases in `test/service.test.ts`, viewer-tag
escaping of the alert node in `test/nodes.test.ts`.
