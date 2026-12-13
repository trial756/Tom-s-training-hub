import type { GeneratedSession, GeneratedWeekPlan } from "@/lib/anthropic";
import type { PlannerContext } from "@/lib/planner/types";

// A stand-in for the planning model: builds a plausible week from the same
// context packet the real model gets. It follows the dose and mileage the way
// a decent model would, and — with `noise` — makes the model's known
// mistakes: day preferences that crowd hard days, a run with no miles,
// a missing long run, an extra session, a stretch in the middle of the lifts.

export function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 100000) / 100000;
  };
}

type Ex = GeneratedSession["exercises"][number];
const ex = (name: string, sets: number, reps: string, regions: string[], target: string | null = null): Ex => ({
  name, sets, reps, target, cue: "Do it well.", is_new: false, regions,
});

const PUSH: Ex[] = [
  ex("Incline Barbell Bench Press", 4, "5-6", ["chest", "front_delts", "triceps"], "135 lb"),
  ex("Dumbbell Incline Press", 3, "8-10", ["chest", "front_delts"], "55 lb"),
  ex("Cable Lateral Raise", 3, "10-15", ["side_delts"], "15 lb"),
  ex("Tricep Pushdown", 3, "10-12", ["triceps"], "45 lb"),
  ex("Pallof Press", 3, "10", ["abs", "obliques"], "25 lb"),
];
const PULL: Ex[] = [
  ex("Bent Over Barbell Row", 4, "5-6", ["lats", "mid_back", "biceps"], "135 lb"),
  ex("Lat Pulldown", 3, "8-10", ["lats", "biceps"], "120 lb"),
  ex("Single Arm Rear Delt Cable Fly", 3, "10-12", ["rear_delts"], "15 lb"),
  ex("Barbell Curl", 3, "8-10", ["biceps"], "65 lb"),
  ex("Dead Bug", 3, "8 per side", ["abs"]),
];
const LEGS: Ex[] = [
  ex("Back Squat", 4, "5-6", ["quads", "glutes"], "185 lb"),
  ex("Romanian Deadlift", 3, "8-10", ["hamstrings", "glutes"], "135 lb"),
  ex("Bulgarian Split Squat", 3, "8-10", ["quads", "glutes"], "30 lb"),
  ex("Standing Calf Raise", 3, "10-12", ["calves"], "135 lb"),
];
const SHOULDERS: Ex[] = [
  ex("Barbell Shoulder Press", 4, "5-6", ["front_delts", "side_delts", "triceps"], "85 lb"),
  ex("Barbell Shrug", 3, "8-10", ["traps"], "155 lb"),
  ex("Hammer Curl", 3, "10", ["biceps", "forearms"], "30 lb"),
  ex("Overhead Cable Triceps Extension", 3, "10-12", ["triceps"], "25 lb"),
  ex("Side Plank", 3, "30s per side", ["obliques"]),
];
const MOBILITY: Ex[] = [ex("Couch Stretch", 2, "45s per side", ["quads"]), ex("90/90 Hip Stretch", 2, "60s per side", ["glutes"])];
const WARMUP: Ex[] = [ex("Leg Swing", 2, "15 per side", ["glutes"]), ex("A-Skip", 2, "20 m", ["calves"])];
const UPPER_ROTATION = [{ t: "Push — chest & triceps", e: PUSH, r: ["chest", "triceps"] }, { t: "Pull — back & biceps", e: PULL, r: ["lats", "mid_back"] }, { t: "Shoulders & arms", e: SHOULDERS, r: ["front_delts", "side_delts"] }];

export interface PlannerNoise {
  /** Chance per week of each mistake. */
  badDayPrefs?: number;
  runWithoutMiles?: number;
  dropLongRun?: number;
  extraSession?: number;
  stretchMidLift?: number;
}

