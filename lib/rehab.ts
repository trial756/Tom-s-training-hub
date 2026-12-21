import { daysBetweenKeys, normalizeExerciseName } from "@/lib/format";
import type { MuscleRegion } from "@/lib/muscles";
import { patternOf } from "@/lib/planner/patterns";
import { prescribe, roleFromReps, type LiftTrend } from "@/lib/planner/progression";
import type { PlanExercise, PlanSession } from "@/lib/planner/types";

// ── Achilles rehab, Phase 1 (Tom, Dec 2026) ───────────────────────────
//
// Running is out for 2–3 weeks. Every day: Achilles isometrics. Mon / Wed /
// Fri: ankle, knee and hip strength. Tue / Thu / Sat: easy bike or
// elliptical, balance, and seated or supported upper-body lifting (Tom's
// choice: keep upper body, nothing standing and heavy that loads the calf).
// Sunday: rest or an easy flat walk. The programme is fixed, so while it's on
// the week is built here in code — no AI call, no mileage — and every session
// is pinned to its day.
//
// Daily 0–10 ratings drive it: a morning 2+ points worse than baseline cuts
// that day's rehab volume by a third, Phase 2 is flagged when its criteria
// are met, and a heel that hasn't settled by week 3–4 (or is getting worse)
// is flagged for a sports physio. Heel pain at the end of a work shift is
// tracked too: when it keeps coming in at 4+ the workday is the problem, so
// the card says to change footwear and work setup — the rehab stays as is.

export type RehabCardio = "bike" | "elliptical" | "pool";

export interface RehabState {
  active: boolean;
  condition: "achilles";
  phase: 1;
  /** First day of the programme (YYYY-MM-DD). */
  startedOn: string;
  /** Last day, once it's over. */
  endedOn?: string | null;
  /** What he can get to, rotated across the cardio days. */
  cardio: RehabCardio[];
}

export interface RehabCheckin {
  day: string;
  /** Morning stiffness, first steps (0–10). */
  stiffness: number | null;
  /** Pain during the isometrics (0–10). */
  iso_pain: number | null;
  /** Pain the morning after a strength day (0–10). */
  next_morning_pain: number | null;
  walking_pain_free: boolean | null;
  /** Pain doing 10 single-leg calf raises on flat ground (0–10), when tested. */
  calf_raise_test: number | null;
  /** Heel pain at the end of a work shift (0–10); blank on days off. */
  shift_pain?: number | null;
}

export const REHAB_KEY = "rehab";

/** Whether the programme covers any of this training week (its Sunday), and which week of it it is. */
export function rehabForWeek(state: RehabState | null | undefined, weekStart: string): { week: number } | null {
  if (!state) return null;
  if (state.startedOn > addDays(weekStart, 6)) return null;
  if (state.endedOn ? state.endedOn < weekStart : !state.active) return null;
  return { week: rehabWeekOf(state, weekStart < state.startedOn ? state.startedOn : weekStart) };
}

/** The days of a week, from `from` on, that the programme covers. */
export function rehabDays(state: RehabState | null | undefined, weekDates: string[], from: string): string[] {
  return weekDates.filter((d) => d >= from && rehabOn(state, d));
}

/** Whether the programme covers this day. */
export function rehabOn(state: RehabState | null | undefined, date: string): boolean {
  if (!state || date < state.startedOn) return false;
  return state.endedOn ? date <= state.endedOn : state.active;
}

/** Week of the programme a date falls in (1 = the week it started). */
export const rehabWeekOf = (state: RehabState, date: string) =>
  Math.floor(daysBetweenKeys(addDays(state.startedOn, -dow(state.startedOn)), date) / 7) + 1;

const CALF: MuscleRegion[] = ["calves"];
const ex = (name: string, sets: number, reps: string, cue: string, regions: MuscleRegion[], note: string | null = null): PlanExercise => ({
  name,
  sets,
  reps,
  target: null,
  cue,
  isNew: false,
  regions,
  note,
  rehab: true,
});

