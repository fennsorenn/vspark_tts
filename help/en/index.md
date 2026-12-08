# Text to Speech {#overview}

Reads text out loud in your viewers (the browser source in OBS, or the editor
with audio preview on): chat messages, alerts, anything an action or a logic
graph produces. The speech comes from one of three places:

- **This computer** — voices that run locally, free and offline. The first use
  downloads the voice and the speech engine once.
- **OpenAI-compatible server** — OpenAI itself, or a server you run yourself
  (Kokoro-FastAPI, Speaches, LocalAI, …).
- **ElevenLabs** — high-quality voices, with an ElevenLabs API key.

## Speaking from an action {#step}

Add the ready-made action **!tts chat command** (Actions tab → drawer →
**Actions** → **Media**): viewers type `!tts hello` and it is read out as
"*name*: hello". Or add the step **Speak text** to any action and write its
**Text** with the trigger's placeholders, e.g. `${user} says ${message}`.

**!skiptts for mods** lets moderators skip the message being read. The step
**Control speech** can also clear what waits, or stop everything.

## Voices on this computer {#local}

Pick **Voice from: This computer** and a **Voice**:

- **Piper** voices are fast and sound natural. German: Thorsten (also in
  higher quality and in eight moods), Kerstin, Eva K, Karlsson, Pavoque,
  Ramona. English (UK): Alba, Alan, Cori, Jenny, Northern English, and the
  four Semaine characters (Prudence, Spike, Obadiah, Poppy). English (US):
  Lessac (also in higher quality), Amy, Bryce, HFC (female and male), Joe,
  John, Kristin, Norman, Ryan, and four LibriTTS-R speakers. The *x_low* and
  *low* voices (Eva K, Karlsson, Pavoque, Ramona, Kerstin) sound a bit
  muffled; the *high quality* ones are larger and a little slower.
- **Kokoro** voices sound richer and take longer: on a normal CPU about a
  fifth of the speech's length (a 5-second sentence in about one second), on
  an NVIDIA graphics card a few times faster. English, Spanish, French,
  Hindi, Italian and Portuguese.
- **Kokoro · Deutsch · Anna** is a German Kokoro voice (a community
  fine-tune). It needs the normal engine: it does not run with `accel` set
  to `wasm` (below).

The first message with a new voice downloads it (20–160 MB) and, once, the
speech engine (about 120 MB) into the plugin's data folder; that message is
late, the next ones are not. Nothing is sent to the internet when speaking.

### Trying a voice {#test}

Next to the **Voice** field (from vspark 0.18.0):

- The **circle** shows whether the voice is on this computer: an arrow
  means not yet — click it to download the voice now, so the first message
  is not late. While it downloads the ring fills; a check means ready. A red
  mark means the download failed: hover it for the reason, click to try
  again.
- **▶** speaks a test sentence with the current settings (voice, speed,
  volume, pronunciation dictionary), in the voice's own language. You hear
  it only in this editor tab, even with **Sound** off in the top bar;
  viewers and OBS do not. It works for OpenAI-compatible servers and
  ElevenLabs too (in the editor's language), and uses a little of the
  account's credit there.

### Pronunciation dictionary {#pronunciations}

German voices read words the way **Wiktionary** writes their pronunciation,
where the speech engine's own rules would get them wrong: loanwords (*Raid*,
*Hype*, *Streamer*, *Community*), compound words (*Kirchturm*, *Altstadt*)
and word stress (*Hotel*). The dictionary holds about 450,000 German words
and is downloaded once (3 MB) with the first German message.

It is on for every German voice. To compare, or if a word sounds worse with
it, switch **Pronunciation dictionary** off in the voice settings.

Short everyday words (*der*, *die*, *ich*, *durch* …) always come from the
speech engine: it shortens them in a sentence the way people do. A word with
several meanings (*Weg* / *weg*, *Sub*) gets the pronunciation of the word as
written, in its capitalization first.

The dictionary is a separate download under its own license (CC BY-SA 4.0,
from Wiktionary contributors, via the OLaPh project), not part of the plugin.

### Graphics card and CPU {#accel}

Voices run on the graphics card when one is usable, else on the CPU. Set
`accel` in vspark's `config.json` under `plugins.config.tts` (next to
`maxQueue` and `maxChars`) to choose:

- `auto` (default) — Kokoro on the graphics card if it works, otherwise the
  CPU. Piper and community voices use the CPU: they are faster there.
- `gpu` — the graphics card for every voice (falls back to the CPU).
- `cpu` — never the graphics card.
- `wasm` — the slower, older engine (WebAssembly, one CPU core). Also used
  automatically when the normal engine cannot start on this computer.

The graphics card needs, on **Windows**, nothing extra (DirectML). On
**Linux**, an NVIDIA card with the **CUDA 13** runtime and **cuDNN 9** (for
CUDA 13) installed where programs find them. vspark then downloads the CUDA
part of the engine (about 245 MB) and a full-precision Kokoro model (about
330 MB) once. When something is missing, the server log says what and the
voices use the CPU.

### Community voices {#community}

Choose **Community voice…** and enter a Hugging Face repository in
**sherpa-onnx format** (`owner/repo`): a Kokoro model (`model .onnx`,
`voices.bin`, `tokens.txt`) or a Piper/VITS model (`.onnx` with sherpa-onnx
metadata and `tokens.txt`). Add `#2` to use speaker 2, and `@de` (any espeak
language code) when the model reads phonemes of that language — for example a
German Kokoro model. Community voices are not checked by vspark: only use
repositories you trust.

## OpenAI-compatible servers and ElevenLabs {#accounts}

These need an account in the **Accounts** window — the voice settings show
**Set up in Accounts** until there is one.

