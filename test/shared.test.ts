import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import factory from '../src/shared/index.js';
import { alertExtension, DEFAULT_ALERT_TEMPLATE } from '../src/shared/alert.js';
import { LOCAL_VOICES, MODELS, parseCommunityVoice, voiceDownloadSize } from '../src/shared/catalog.js';
import { VOICE_FORM } from '../src/shared/settings.js';
import { TEST_VOICE_COMMAND } from '../src/shared/ids.js';
import { TEST_PHRASES, testPhrase } from '../src/shared/phrases.js';
import { alertWorld, fakeShared } from './fakeSdk.js';

type Doc = Record<string, unknown>;
const locale = (l: string) => JSON.parse(readFileSync(new URL(`../locales/${l}/plugin.json`, import.meta.url), 'utf8')) as Doc;
const get = (d: Doc, path: string) => path.split('.').reduce<unknown>((o, k) => (o as Doc | undefined)?.[k], d);

describe('shared module', () => {
  const out = factory(fakeShared);

  it('declares the speak and control steps, two presets and the alert section', () => {
    expect(out.stepTypes!.map((s) => s.type)).toEqual(['tts_speak', 'tts_control']);
    expect(out.actionPresets!.map((p) => p.id)).toEqual(['tts_chat_command', 'tts_skip_command']);
    expect(out.compositeExtensions!.map((e) => `${e.type}:${e.id}`)).toEqual(['alert:tts_alert']);
  });

  it('every label exists in en and de', () => {
    const keys: string[] = [];
    for (const s of out.stepTypes!) keys.push(`steps.${s.type}.label`, `steps.${s.type}.description`);
    for (const p of out.actionPresets!) keys.push(p.label);
    const forms = [VOICE_FORM, ...out.stepTypes!.map((s) => (s as { form?: typeof VOICE_FORM }).form ?? [])];
    const walk = (form: typeof VOICE_FORM): void => {
      for (const f of form) {
        keys.push(f.label);
        if (f.hint) keys.push(f.hint);
        if (f.itemLabel) keys.push(f.itemLabel);
        if (f.addLabel) keys.push(f.addLabel);
        for (const b of f.buttons ?? []) keys.push(b.label);
        if (f.control === 'select') for (const o of f.options ?? []) keys.push(`option.${f.path}.${o}`);
        if (f.fields) walk([...f.fields]);
      }
    };
    for (const form of forms) walk(form);
    const ext = out.compositeExtensions![0]!;
    keys.push(`group.${ext.group}`);
    for (const s of ext.settings) keys.push(`setting.${s.key}`);
    keys.push('input.text', 'account.openai.label', 'account.openai.setup', 'account.elevenlabs.label', 'account.elevenlabs.setup');
    for (const l of ['en', 'de']) {
      const d = locale(l);
      expect(keys.filter((k) => typeof get(d, k) !== 'string'), l).toEqual([]);
    }
  });

  it('the voice field shows the chosen voice\'s download and a test button; the alert section too', () => {
    const field = VOICE_FORM.find((f) => f.path === 'localVoice')!;
    const status = (v: Record<string, unknown>) => field.status!((k) => v[k]);
    expect(status({ localVoice: 'kokoro-de-anna' })).toBe('voice:kokoro-de-anna');
    expect(status({ localVoice: 'community', communityVoice: 'me/voice@de' })).toBe('voice:community:me_voice_de');
    expect(field.buttons).toEqual([{ id: TEST_VOICE_COMMAND, icon: 'play', label: 'button.testVoice' }]);
    expect(VOICE_FORM.find((f) => f.path === 'voice')!.buttons).toEqual(field.buttons);
    const ext = out.compositeExtensions![0]!.settings.find((s) => s.key === 'localVoice')!;
    expect(ext.status).toBe(field.status);
    expect(ext.buttons).toBe(field.buttons);
  });

  it('test sentences by language, English otherwise', () => {
    expect(testPhrase('de')).toContain('Hallo');
    expect(testPhrase('en-gb-x-rp')).toBe(TEST_PHRASES.en);
    expect(testPhrase('pt-br')).toBe(TEST_PHRASES.pt);
    expect(testPhrase('ja')).toBe(TEST_PHRASES.en);
    expect(testPhrase(undefined)).toBe(TEST_PHRASES.en);
  });

  it('the dictionary switch shows for local voices whose language has a lexicon', () => {
    const field = VOICE_FORM.find((f) => f.path === 'pronunciations')!;
    const show = (v: Record<string, unknown>) => field.when!((k) => v[k]);
    expect(show({ provider: 'local', localVoice: 'piper-de_DE-thorsten-medium' })).toBe(true);
    expect(show({ provider: 'local', localVoice: 'kokoro-de-anna' })).toBe(true);
    expect(show({ provider: 'local', localVoice: 'piper-en_US-lessac-medium' })).toBe(false);
    expect(show({ provider: 'local', localVoice: 'community', communityVoice: 'me/voice@de' })).toBe(true);
    expect(show({ provider: 'openai', localVoice: 'piper-de_DE-thorsten-medium' })).toBe(false);
  });

  it('catalog: every voice has a model; sizes; community ids', () => {
    for (const v of LOCAL_VOICES) expect(MODELS.some((m) => m.id === v.model), v.id).toBe(true);
    expect(new Set(LOCAL_VOICES.map((v) => v.id)).size).toBe(LOCAL_VOICES.length);
    for (const v of LOCAL_VOICES) expect(v.id).not.toMatch(/[:.]/);
    expect(voiceDownloadSize('piper-de_DE-thorsten-medium')).toBeGreaterThan(60e6);
    expect(parseCommunityVoice('community:me/voice#2@de')).toEqual({ repo: 'me/voice', sid: 2, espeak: 'de' });
    expect(parseCommunityVoice('community:bad')).toBeUndefined();
    expect(parseCommunityVoice('piper-x')).toBeUndefined();
  });
});

