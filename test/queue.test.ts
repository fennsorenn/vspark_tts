import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SpeechQueue, type EndReason } from '../src/backend/queue.js';
import type { SpeechAudio } from '../src/backend/providers/types.js';
import type { Mode } from '../src/shared/options.js';

const audio = (duration: number): SpeechAudio => ({ data: new Uint8Array([1]), mime: 'audio/wav', duration });

function rig(maxWaiting = 20) {
  const log: string[] = [];
  let cue = 0;
  const q = new SpeechQueue(
    {
      play: (_p, a) => {
        cue += 1;
        log.push(`play:${a.duration}`);
        return `c${cue}`;
      },
      stop: (_p, id) => log.push(`stop:${id}`),
    },
    maxWaiting
  );
  const say = (name: string, mode: Mode, duration = 1, opts: { channel?: string; hold?: boolean; fail?: boolean; delay?: number } = {}) =>
    q.speak(
      { projectId: 'p', channel: opts.channel, mode, volume: 1, hold: opts.hold },
      () =>
        new Promise<SpeechAudio>((res, rej) =>
          setTimeout(() => (opts.fail ? rej(new Error('boom')) : res(audio(duration))), opts.delay ?? 0)
        ),
      {
        onStart: () => log.push(`start:${name}`),
        onEnd: (r: EndReason, e?: string) => log.push(`end:${name}:${r}${e ? `:${e}` : ''}`),
      }
    );
  return { q, log, say };
}

const flush = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('SpeechQueue', () => {
  it('queue: one after another, generated ahead', async () => {
    const { log, say } = rig();
    say('a', 'queue', 2);
    say('b', 'queue', 1, { delay: 500 });
    await flush();
    expect(log).toEqual(['play:2', 'start:a']);
    await flush(2250);
    expect(log.slice(2)).toEqual(['end:a:done', 'play:1', 'start:b']); // b was ready already
    await flush(1250);
    expect(log.at(-1)).toBe('end:b:done');
  });

  it('overlap plays right away alongside', async () => {
    const { log, say } = rig();
    say('a', 'queue', 5);
    say('b', 'overlap', 1);
    await flush();
    expect(log).toEqual(['play:5', 'start:a', 'play:1', 'start:b']);
  });

  it('interrupt stops the current one; the waiting ones stay', async () => {
    const { log, say } = rig();
    say('a', 'queue', 5);
    say('b', 'queue', 5);
    await flush();
    say('c', 'interrupt', 1);
    await flush();
    expect(log.slice(2)).toEqual(['stop:c1', 'end:a:stopped', 'play:1', 'start:c']);
    await flush(1250);
    expect(log.slice(-3)).toEqual(['end:c:done', 'play:5', 'start:b']);
  });

  it('interrupt + clear also drops the waiting ones', async () => {
    const { log, say } = rig();
    say('a', 'queue', 5);
    say('b', 'queue', 5);
    await flush();
    say('c', 'interrupt_clear', 1);
    await flush();
    expect(log.slice(2)).toEqual(['end:b:stopped', 'stop:c1', 'end:a:stopped', 'play:1', 'start:c']);
  });

  it('channels are independent', async () => {
    const { log, say } = rig();
    say('a', 'queue', 5);
    say('b', 'queue', 5, { channel: 'alerts' });
    await flush();
    expect(log).toEqual(['play:5', 'start:a', 'play:5', 'start:b']);
  });

  it('skip / clear / stop', async () => {
    const { q, log, say } = rig();
    say('a', 'queue', 5);
    say('b', 'queue', 5);
    say('c', 'queue', 5);
    say('o', 'overlap', 5);
    await flush();
    q.clear('p');
    expect(log).toContain('end:c:stopped');
    expect(log).toContain('end:b:stopped');
    q.skip('p');
    expect(log).toContain('end:a:stopped');
    q.stop('p');
    expect(log).toContain('end:o:stopped');
  });

  it('a failed generation ends with its error and the channel moves on', async () => {
    const { log, say } = rig();
    say('a', 'queue', 1, { fail: true });
    say('b', 'queue', 1);
    await flush();
    expect(log).toEqual(['end:a:failed:boom', 'play:1', 'start:b']);
  });

  it('held utterances generate but wait for release; cancel ends them', async () => {
    const { log, say } = rig();
    const u = say('a', 'overlap', 1, { hold: true });
    const v = say('b', 'queue', 1, { hold: true });
    await flush(100);
    expect(log).toEqual([]);
    expect(u.audio?.duration).toBe(1);
    u.release();
    await flush();
    expect(log).toEqual(['play:1', 'start:a']);
    v.cancel();
    v.release();
    await flush();
    expect(log).toEqual(['play:1', 'start:a', 'end:b:stopped']);
  });

  it('a full queue refuses more', async () => {
    const { log, say } = rig(1);
    say('a', 'queue', 5);
    await flush();
    say('b', 'queue', 5);
    say('c', 'queue', 5);
    expect(log.at(-1)).toBe('end:c:failed:the speech queue is full');
  });

  it('stopAll ends a project', async () => {
    const { q, log, say } = rig();
    say('a', 'queue', 5);
    say('b', 'queue', 5, { channel: 'x' });
    await flush();
    q.stopAll('p');
    expect(log.filter((l) => l.endsWith('stopped'))).toHaveLength(2);
  });
});
