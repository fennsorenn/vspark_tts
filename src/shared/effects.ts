/**
 * Audio effects: on the whole text (basic mode), on each voice of the voice
 * list and, in advanced mode, by tag inside the text. The values are plain
 * settings (form fields, node inputs, tag values); `asEffects` makes them
 * well-formed. The processing itself is in src/backend/audio/.
 */
import type { FormField } from '@vspark/plugin-sdk';

/** How the robot effect (a channel vocoder) gets its buzz's pitch. */
export const ROBOT_MODES = ['off', 'fixed', 'follow', 'snap'] as const;
export type RobotMode = (typeof ROBOT_MODES)[number];

export interface Effects {
  /** Semitones, −12..12, keeping the tempo. */
  pitch: number;
  robot: RobotMode;
  /** `fixed`: the buzz's pitch in Hz (40..400). */
  robotHz: number;
  /** `follow` / `snap`: semitones the buzz is moved from the voice's own
   *  melody (−12..12). */
  robotShift: number;
  /** 0..1: how far each vocoder band is brought to a speech-like balance
   *  (dark voices otherwise come out muddy). */
  robotBalance: number;
  /** Ring modulation in Hz (0 = off; ~40 sounds metallic). */
  ring: number;
  /** 0..1: dynamics compression (denser, more upfront). */
  compress: number;
  /** Low-pass cutoff in Hz (0 = off). */
  lowpass: number;
  radio: boolean;
  /** 0..1 reverb amount. */
  reverb: number;
}

export const EFFECT_FIELDS = [
  'pitch',
  'robot',
  'robotHz',
  'robotShift',
  'robotBalance',
  'ring',
  'compress',
  'lowpass',
  'radio',
  'reverb',
] as const satisfies readonly (keyof Effects)[];

export const NO_EFFECTS: Effects = {
  pitch: 0,
  robot: 'off',
  robotHz: 110,
  robotShift: 0,
  robotBalance: 0.5,
  ring: 0,
  compress: 0,
  lowpass: 0,
  radio: false,
  reverb: 0,
};

const num = (v: unknown, lo: number, hi: number, d: number): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
/** 0 = off; otherwise within [lo, hi]. */
const hzOrOff = (v: unknown, lo: number, hi: number): number => {
  const n = num(v, 0, hi, 0);
  return n <= 0 ? 0 : Math.max(lo, n);
};

export const asRobot = (v: unknown): RobotMode =>
  (ROBOT_MODES as readonly unknown[]).includes(v) ? (v as RobotMode) : 'off';

/** Well-formed effects from raw settings (missing = none). */
export function asEffects(raw: Record<string, unknown>): Effects {
  return {
    pitch: num(raw.pitch, -12, 12, 0),
    robot: asRobot(raw.robot),
    robotHz: num(raw.robotHz, 40, 400, NO_EFFECTS.robotHz),
    robotShift: num(raw.robotShift, -12, 12, 0),
    robotBalance: num(raw.robotBalance, 0, 1, NO_EFFECTS.robotBalance),
    ring: hzOrOff(raw.ring, 1, 2000),
    compress: num(raw.compress, 0, 1, 0),
    lowpass: hzOrOff(raw.lowpass, 100, 20000),
    radio: raw.radio === true,
    reverb: num(raw.reverb, 0, 1, 0),
  };
}

/** Whether the effects change anything (no processing needed otherwise). */
export const hasEffects = (e: Effects): boolean =>
  e.pitch !== 0 || e.robot !== 'off' || e.ring > 0 || e.compress > 0 || e.lowpass > 0 || e.radio || e.reverb > 0;

type Read = (key: string) => unknown;
const robotOn = (r: Read) => asRobot(r('robot')) !== 'off';

/** The effect fields of a form (labels `field.<path>`, hints `hint.<path>`). */
export const EFFECT_FORM: FormField[] = [
  { path: 'pitch', control: 'slider', label: 'field.pitch', hint: 'hint.pitch', min: -12, max: 12, step: 1 },
  { path: 'robot', control: 'select', label: 'field.robot', hint: 'hint.robot', options: ROBOT_MODES },
  { path: 'robotHz', control: 'slider', label: 'field.robotHz', min: 40, max: 400, step: 5, when: (r) => asRobot(r('robot')) === 'fixed' },
  {
    path: 'robotShift',
    control: 'slider',
    label: 'field.robotShift',
    min: -12,
    max: 12,
    step: 1,
    when: (r) => ['follow', 'snap'].includes(asRobot(r('robot'))),
  },
  { path: 'robotBalance', control: 'slider', label: 'field.robotBalance', hint: 'hint.robotBalance', min: 0, max: 1, step: 0.05, when: robotOn },
  { path: 'ring', control: 'slider', label: 'field.ring', hint: 'hint.ring', min: 0, max: 200, step: 5 },
  { path: 'compress', control: 'slider', label: 'field.compress', hint: 'hint.compress', min: 0, max: 1, step: 0.05 },
  { path: 'lowpass', control: 'slider', label: 'field.lowpass', hint: 'hint.lowpass', min: 0, max: 8000, step: 100 },
  { path: 'radio', control: 'toggle', label: 'field.radio' },
  { path: 'reverb', control: 'slider', label: 'field.reverb', min: 0, max: 1, step: 0.05 },
];