describe('alert section', () => {
  const ext = alertExtension(fakeShared);

  it('adds and removes its node, wired to the sequencer', () => {
    const w = alertWorld();
    expect(ext.enabled(w.view())).toBe(false);
    w.apply(ext.enable(w.view()));
    const g = w.docs.g!.descriptor as Doc;
    expect((g.nodes as Doc).x_tts_alert).toMatchObject({ kind: 'tts_alert', defaultConfig: { template: DEFAULT_ALERT_TEMPLATE, mode: 'overlap' } });
    expect(Object.keys(g.edges as Doc).sort()).toEqual(
      [
        'seq:prepare:x_tts_alert:prepare',
        'seq:started:x_tts_alert:started',
        'seq:stop:x_tts_alert:stop',
        'seq:finished:x_tts_alert:finished',
        'x_tts_alert:claim:seq:claim',
        'x_tts_alert:ready:seq:ready',
        'x_tts_alert:done:seq:done',
      ].sort()
    );
    expect(ext.enabled(w.view())).toBe(true);
    w.apply(ext.disable(w.view()));
    expect((g.nodes as Doc).x_tts_alert).toBeUndefined();
    expect(g.edges).toEqual({});
  });

  it('settings read and write the node config; hidden while off', () => {
    const w = alertWorld();
    const s = (k: string) => ext.settings.find((x) => x.key === k)!;
    expect(s('template').get!(w.view())).toBeUndefined();
    w.apply(ext.enable(w.view()));
    expect(s('template').get!(w.view())).toBe('${message}');
    w.apply(s('provider').set!(w.view(), 'elevenlabs'));
    expect(s('provider').get!(w.view())).toBe('elevenlabs');
    const read = (k: string) => s(k).get!(w.view());
    expect(s('elevenlabsAccount').when!(read)).toBe(true);
    expect(s('openaiAccount').when!(read)).toBe(false);
    expect(s('localVoice').when!(read)).toBe(false);
    expect(s('openaiAccount')).toMatchObject({ control: 'account', provider: 'tts:openai' });
  });

  it('an alert without a queue graph cannot take it', () => {
    const w = alertWorld();
    const v = { ...w.view(), marker: { type: 'alert', parts: {} } };
    expect(ext.enabled(v)).toBeUndefined();
  });
});
