// Kitchen board tempo (slice 3; UX.md section 6, thresholds confirmed by the owner on Dec 6, 2026).
// Pure functions, shared by the server (column order) and the client clock (live minutes and state).
//
// An order's AGE is the time since it entered its current step: Order.statusChangedAt, or createdAt while it
// has never moved (statusChangedAt NULL). Three states, always shown with words and shape, never colour alone:
//   New        drifting from 3 min,                     off tempo after 5 min
//   Preparing  drifting from 80 % of the target (12),   off tempo after target + 5 (20)
//   Ready      drifting from 2 min,                     off tempo after 4 min
// One default preparation target of 15 minutes until per-dish prep times exist.

export type TempoStep = "PENDING" | "PREPARING" | "READY";
export type TempoState = "on" | "drift" | "off";

export const PREP_TARGET_MIN = 15;
const MIN = 60_000;

// drift / off in minutes; beat = minutes per tick of the scale (the scale ends at the off threshold).
export const TEMPO: Record<TempoStep, { drift: number; off: number; beat: number }> = {
  PENDING: { drift: 3, off: 5, beat: 1 },
  PREPARING: { drift: PREP_TARGET_MIN * 0.8, off: PREP_TARGET_MIN + 5, beat: 2 },
  READY: { drift: 2, off: 4, beat: 1 },
};

// Sales "on tempo" (owner, Dec 10): an order served within the sum of the three off-tempo limits, counted
// from when it was placed (New 5 + Preparing 20 + Ready 4 = 29 min). Order.statusChangedAt keeps only the
// LAST change, so a served order's per-step times are gone; exact per-step stats need a status history
// (HANDOFF: later task).
export const TEMPO_BUDGET_MIN = TEMPO.PENDING.off + TEMPO.PREPARING.off + TEMPO.READY.off;

/** The instant the order entered its current step. */
export function stepStart(order: { createdAt: Date; statusChangedAt: Date | null }): Date {
  return order.statusChangedAt ?? order.createdAt;
}

export type Tempo = {
  state: TempoState;
  minutes: number; // whole minutes in the step (never negative)
  beats: number; // ticks on the scale, up to the end stop
  filled: number; // ticks reached
  over: number; // whole minutes past the off threshold (0 unless off)
};

/** Tempo of an order `ageMs` milliseconds into `step`. Off tempo is strictly AFTER the threshold. */
export function tempoOf(step: TempoStep, ageMs: number): Tempo {
  const c = TEMPO[step];
  const age = Math.max(0, ageMs);
  const state: TempoState = age > c.off * MIN ? "off" : age >= c.drift * MIN ? "drift" : "on";
  const beats = Math.ceil(c.off / c.beat);
  const filled = Math.min(beats, Math.floor(age / (c.beat * MIN)));
  const minutes = Math.floor(age / MIN);
  return { state, minutes, beats, filled, over: state === "off" ? Math.max(1, minutes - c.off) : 0 };
}

/** Column order: longest in the step first, so an off-tempo ticket is always at the top of its column. */
export function byStepStart<T extends { createdAt: Date; statusChangedAt: Date | null; id: string }>(a: T, b: T): number {
  return stepStart(a).getTime() - stepStart(b).getTime() || a.id.localeCompare(b.id);
}
