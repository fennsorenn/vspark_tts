// audio-worker.mjs — a worker thread of the backend: renders effects and
// advanced-mode texts off the vspark server's thread.
import { parentPort } from 'node:worker_threads';
import { render, type RenderJob } from './render.js';

parentPort?.on('message', (msg: { id: number; job: RenderJob }) => {
  try {
    const wav = render(msg.job);
    parentPort!.postMessage({ id: msg.id, wav }, [wav.buffer as ArrayBuffer]);
  } catch (e) {
    parentPort!.postMessage({ id: msg.id, error: (e as Error).message });
  }
});
