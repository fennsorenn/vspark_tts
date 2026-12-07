/**
 * Which engine runs a local voice: the plugin config's `accel`
 * (`config.json` → `plugins.config.tts.accel`) and what loads on this
 * machine. Native = onnxruntime-node (GPU or CPU); wasm = sherpa-onnx.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

export type Accel = 'auto' | 'gpu' | 'cpu' | 'wasm';
export type Backend = 'gpu' | 'cpu' | 'wasm';

export const ACCELS: readonly Accel[] = ['auto', 'gpu', 'cpu', 'wasm'];

export const asAccel = (v: unknown): Accel => (ACCELS.includes(v as Accel) ? (v as Accel) : 'auto');

/**
 * Backends to try, in order. `gpu` is offered only when the platform has a
 * GPU execution provider and (`auto`) its libraries are present. `auto` uses
 * it only for voices that gain from it (`gpuPays`: Kokoro with its fp32
 * model). Measured: Piper runs slower on CUDA than on a few CPU threads, and
 * so does int8 Kokoro; fp32 Kokoro is ~4× faster than the CPU.
 */
export function backendOrder(accel: Accel, gpuPays: boolean, gpu: 'ready' | 'missing' | 'none'): Backend[] {
  switch (accel) {
    case 'wasm':
      return ['wasm'];
    case 'cpu':
      return ['cpu', 'wasm'];
    case 'gpu':
      return gpu === 'none' ? ['cpu', 'wasm'] : ['gpu', 'cpu', 'wasm'];
    default:
      return gpu === 'ready' && gpuPays ? ['gpu', 'cpu', 'wasm'] : ['cpu', 'wasm'];
  }
}

export interface Picked<T> {
  backend: Backend;
  value: T;
  /** Backends tried before, with why they did not load. */
  failed: { backend: Backend; error: string }[];
}

/** The first backend of `order` that `load` brings up. Throws (with every
 *  reason) when none does. */
export async function pickBackend<T>(order: readonly Backend[], load: (b: Backend) => Promise<T>): Promise<Picked<T>> {
  const failed: Picked<T>['failed'] = [];
  for (const backend of order) {
    try {
      return { backend, value: await load(backend), failed };
    } catch (e) {
      failed.push({ backend, error: (e as Error)?.message ?? String(e) });
    }
  }
  throw new Error(`no local engine could load: ${failed.map((f) => `${f.backend}: ${f.error}`).join('; ')}`);
}

/** Shared libraries of `names` the dynamic loader would not find: searched in
 *  LD_LIBRARY_PATH and the `ldconfig -p` cache listing. */
export function missingLibs(
  names: readonly string[],
  env: { ldLibraryPath?: string; ldconfig?: string; exists?: (path: string) => boolean } = {}
): string[] {
  const exists = env.exists ?? existsSync;
  const dirs = (env.ldLibraryPath ?? process.env.LD_LIBRARY_PATH ?? '').split(delimiter).filter(Boolean);
  const cache = env.ldconfig ?? ldconfigListing();
  return names.filter((n) => !dirs.some((d) => exists(join(d, n))) && !new RegExp(`^\\s*${n.replace(/\./g, '\\.')}\\s`, 'm').test(cache));
}

function ldconfigListing(): string {
  for (const bin of ['ldconfig', '/sbin/ldconfig', '/usr/sbin/ldconfig']) {
    try {
      return execFileSync(bin, ['-p'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
    } catch {
      // next
    }
  }
  return '';
}