export function makeFakePlanner(seed: number, noise: PlannerNoise = {}) {
  const rand = rng(seed);
  const calls: { planFrom: string; open: number; produced: number; extra: string }[] = [];
  const planner = async (contextJson: string, extra: string): Promise<GeneratedWeekPlan> => {
    const c = JSON.parse(contextJson) as PlannerContext & { program?: { run: { weeklyMiles: number; longRunMiles: number | null; intervals: string | null } } };
    const open = Math.max(0, c.daysRemaining - (c.fixedDays?.length ?? 0));
    const dowFrom = new Date(`${c.planFrom}T12:00:00`).getDay();
    const m = c.marathon;
    const prog = c.program;
    const recovery = c.recovery;
    const dose = c.strengthDose;
    const out: GeneratedSession[] = [];

    const target = m?.weeklyMileage ?? prog?.run.weeklyMiles ?? (recovery ? recovery.maxWeekMiles : 15);
    const longMiles = recovery ? null : m ? (m.isRaceWeek ? null : m.longRunMiles) : prog?.run.longRunMiles ?? null;
    let milesLeft = Math.max(0, target - (c.milesThisWeek ?? 0));
    let lifts = Math.min(dose.liftSessions, open);
    let heavy = Math.min(dose.heavyLower, lifts);

    const run = (title: string, type: string, miles: number | null, extras: Ex[] = [], legs = false, priority = 3): GeneratedSession => ({
      kind: "run", title, rationale: "Planned.", regions: [], preferred_dow: null, taxes_legs: legs, priority, miles,
      run: { run_type: type, structure: null }, exercises: extras,
    });
    if (longMiles && open >= 2 && !(noise.dropLongRun && rand() < noise.dropLongRun)) {
      out.push(run(`Long run — ${longMiles} mi`, "Long", longMiles, WARMUP, true, 1));
      milesLeft -= longMiles;
    }
    const quality = recovery ? null : prog ? prog.run.intervals : m && !m.isRaceWeek ? "MP" : m?.isRaceWeek ? "MP" : null;
    if (quality && out.length < open) {
      const miles = Math.min(7, Math.max(4, Math.round(milesLeft / 3)));
      if (heavy > 0) {
        out.push({ ...run(`${prog ? "Intervals" : "MP intervals"} + Lower (heavy)`, prog ? "Interval" : "Marathon Pace", miles, LEGS, true, 2), kind: "lift_and_run" });
        lifts--;
        heavy--;
      } else out.push(run(prog ? "Intervals" : "MP intervals", prog ? "Interval" : "Marathon Pace", miles, WARMUP, true, 2));
      milesLeft -= miles;
    }
    let u = Math.floor(rand() * 3);
    while (heavy > 0 && lifts > 0 && out.length < open) {
      out.push({ kind: "lift", title: "Lower (heavy)", rationale: "Planned.", regions: ["quads", "glutes"], preferred_dow: null, taxes_legs: true, priority: 3, miles: null, run: null, exercises: LEGS });
      heavy--;
      lifts--;
    }
    // Easy runs to cover the rest of the mileage, paired with lifts when days run short.
    const perEasy = recovery ? Math.min(recovery.maxRunMiles, 3) : 4;
    let easy = Math.max(0, Math.round(milesLeft / perEasy));
    while (out.length < open && (lifts > 0 || easy > 0)) {
      const slotsLeft = open - out.length;
      const upper = UPPER_ROTATION[u++ % 3];
      if (lifts > 0 && easy > 0 && lifts + easy > slotsLeft) {
        out.push({ kind: "lift_and_run", title: `Easy run + ${upper.t}`, rationale: "Planned.", regions: upper.r, preferred_dow: null, taxes_legs: false, priority: 4, miles: perEasy, run: { run_type: "Easy", structure: null }, exercises: upper.e });
        lifts--;
        easy--;
      } else if (lifts > 0) {
        out.push({ kind: "lift", title: upper.t, rationale: "Planned.", regions: upper.r, preferred_dow: null, taxes_legs: false, priority: 4, miles: null, run: null, exercises: upper.e });
        lifts--;
      } else {
        out.push(run("Easy run + mobility", "Easy", perEasy, MOBILITY, false, 5));
        easy--;
      }
    }
    while (out.length < open) {
      out.push({ kind: "active_recovery", title: "Walk + mobility & core", rationale: "Planned.", regions: [], preferred_dow: null, taxes_legs: false, priority: 8, miles: null, run: null, exercises: [ex("Walking", 1, "20-30 min", []), ...MOBILITY] });
    }

    // Day preferences: a sensible spread, long run last.
    const days = Array.from({ length: open }, (_, i) => (dowFrom + i) % 7);
    const order = [...out].sort((a, b) => (a.run?.run_type === "Long" ? 1 : 0) - (b.run?.run_type === "Long" ? 1 : 0));
    order.forEach((s, i) => (s.preferred_dow = days[i] ?? null));
    if (noise.badDayPrefs && rand() < noise.badDayPrefs) {
      // Crowd the hard sessions together, the long run first.
      const hard = out.filter((s) => s.taxes_legs);
      hard.forEach((s, i) => (s.preferred_dow = days[i] ?? null));
    }
    if (noise.runWithoutMiles && rand() < noise.runWithoutMiles) {
      const e = out.find((s) => s.kind === "lift_and_run" && s.run?.run_type === "Easy");
      if (e) {
        e.miles = null;
        e.run = { run_type: "", structure: null };
      }
    }
    if (noise.stretchMidLift && rand() < noise.stretchMidLift) {
      const l = out.find((s) => s.kind === "lift");
      if (l) l.exercises = [l.exercises[0], MOBILITY[0], ...l.exercises.slice(1)];
    }
    if (noise.extraSession && rand() < noise.extraSession) out.push({ ...out[out.length - 1], title: `${out[out.length - 1]?.title ?? "Extra"} (again)` });
    calls.push({ planFrom: c.planFrom, open, produced: out.length, extra });
    return { headline: "Simulated week", sessions: out };
  };
  return { planner, calls };
}