const PAIN_RULE = "Pain stays at 3/10 or below and usually eases during the set.";

/** The daily isometric: both legs in week 1, single leg (or a dumbbell) from week 2. */
export function isometric(week: number): PlanExercise {
  return week <= 1
    ? ex(
        "Calf Raise Isometric Hold",
        5,
        "45s",
        `On flat ground, rise about halfway onto your toes and hold at ~70% effort. 2 min rest between holds. ${PAIN_RULE} If it's easier, do 2–3 of the 5 as the seated bent-knee version (weight on your knees, press to mid-range).`,
        CALF,
        "Both legs · ~70% effort · 2 min rest"
      )
    : ex(
        "Single-Leg Calf Raise Isometric Hold",
        5,
        "45s per side",
        `On flat ground, rise about halfway onto your toes on one leg and hold at ~70% effort (or both legs holding a dumbbell). 2 min rest between holds. ${PAIN_RULE} The seated bent-knee version can replace 2–3 holds.`,
        CALF,
        "Single leg (or both legs + dumbbell) · ~70% effort · 2 min rest"
      );
}

function jointStrength(week: number): PlanExercise[] {
  return [
    isometric(week),
    ex("Tibialis Raise", 3, "15-20", "Back against a wall, heels on the floor; lift your toes, controlled up and down.", ["calves"]),
    ex("Banded Ankle Inversion", 3, "15", "Seated, band around the forefoot; turn the sole inward against the band, slow both ways.", ["calves"]),
    ex("Banded Ankle Eversion", 3, "15", "Seated, band around the forefoot; turn the sole outward against the band, slow both ways.", ["calves"]),
    ex("Short Foot", 3, "10 (5s hold)", "Pull the ball of the foot toward the heel to lift the arch without curling the toes; hold 5 seconds.", ["calves"]),
    // Toe yoga — named so it isn't sorted as a cool-down stretch (lib/planner/blocks.ts).
    ex("Big-Toe Lifts", 2, "10 each way", "Toe yoga: lift the big toe while the others stay down, then reverse.", ["calves"]),
    ex(
      "Spanish Squat Hold",
      5,
      "30-45s",
      "Heavy band behind both knees, anchored in front; sit back with shins vertical and hold. Loads the quads hard with almost no ankle bend.",
      ["quads"]
    ),
    ex(
      "Heel-Elevated Box Squat",
      3,
      "8-10",
      "Heels on a wedge, stance a little wide; 3 seconds down to a box at parallel, stand up. No deep ankle bend.",
      ["quads", "glutes"],
      "3 s down · to parallel"
    ),
    ex("Terminal Knee Extension", 3, "15", "Band behind the knee, anchored in front; straighten the knee fully and squeeze the quad.", ["quads"]),
    ex("Single-Leg Glute Bridge", 3, "10 per side", "Drive through the heel and squeeze 2 seconds at the top.", ["glutes", "hamstrings"]),
    ex("Side Plank with Top-Leg Raise", 3, "8-10 per side", "Side plank from the forearm; raise the top leg slowly and lower it.", ["glutes", "obliques"]),
    ex("Single-Leg Romanian Deadlift", 3, "8 per side", "Light, slight knee bend; hinge at the hip, back flat, reach the free leg back. Trains balance too.", ["hamstrings", "glutes"]),
  ];
}

const CARDIO: Record<RehabCardio, PlanExercise> = {
  bike: ex(
    "Stationary Bike — Easy",
    1,
    "30-45 min",
    "Pedal under your arch or midfoot, not the ball of the foot; seat slightly high. Easy conversational effort, stay seated, no hard climbs.",
    ["quads"]
  ),
  elliptical: ex(
    "Elliptical — Easy",
    1,
    "30-45 min",
    "Easy conversational effort, heels staying down. Only while it's pain-free; switch to the bike if the heel complains.",
    ["quads"]
  ),
  pool: ex(
    "Swim or Deep-Water Running — Easy",
    1,
    "30-45 min",
    "Easy conversational effort; a float belt for deep-water running. Don't push hard off the walls.",
    ["lats"]
  ),
};

