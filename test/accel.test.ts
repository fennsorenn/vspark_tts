import { describe, expect, it } from 'vitest';
import { asAccel, backendOrder, missingLibs, pickBackend, type Backend } from '../src/backend/local/accel.js';

describe('accel', () => {
  it('reads the config value, defaulting to auto', () => {
    expect(asAccel('gpu')).toBe('gpu');
    expect(asAccel(undefined)).toBe('auto');
    expect(asAccel('cuda')).toBe('auto');
  });

  it('orders backends per mode, engine and GPU state', () => {
    expect(backendOrder('auto', 'kokoro', 'ready')).toEqual(['gpu', 'cpu', 'wasm']);
    expect(backendOrder('auto', 'piper', 'ready')).toEqual(['cpu', 'wasm']);
    expect(backendOrder('auto', 'kokoro', 'missing')).toEqual(['cpu', 'wasm']);
    expect(backendOrder('gpu', 'piper', 'missing')).toEqual(['gpu', 'cpu', 'wasm']);
    expect(backendOrder('gpu', 'kokoro', 'none')).toEqual(['cpu', 'wasm']);
    expect(backendOrder('cpu', 'kokoro', 'ready')).toEqual(['cpu', 'wasm']);
    expect(backendOrder('wasm', 'kokoro', 'ready')).toEqual(['wasm']);
  });

  it('falls back to the next backend that loads, keeping the reasons', async () => {
    const tried: Backend[] = [];
    const picked = await pickBackend(['gpu', 'cpu', 'wasm'], async (b) => {
      tried.push(b);
      if (b === 'gpu') throw new Error('libcudnn.so.9 missing');
      return `${b}-voice`;
    });
    expect(tried).toEqual(['gpu', 'cpu']);
    expect(picked).toEqual({ backend: 'cpu', value: 'cpu-voice', failed: [{ backend: 'gpu', error: 'libcudnn.so.9 missing' }] });
  });

  it('fails with every reason when nothing loads', async () => {
    await expect(
      pickBackend(['cpu', 'wasm'], async (b) => {
        throw new Error(`${b} broke`);
      })
    ).rejects.toThrow('cpu: cpu broke; wasm: wasm broke');
  });

  it('finds libraries in LD_LIBRARY_PATH or the ldconfig cache', () => {
    const ldconfig = '3 libs found in cache\n\tlibcuda.so.1 (libc6,x86-64) => /lib/libcuda.so.1\n\tlibcudart.so.12 (libc6,x86-64) => /lib/libcudart.so.12\n';
    const exists = (p: string) => p === '/opt/cudnn/libcudnn.so.9';
    expect(
      missingLibs(['libcuda.so.1', 'libcudart.so.13', 'libcudnn.so.9'], { ldconfig, ldLibraryPath: '/opt/cudnn', exists })
    ).toEqual(['libcudart.so.13']);
  });
});
