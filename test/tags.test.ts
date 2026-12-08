import { describe, expect, it } from 'vitest';
import { MAX_SEGMENTS, parseTagged, plainText } from '../src/shared/tags.js';
import { asEffects, hasEffects, NO_EFFECTS } from '../src/shared/effects.js';

const voices = [
  { name: 'Narrator', localVoice: 'a', speed: 1 },
  { name: 'robot', localVoice: 'b', speed: 0.9, robot: 'fixed' },
];
const brief = (text: string, opts?: { viewerTags?: boolean }) =>
  parseTagged(text, voices, opts).map((s) => [s.voice, s.text, s.settings]);

describe('tags', () => {
  it('starts with the first voice; a name switches to that voice’s own settings', () => {
    expect(brief('Hello. [robot] Beep. [narrator] Back.')).toEqual([
      [0, 'Hello.', voices[0]],
      [1, 'Beep.', voices[1]],
      [0, 'Back.', voices[0]],
    ]);
  });

  it('settings last until the next tag; a voice switch or [reset] drops them', () => {
    const segs = parseTagged('[speed=1.5 radio pitch=-3] a [volume=0.5] b [reset] c [robot reverb] d [robot] e', voices);
    expect(segs.map((s) => [s.text, s.settings.speed, s.settings.radio, s.settings.pitch, s.settings.volume, s.settings.reverb])).toEqual([
      ['a', 1.5, true, -3, undefined, undefined],
      ['b', 1.5, true, -3, 0.5, undefined],
      ['c', 1, undefined, undefined, undefined, undefined],
      ['d', 0.9, undefined, undefined, undefined, 0.35],
      ['e', 0.9, undefined, undefined, undefined, undefined],
    ]);
  });

  it('robot / off / numbers', () => {
    const at = (tag: string) => parseTagged(`[${tag}] x`, voices)[0]!.settings;
    expect(at('robot')).toMatchObject({ robot: 'fixed' });
    expect(at('robot=95')).toMatchObject({ robot: 'fixed', robotHz: 95 });
    expect(at('robot=snap robotshift=-5')).toMatchObject({ robot: 'snap', robotShift: -5 });
    expect(at('robot=off')).toMatchObject({ robot: 'off' });
    expect(at('lowpass=off radio=off')).toMatchObject({ lowpass: 0, radio: false });
    expect(at('RING compress=0.7')).toMatchObject({ ring: 40, compress: 0.7 });
  });

  it('ignores what it does not know, and never speaks a tag', () => {
    expect(brief('[nobody speed=fast colour=red] hi [] there')).toEqual([[0, 'hi there', voices[0]]]);
  });

  it('escaped brackets are text; viewer tags count only when allowed', () => {
    const text = 'Say \\[robot\\] or [robot] go';
    expect(brief(text)).toEqual([
      [0, 'Say [robot] or', voices[0]],
      [1, 'go', voices[1]],
    ]);
    // both tags count; the same voice twice in a row is one segment
    expect(brief(text, { viewerTags: true })).toEqual([
      [0, 'Say', voices[0]],
      [1, 'or go', voices[1]],
    ]);
  });

  it('an unclosed bracket is text', () => {
    expect(brief('a [robot b')).toEqual([[0, 'a [robot b', voices[0]]]);
  });

  it('caps the number of segments', () => {
    const many = Array.from({ length: 40 }, (_, i) => `[${i % 2 ? 'robot' : 'narrator'}] w${i}`).join(' ');
    const segs = parseTagged(many, voices);
    expect(segs).toHaveLength(MAX_SEGMENTS);
    expect(segs.at(-1)!.text.split(' ')).toHaveLength(40 - MAX_SEGMENTS + 1);
  });

  it('nothing without voices; basic mode speaks the unescaped text', () => {
    expect(parseTagged('[robot] hi', [])).toEqual([]);
    expect(plainText('a \\[b\\] c')).toBe('a [b] c');
  });
});

describe('effects settings', () => {
  it('normalizes and clamps; none by default', () => {
    expect(asEffects({})).toEqual(NO_EFFECTS);
    expect(hasEffects(asEffects({}))).toBe(false);
    expect(asEffects({ pitch: 40, robot: 'x', ring: 0.5, lowpass: 50, compress: '0.3', radio: 'yes' })).toMatchObject({
      pitch: 12,
      robot: 'off',
      ring: 1,
      lowpass: 100,
      compress: 0.3,
      radio: false,
    });
    expect(hasEffects(asEffects({ radio: true }))).toBe(true);
  });
});