function balance(week: number): PlanExercise {
  const progression =
    week <= 1 ? "Eyes open." : week === 2 ? "Eyes closed." : "Eyes closed on a pillow or foam pad, then add head turns.";
  return ex("Single-Leg Balance", 3, "30-45s per side", `Stand on one leg, soft knee, after the cardio. ${progression}`, ["calves"]);
}

// Seated or supported only: nothing standing and heavy that loads the calf.
const UPPER: { title: string; regions: MuscleRegion[]; lifts: [string, number, string, string][] }[] = [
  {
    title: "Seated pull",
    regions: ["lats", "mid_back", "rear_delts", "biceps"],
    lifts: [
      ["Chest-Supported Row", 4, "6-8", "Chest on the pad, feet light on the floor; pull the elbows back, pause."],
      ["Lat Pulldown", 3, "8-10", "Seated, thighs under the pad; pull to the upper chest, elbows down."],
      ["Narrow Grip Horizontal Cable Pull", 3, "10-12", "Seated; pull to the stomach, shoulders down and back."],
      ["Rear Delt Fly", 3, "12-15", "Reverse pec dec, seated; sweep the arms back, lead with the elbows."],
      ["Incline Dumbbell Curl", 3, "10-12", "Seated on an incline bench, arms hanging; curl without swinging."],
    ],
  },
  {
    title: "Supported push",
    regions: ["chest", "front_delts", "triceps"],
    lifts: [
      ["Incline Barbell Bench Press", 4, "5-6", "Feet flat but relaxed, no leg drive through the toes; lower to the upper chest."],
      ["Machine Incline Press", 3, "8-10", "Seated, back on the pad; press and control the return."],
      ["Pec Dec Fly", 3, "10-12", "Seated; bring the handles together with a slight elbow bend."],
      ["EZ-Bar Skull Crusher", 3, "8-10", "Lying on a bench; lower to the forehead, elbows still."],
      ["Cable Lateral Raise", 3, "12-15", "Seated on a bench beside the cable; raise to shoulder height."],
    ],
  },
  {
    title: "Seated shoulders & arms",
    regions: ["front_delts", "side_delts", "rear_delts", "biceps", "triceps"],
    lifts: [
      ["Seated Dumbbell Shoulder Press", 4, "6-8", "Back supported on an upright bench; press overhead, ribs down."],
      ["Cable Lateral Raise", 3, "12-15", "Seated on a bench beside the cable; raise to shoulder height."],
      ["Rear Delt Fly", 3, "12-15", "Reverse pec dec, seated; sweep the arms back, lead with the elbows."],
      ["Incline Dumbbell Curl", 3, "10-12", "Seated on an incline bench, arms hanging; curl without swinging."],
      ["Overhead Cable Triceps Extension", 3, "10-12", "Seated facing away from the cable; extend overhead, elbows in."],
    ],
  },
];

function upperLifts(index: number, trends: Map<string, LiftTrend>) {
  const day = UPPER[index % UPPER.length];
  const exercises = day.lifts.map(([name, sets, reps, cue]) => {
    const base: PlanExercise = { name, sets, reps, target: null, cue, isNew: false, regions: [] };
    const trend = trends.get(normalizeExerciseName(name));
    const role = roleFromReps(reps, patternOf(name));
    const p = trend && role ? prescribe(trend, role) : null;
    return p ? { ...base, reps: p.reps, target: `${p.target} lb`, note: p.basis } : base;
  });
  return { title: day.title, regions: day.regions, exercises };
}

function addDays(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}
const dow = (key: string) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

/**
 * The programme's sessions for the given days of a week, each pinned to its
 * date. `trends` loads the upper-body lifts by the usual progression rules;
 * `knownNames` (every exercise ever logged) decides the "new" tags.
 */
