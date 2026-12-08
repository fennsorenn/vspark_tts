/** Generated speech, ready for `ctx.media.play`. */
export interface SpeechAudio {
  data: Uint8Array;
  mime: string;
  /** Seconds (measured from the WAV, or estimated for compressed audio). */
  duration: number;
}

export interface SynthRequest {
  text: string;
  /** Provider-specific voice (empty: the account's / provider's default). */
  voice: string;
  /** 0.25..3, 1 = normal. */
  speed: number;
  /** Local voices: use the pronunciation lexicon (default on). */
  pronunciations?: boolean;
  signal?: AbortSignal;
}

export type Fetch = typeof fetch;

/** Error with a short, user-facing message (shown as the node's failure). */
export class TtsError extends Error {}

export async function failure(res: Response, what: string): Promise<TtsError> {
  let detail = '';
  try {
    const body = await res.text();
    const j = JSON.parse(body) as { error?: { message?: string } | string; detail?: { message?: string } | string };
    const e = j.error ?? j.detail;
    detail = typeof e === 'string' ? e : (e?.message ?? '');
    if (!detail) detail = body.slice(0, 200);
  } catch {
    /* no body */
  }
  return new TtsError(`${what}: HTTP ${res.status}${detail ? ` — ${detail}` : ''}`);
}
