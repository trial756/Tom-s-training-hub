/**
 * A simulated athlete's body for the long-term progress test (Tom, Dec 2026:
 * "test it long term to see if and when it notes improvement when following
 * its plan, or if it counts as stagnant if you just follow the plan").
 *
 * Each lift has a true one-rep max the app never sees. A set is done for as
 * many reps as that max allows at the prescribed weight, up to the target;
 * training near the max makes it grow, with diminishing returns toward a
 * ceiling; time off loses a little. The app only sees the logged sets, so
 * the test asks: does what it shows (best set, status, next load) follow
 * what the body really did?
 */
import { normalizeExerciseName } from "@/lib/format";
import { isLowerBody, patternOf } from "@/lib/planner/patterns";

export interface BodyOptions {
  /** How far above its starting max each lift can grow (1.3 = +30%). */
  ceiling: number;
  /** Per-session gain at the start, as a fraction of the max (lower body; upper is 80% of it). */
  rate?: number;
  /** Aim for the bottom of a rep range instead of the top (how logging used to default). */
  lowEnd?: boolean;
}

interface Lift {
  name: string;
  start: number;
  max: number;
  lastTrained: string;
  history: { date: string; max: number }[];
}

const e1rm = (w: number, r: number) => w * (1 + r / 30);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

export class Body {
  lifts = new Map<string, Lift>();
  constructor(private opts: BodyOptions) {}

  /** Reps to aim for from a prescription ("5-6" → 6, or 5 when aiming low). */
  private aim(reps: string): number {
    const range = reps.match(/^\s*(\d+)\s*[-–]\s*(\d+)/);
    if (range) return Number(this.opts.lowEnd ? range[1] : range[2]);
    const x = reps.match(/^\s*\d+\s*[x×]\s*(\d+)/i);
    return Number(x?.[1] ?? reps.match(/\d+/)?.[0] ?? 10);
  }

  /**
   * Does the sets: returns what gets logged. A lift met for the first time
   * starts with a max a little above what was prescribed (the planner aims
   * for a couple of reps in reserve).
   */
  perform(date: string, name: string, sets: number, reps: string, weight: number): { reps: number; weight: number }[] {
    const key = normalizeExerciseName(name);
    const target = this.aim(reps);
    let lift = this.lifts.get(key);
    if (!lift) {
      const max = Math.round(e1rm(weight, target + 2));
      lift = { name, start: max, max, lastTrained: date, history: [{ date, max }] };
      this.lifts.set(key, lift);
    }
    // Time off: after two weeks without it, about 0.3% a day is lost (to 85% of the start at worst).
    const off = daysBetween(lift.lastTrained, date);
    if (off > 14) lift.max = Math.max(lift.start * 0.85, lift.max * (1 - 0.003 * (off - 14)));

    const out: { reps: number; weight: number }[] = [];
    for (let i = 0; i < sets; i++) {
      // Each set a little more tired than the last.
      const capacity = Math.floor(30 * ((lift.max * (1 - 0.025 * i)) / weight - 1));
      const done = Math.max(0, Math.min(target, capacity));
      out.push({ reps: done, weight });
    }

    // Adaptation: work at 70%+ of the max, done close to failure, grows it.
    const intensity = weight / lift.max;
    const topReps = out[0]?.reps ?? 0;
    const reserve = Math.floor(30 * (lift.max / weight - 1)) - topReps;
    if (intensity >= 0.6 && topReps > 0) {
      const lower = isLowerBody(patternOf(name));
      const rate = (this.opts.rate ?? 0.012) * (lower ? 1 : 0.8);
      const room = Math.max(0, 1 - (lift.max / (lift.start * this.opts.ceiling)) ** 3);
      const effort = reserve <= 2 ? 1 : reserve <= 4 ? 0.5 : 0.15;
      lift.max *= 1 + rate * room * effort;
    }
    lift.lastTrained = date;
    lift.history.push({ date, max: Math.round(lift.max) });
    return out;
  }

  /** True max on a date (the last known on or before it). */
  maxOn(key: string, date: string): number | null {
    const h = this.lifts.get(key)?.history.filter((x) => x.date <= date);
    return h?.length ? h[h.length - 1].max : null;
  }
}