export function rehabSessions(
  state: RehabState,
  dates: string[],
  opts: { trends?: Map<string, LiftTrend>; knownNames?: Set<string> } = {}
): PlanSession[] {
  const trends = opts.trends ?? new Map();
  const known = opts.knownNames;
  const sessions: PlanSession[] = [];
  const cardio = state.cardio.length ? state.cardio : (["bike"] as RehabCardio[]);
  for (const date of dates) {
    if (!rehabOn(state, date)) continue;
    const week = rehabWeekOf(state, date);
    const d = dow(date);
    const base = {
      id: `rehab-${date}`,
      fixedDate: date,
      priority: 1,
      preferredDow: d,
      taxesLegs: false,
      miles: null,
      run: null,
    };
    let s: PlanSession;
    if (d === 0) {
      s = {
        ...base,
        kind: "active_recovery",
        title: "Rest or easy walk · isometrics",
        rationale: "Achilles Phase 1: rest, or an easy flat walk. The daily isometrics still happen.",
        regions: ["calves"],
        exercises: [isometric(week), ex("Easy Flat Walk", 1, "20-30 min", "Flat ground, easy pace, supportive shoes. Optional.", ["calves"])],
      };
    } else if (d % 2 === 1) {
      s = {
        ...base,
        kind: "lift",
        title: "Ankle, knee & hip strength",
        rationale:
          "Achilles Phase 1: isometrics, then ankle, knee and hip strength. Controlled tempo, heels at floor level or above, no deep ankle bend.",
        regions: ["calves", "quads", "glutes", "hamstrings"],
        exercises: jointStrength(week),
      };
    } else {
      // Tue / Thu / Sat: cardio rotates through what he can get to; the upper
      // day rotates pull → push → shoulders & arms.
      const slot = (d - 2) / 2; // 0, 1, 2
      const index = (week - 1) * 3 + slot;
      const machine = cardio[index % cardio.length];
      const upper = upperLifts(slot, trends);
      s = {
        ...base,
        kind: "lift",
        title: `Easy ${machine === "bike" ? "bike" : machine === "elliptical" ? "elliptical" : "swim"} + balance · ${upper.title.toLowerCase()}`,
        rationale:
          "Achilles Phase 1: 30–45 min easy cardio, 10 min balance, then upper body seated or supported — nothing standing and heavy that loads the calf.",
        regions: ["calves", ...upper.regions],
        exercises: [isometric(week), CARDIO[machine], balance(week), ...upper.exercises],
      };
    }
    sessions.push({
      ...s,
      exercises: s.exercises.map((e) => ({ ...e, isNew: known ? !known.has(normalizeExerciseName(e.name)) : false })),
    });
  }
  return sessions;
}

// ── The daily ratings ─────────────────────────────────────────────────

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** Baseline: the median of the first three mornings' stiffness. Null until there are three. */
export function rehabBaseline(checkins: RehabCheckin[]): number | null {
  const first = [...checkins]
    .sort((a, b) => a.day.localeCompare(b.day))
    .map((c) => c.stiffness)
    .filter((v): v is number => v != null)
    .slice(0, 3);
  return first.length >= 3 ? median(first) : null;
}

/**
 * A morning 2 or more points worse than baseline (morning stiffness, or pain
 * the morning after a strength day) cuts the day's rehab volume by a third.
 */
export function volumeCut(today: RehabCheckin | null | undefined, baseline: number | null): string | null {
  if (!today || baseline == null) return null;
  const parts: string[] = [];
  if (today.stiffness != null && today.stiffness >= baseline + 2) parts.push(`stiffness ${today.stiffness}/10`);
  if (today.next_morning_pain != null && today.next_morning_pain >= baseline + 2) parts.push(`pain ${today.next_morning_pain}/10 after yesterday's strength`);
  return parts.length ? `Rehab volume cut by a third today: ${parts.join(" and ")} vs your baseline of ${baseline}.` : null;
}

