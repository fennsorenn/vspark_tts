/**
 * The plugin's signal nodes. Classes are made inside a function because the
 * decorators and `Node` come from the injected SDK.
 */
import type { BackendSdk, Emitter, SignalEvent, SignalNodeClass } from '@vspark/plugin-sdk';
import { ALERT_KIND, CONTROL_KIND, ELEVENLABS_PROVIDER, OPENAI_PROVIDER, SPEAK_KIND } from '../shared/ids.js';
import { DEFAULT_ALERT_TEMPLATE } from '../shared/alert.js';
import { asChannel, asControl } from '../shared/options.js';
import type { Utterance } from './queue.js';
import { speakSettings, type SpeechService } from './service.js';
import { VOICE_FIELDS, type VoiceField } from '../shared/settings.js';

/** Viewers' text in a template's values: tag brackets escaped (as vspark
 *  does for a step's text), so only the template's own tags count. */
const TAG_CHARS = new Set(['[', ']', '\\']);
export function escapeTags(v: unknown): unknown {
  if (typeof v === 'string') return [...v].map((c) => (TAG_CHARS.has(c) ? `\\${c}` : c)).join('');
  if (Array.isArray(v)) return v.map(escapeTags);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, escapeTags(x)]));
  return v;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function createNodes(sdk: BackendSdk, service: () => SpeechService): SignalNodeClass[] {
  const { Node, SignalNode, eventIn, eventOut, valueIn } = sdk.signal;

  /** The voice inputs every speaking node has (config fallback when unwired). */
  abstract class VoiceInputs extends Node {
    @valueIn('advanced', 'Bool') advanced!: () => unknown;
    @valueIn('voices', 'Any') voices!: () => unknown;
    @valueIn('viewerTags', 'Bool') viewerTags!: () => unknown;
    @valueIn('provider', 'String') provider!: () => unknown;
    @valueIn('openaiAccount', 'Account') openaiAccount!: () => unknown;
    @valueIn('elevenlabsAccount', 'Account') elevenlabsAccount!: () => unknown;
    @valueIn('voice', 'String') voice!: () => unknown;
    @valueIn('localVoice', 'String') localVoice!: () => unknown;
    @valueIn('communityVoice', 'String') communityVoice!: () => unknown;
    @valueIn('pronunciations', 'Bool') pronunciations!: () => unknown;
    @valueIn('speed', 'Float') speed!: () => unknown;
    @valueIn('volume', 'Float') volume!: () => unknown;
    @valueIn('mode', 'String') mode!: () => unknown;
    @valueIn('channel', 'String') channel!: () => unknown;
    @valueIn('pitch', 'Float') pitch!: () => unknown;
    @valueIn('robot', 'String') robot!: () => unknown;
    @valueIn('robotHz', 'Float') robotHz!: () => unknown;
    @valueIn('robotShift', 'Float') robotShift!: () => unknown;
    @valueIn('robotBalance', 'Float') robotBalance!: () => unknown;
    @valueIn('ring', 'Float') ring!: () => unknown;
    @valueIn('compress', 'Float') compress!: () => unknown;
    @valueIn('lowpass', 'Float') lowpass!: () => unknown;
    @valueIn('radio', 'Bool') radio!: () => unknown;
    @valueIn('reverb', 'Float') reverb!: () => unknown;

    protected projectId(): string {
      const p = (this.config as { _projectId?: unknown })._projectId;
      return typeof p === 'string' ? p : '';
    }

    protected settings(defaultMode: 'queue' | 'overlap') {
      const inputs = this as unknown as Record<VoiceField, () => unknown>;
      return speakSettings(Object.fromEntries(VOICE_FIELDS.map((f) => [f, inputs[f]()])), defaultMode);
    }
  }

  const accountProvider = { openaiAccount: OPENAI_PROVIDER, elevenlabsAccount: ELEVENLABS_PROVIDER };

  @SignalNode({
    label: 'Text to Speech: Speak',
    description:
      'Speaks the text in the viewers. Mode: queue (after the others), overlap (right away), interrupt (stops the current one) or interrupt + clear (also drops the waiting ones), per channel.',
    tags: ['media', 'tts'],
    color: '#5a3a7a',
    accountProvider,
  })
  class TtsSpeak extends VoiceInputs {
    static readonly kind = SPEAK_KIND;

    @valueIn('text', 'String') text!: () => unknown;
    @eventOut('started', 'Any') started!: Emitter<{ duration: number }>;
    @eventOut('finished', 'Trigger') finished!: Emitter<void>;
    @eventOut('failed', 'String') failed!: Emitter<string>;

    @eventIn('speak', 'Any')
    onSpeak(ev?: SignalEvent<unknown>): void {
      const wired = this.text();
      const text = typeof wired === 'string' && wired ? wired : typeof ev?.payload === 'string' ? ev.payload : '';
      service().speak(this.projectId(), text, this.settings('queue'), {
        onStart: (duration) => this.started.emit({ duration }),
        onEnd: (reason, error) => {
          if (reason === 'failed') this.failed.emit(error ?? 'failed');
          else this.finished.emit(undefined);
        },
      });
    }
  }

  @SignalNode({
    label: 'Text to Speech: Control',
    description: 'Skip what is speaking, clear what waits, or stop everything on a channel.',
    tags: ['media', 'tts'],
    color: '#5a3a7a',
  })
  class TtsControl extends Node {
    static readonly kind = CONTROL_KIND;

    @valueIn('action', 'String') action!: () => unknown;
    @valueIn('channel', 'String') channel!: () => unknown;

    private run(action: string): void {
      const p = (this.config as { _projectId?: unknown })._projectId;
      if (typeof p !== 'string' || !p) return;
      const q = service().queue;
      const ch = asChannel(this.channel());
      if (action === 'clear') q.clear(p, ch);
      else if (action === 'stop') q.stop(p, ch);
      else q.skip(p, ch);
    }

    /** Runs the `action` input (skip / clear / stop). */
    @eventIn('fire', 'Any') onFire(): void {
      this.run(asControl(this.action()));
    }
    @eventIn('skip', 'Any') onSkip(): void {
      this.run('skip');
    }
    @eventIn('clear', 'Any') onClear(): void {
      this.run('clear');
    }
    @eventIn('stop', 'Any') onStop(): void {
      this.run('stop');
    }
  }

  @SignalNode({
    label: 'Text to Speech: Alert',
    description:
      "An alert's speech (added by the alert's Text to speech section): generated while the alert waits, spoken when it shows.",
    tags: ['tts'],
    color: '#5a3a7a',
    accountProvider,
  })
  class TtsAlert extends VoiceInputs {
    static readonly kind = ALERT_KIND;

    @valueIn('template', 'String') template!: () => unknown;
    @eventOut('claim', 'Any') claim!: Emitter<{ instance: number }>;
    @eventOut('ready', 'Any') ready!: Emitter<{ instance: number }>;
    @eventOut('done', 'Any') done!: Emitter<{ instance: number }>;

    private shows = new Map<number, { u: Utterance; ready: boolean; done: boolean }>();

    @eventIn('prepare', 'Any')
    onPrepare(ev?: SignalEvent<{ instance?: number; item?: unknown }>): void {
      const instance = ev?.payload?.instance;
      if (typeof instance !== 'number') return;
      const item = isRecord(ev?.payload?.item) ? ev!.payload!.item : {};
      const data = item.data;
      const values: Record<string, unknown> = {
        ...(isRecord(data) ? data : data !== undefined && data !== null ? { payload: data } : {}),
        message: typeof item.text === 'string' ? item.text : '',
      };
      const tpl = this.template();
      const text = sdk.text.render(typeof tpl === 'string' ? tpl : DEFAULT_ALERT_TEMPLATE, escapeTags(values) as Record<string, unknown>);
      const show = { ready: false, done: false } as { u: Utterance; ready: boolean; done: boolean };
      const markReady = () => {
        if (show.ready) return;
        show.ready = true;
        this.ready.emit({ instance });
      };
      const u = service().speak(
        this.projectId(),
        text,
        this.settings('overlap'),
        {
          onReady: markReady,
          onEnd: () => {
            // A failed generation must not hold the alert.
            markReady();
            if (!show.done) {
              show.done = true;
              this.done.emit({ instance });
            }
          },
        },
        true
      );
      if (!u) return; // nothing to say: do not take part
      show.u = u;
      this.shows.set(instance, show);
      // Synchronously, so the sequencer counts us before it decides.
      this.claim.emit({ instance });
    }

    @eventIn('started', 'Any')
    onStarted(ev?: SignalEvent<{ instance?: number }>): void {
      this.shows.get(ev?.payload?.instance ?? -1)?.u.release();
    }

    @eventIn('stop', 'Any')
    onStop(ev?: SignalEvent<{ instance?: number }>): void {
      this.shows.get(ev?.payload?.instance ?? -1)?.u.cancel();
    }

    @eventIn('finished', 'Any')
    onFinished(ev?: SignalEvent<{ instance?: number }>): void {
      const i = ev?.payload?.instance ?? -1;
      const s = this.shows.get(i);
      // An alert that never started its speech (e.g. the graph moved on):
      // drop it; one that is speaking carries on ("outlive").
      if (s && s.u.state === 'held') s.u.cancel();
      this.shows.delete(i);
    }

    protected override onUnbind(): void {
      for (const s of this.shows.values()) if (s.u.state === 'held') s.u.cancel();
      this.shows.clear();
    }
  }

  return [TtsSpeak, TtsControl, TtsAlert];
}