- **OpenAI-compatible**: the server address (ending in `/v1`; empty = OpenAI),
  the API key if the server needs one, and optionally the model and the
  default voice. Self-hosted servers on your computer usually need no key.
- **ElevenLabs**: an API key (one limited to *Text to Speech* is enough), and
  optionally the model and a default voice id.

**Voice** in the speech settings overrides the account's default voice: a
voice name such as `alloy` for OpenAI-compatible servers, a voice id for
ElevenLabs.

## Effects {#effects}

Every voice can take effects, set under its other settings. They change the
sound, not the words; 0 or Off leaves an effect out.

- **Pitch** — higher or lower in semitones, at the same tempo.
- **Robot** — a vocoder. *Fixed pitch* is the classic monotone robot (set its
  **Robot pitch** in Hz; 90–110 is deep). *Follow the melody* keeps the
  voice's own rise and fall; *Snap to notes* rounds it to musical notes, like
  auto-tune. **Robot transpose** moves the melody versions up or down.
  **Robot clarity** evens out the frequencies so dark voices stay
  understandable (0.5 is a good start).
- **Ring modulation** — metallic and buzzing; about 40 Hz, nice with Robot.
- **Compressor** — evens out loud and quiet parts: denser, more upfront.
- **Low-pass** — muffled, as through a wall (lower = more muffled).
- **Radio** — a walkie-talkie: thin, slightly distorted, a little hiss.
- **Reverb** — a room or hall around the voice.

Effects need uncompressed audio: an OpenAI-compatible server that sends MP3
instead of WAV plays without them (the log says so).

## Several voices in one text {#advanced}

Switch on **Advanced (voice list and tags)**. The single voice settings make
way for a list of **Voices**: give each one a **Name** (one word, such as
`narrator` or `robot`), a voice and its effects. The ▶ button of each entry
tries that voice.

In the text, a tag in square brackets switches the voice or changes a
setting until the next tag. The text starts with the first voice of the list.

```
[narrator] Welcome back! [robot] Systems online. [narrator speed=1.2] Let's go!
```

| Tag | Does |
| --- | --- |
| `[robot]` | switches to the voice named robot, with its own settings |
| `[speed=1.3]` | speed, 0.25–3 |
| `[volume=0.5]` | volume, 0–1 |
| `[pitch=-3]` | pitch in semitones, −12–12 |
| `[robot=follow]` | the robot effect: `fixed`, `follow`, `snap`, `off`, or a pitch in Hz such as `robot=95` |
| `[robotshift=-5]` | moves the robot's melody (follow / snap) |
| `[robotbalance=0.5]` | robot clarity, 0–1 |
| `[ring]` / `[ring=60]` | ring modulation (40 Hz) / in Hz; `ring=off` |
| `[compress]` / `[compress=0.8]` | compressor (0.5) / amount 0–1 |
| `[lowpass]` / `[lowpass=800]` | low-pass (1500 Hz) / in Hz; `lowpass=off` |
| `[radio]` / `[radio=off]` | the radio effect on / off |
| `[reverb]` / `[reverb=0.6]` | reverb (0.35) / amount 0–1; `reverb=off` |
| `[reset]` | back to the current voice's own settings |

Several settings fit in one tag: `[robot speed=0.9 reverb]`. A voice name
counts before a setting, so do not call a voice `radio`. Unknown names and
settings are ignored, never read out. For a bracket that is not a tag, write
`\[`.

**Viewers may use tags**: off by default, tags only count where you wrote them
— what viewers send (`${message}`, a name, …) is read as plain text, brackets
and all. Switch it on for, say, a redeem where chatters pick the voice.

Each switch generates its piece separately, then they are joined with a short
pause; the 500 character limit counts the spoken text, not the tags. At most
20 pieces per text. All voices are brought to the same loudness, so the
**Volume** of each voice (and `volume=`) is what sets them apart.

## Queue, modes and channels {#queue}

Speech never talks over itself unless you want it to. Each message has a
**mode** for when something is already speaking:

- **Queue** — waits for the ones before it (default for chat).
- **Overlap** — plays right away, alongside the rest (default for alerts).
- **Interrupt** — stops the current one and plays now; the waiting ones stay.
- **Interrupt + clear** — as Interrupt, and drops the waiting ones too.

Messages take turns per **channel**; everything uses the channel `main`
unless you name another. Two channels (say `chat` and `alerts`) play
independently. Messages are generated while earlier ones play, so the next
one starts without a pause. At most 20 wait per channel; texts are cut at 500
characters.

The mode is also an input of the **Text to Speech: Speak** logic node, so a
graph can choose it per message (for example, interrupt for the broadcaster).

## Alerts {#alerts}

Open an alert's settings and switch on **Text to speech**. Its **Text** is
`${message}` — the alert's own message — or any text with the alert's
placeholders (`${displayName}`, `${amount}`, …). The alert waits until its
speech is generated (at most **Wait for add-ons**, 20 s by default), then
shows and speaks at the same time.

When the speech is longer than the alert, the alert's **When an add-on runs
longer** decides: let it finish after the alert, keep the alert up until it
is done, or stop it with the alert.

## Logic nodes {#nodes}

- **Text to Speech: Speak** — speaks `text` on `speak`. Every setting is an
  input. Outputs `started` (with the length in seconds), `finished` and
  `failed` (the reason).
- **Text to Speech: Control** — `skip`, `clear` or `stop` a channel (or `fire`
  to run its `action` input).

## When nothing is heard {#troubleshooting}

- The viewer must be able to play audio: in OBS, the browser source's
  *Control audio via OBS* routes it to the mixer.
- The server log shows downloads of local voices and failures ("speech failed:
  …").
- Check the account in the Accounts window: its status shows whether the
  server or the key was refused.