const scaleNumbers = (reps: string, f: number) => reps.replace(/\d+/g, (n) => String(Math.max(5, Math.round((Number(n) * f) / 5) * 5)));

/** The session with its rehab work cut to about two thirds: 3 sets → 2, 45 s holds → 30, 30–45 min → 20–30. */
export function cutVolume(session: PlanSession, factor = 2 / 3): PlanSession {
  return {
    ...session,
    exercises: session.exercises.map((e) => {
      if (!e.rehab) return e;
      // A count with a hold in brackets ("10 (5s hold)") is reps: it loses sets, not reps.
      if (/\d\s*(s|sec|min)\b/i.test(e.reps.replace(/\s*\(.*\)/, ""))) {
        return { ...e, sets: e.sets > 1 ? Math.max(1, Math.round(e.sets * factor)) : e.sets, reps: scaleNumbers(e.reps.replace(/\s*\(.*\)/, ""), factor) + (e.reps.match(/\s*\(.*\)/)?.[0] ?? "") };
      }
      return { ...e, sets: Math.max(1, Math.round(e.sets * factor)) };
    }),
  };
}

export interface Phase2Criterion {
  label: string;
  met: boolean;
  detail: string;
}

/** The four Phase 2 criteria, judged on the ratings so far. */
export function phase2Criteria(state: RehabState, checkins: RehabCheckin[], today: string): Phase2Criterion[] {
  const sorted = [...checkins].sort((a, b) => a.day.localeCompare(b.day));
  const latest = <K extends keyof RehabCheckin>(k: K) => [...sorted].reverse().find((c) => c[k] != null)?.[k] ?? null;

  const lastWeek = sorted.filter((c) => c.stiffness != null && daysBetweenKeys(c.day, today) < 7 && c.day <= today);
  const stiff = latest("stiffness") as number | null;
  const dropping = lastWeek.length >= 4 && slope(lastWeek.map((c) => [daysBetweenKeys(today, c.day), c.stiffness!])) < 0 && lastWeek[lastWeek.length - 1].stiffness! < lastWeek[0].stiffness!;
  // Single-leg holds start in week 2.
  const slIso = [...sorted].reverse().find((c) => c.iso_pain != null && rehabWeekOf(state, c.day) >= 2)?.iso_pain ?? null;
  const test = latest("calf_raise_test") as number | null;
  const walking = latest("walking_pain_free") as boolean | null;

  return [
    {
      label: "Morning stiffness 2/10 or less, or dropping for a week",
      met: (stiff != null && stiff <= 2) || dropping,
      detail: stiff == null ? "Not rated yet" : dropping ? `${stiff}/10 and dropping` : `${stiff}/10`,
    },
    {
      label: "Single-leg isometric holds 2/10 or less",
      met: slIso != null && slIso <= 2,
      detail: slIso == null ? "From week 2" : `${slIso}/10`,
    },
    {
      label: "10 single-leg calf raises on flat ground at 3/10 or less",
      met: test != null && test <= 3,
      detail: test == null ? "Not tested yet" : `${test}/10`,
    },
    {
      label: "Everyday walking pain-free",
      met: walking === true,
      detail: walking == null ? "Not answered yet" : walking ? "Yes" : "Not yet",
    },
  ];
}

/** When to see a sports physio: not settled after 3–4 weeks, or getting worse. */
export function physioFlag(state: RehabState, checkins: RehabCheckin[], today: string, criteria: Phase2Criterion[]): string | null {
  const baseline = rehabBaseline(checkins);
  // The last three mornings of the past week, after the three that set the baseline.
  const rated = [...checkins].filter((c) => c.stiffness != null).sort((a, b) => a.day.localeCompare(b.day));
  const recent = rated
    .slice(3)
    .filter((c) => c.day <= today && daysBetweenKeys(c.day, today) < 7)
    .slice(-3)
    .map((c) => c.stiffness!);
  const avg = recent.length === 3 ? recent.reduce((a, b) => a + b, 0) / 3 : null;
  if (baseline != null && avg != null && avg >= baseline + 2) {
    return `Morning stiffness has averaged ${avg.toFixed(1)}/10 over the last three mornings against a baseline of ${baseline} — it's getting worse. Time to have a sports physio look at the heel.`;
  }
  const days = daysBetweenKeys(state.startedOn, today);
  if (days >= 21 && !criteria.every((c) => c.met)) {
    const stiffnessSettling = criteria[0].met;
    if (days >= 28 || !stiffnessSettling) {
      return `${Math.floor(days / 7)} weeks in and the heel hasn't settled. Time to have a sports physio take a look.`;
    }
  }
  return null;
}

/** End-of-shift heel pain at this or above counts as the workday overloading the tendon. */
export const SHIFT_PAIN_LIMIT = 4;

/**
 * The workday is too much for the tendon: the last two end-of-shift ratings
 * (within 10 days) both at 4/10 or higher. The fix is footwear and work
 * setup, not the rehab — so this never cuts volume or flags the physio.
 */
export function workFlag(checkins: RehabCheckin[], today: string): string | null {
  const shifts = checkins
    .filter((c) => c.shift_pain != null && c.day <= today && daysBetweenKeys(c.day, today) < 10)
    .sort((a, b) => a.day.localeCompare(b.day))
    .slice(-2)
    .map((c) => c.shift_pain!);
  if (shifts.length < 2 || shifts.some((v) => v < SHIFT_PAIN_LIMIT)) return null;
  return (
    `Heel pain at the end of your shift keeps coming in at ${SHIFT_PAIN_LIMIT}+/10 (${shifts.join(", ")}). ` +
    "The workday is too much for the tendon right now — change your footwear and work setup before touching the rehab: " +
    "cushioned shoes with the heel lift and a soft heel back, an anti-fatigue mat where you stand, and sit or shift " +
    "weight off that leg when you can. The rehab stays as it is."
  );
}

function slope(points: [number, number][]): number {
  const n = points.length;
  const mx = points.reduce((a, p) => a + p[0], 0) / n;
  const my = points.reduce((a, p) => a + p[1], 0) / n;
  const num = points.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0);
  const den = points.reduce((a, p) => a + (p[0] - mx) ** 2, 0);
  return den ? num / den : 0;
}

/** Things to avoid during Phase 1, shown on the card. */
export const PHASE1_AVOID = [
  "Calf stretching and heel drops off a step",
  "Deep heels-flat squats and deep lunges",
  "Barefoot walking on hard floors",
  "Shoes with a stiff heel back that presses on the spot",
  "Taking stairs two at a time",
  "Rowing, stair climbers, jumping and hills",
];

/** One paragraph for the AI coaching while the programme is on, else null. */
export function rehabCoachingNote(state: RehabState | null | undefined, today: string): string | null {
  if (!rehabOn(state, today)) return null;
  const week = rehabWeekOf(state!, today);
  return (
    `The athlete is in Achilles rehab, Phase 1 (week ${week}, since ${state!.startedOn}): no running. Daily calf isometrics ` +
    "(5 × 45 s at ~70%, pain ≤3/10), ankle/knee/hip strength Mon/Wed/Fri, easy bike or elliptical + balance + seated or " +
    "supported upper body Tue/Thu/Sat, rest or an easy walk Sunday. Coach to that: protect the Achilles, praise doing the " +
    "rehab, keep pain ≤3/10. Never suggest running, jumping, hills, calf stretching, deep heels-flat squats or lunges, or " +
    "standing heavy lifts that load the calf. If a run was logged, say plainly that Phase 1 has no running and ask how the " +
    "heel felt — no pace judgement. Upper-body lifting is judged as usual."
  );
}

export const HEEL_LIFT_NOTE = "Keep the 0.5–1 cm heel lift in your everyday shoes.";
