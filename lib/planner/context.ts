import { fixedSessionsFor, recoveryCapsFor } from "@/lib/planner/raceDays";
import { programFor } from "@/lib/planner/program";
import { patternOf } from "@/lib/planner/patterns";
import { daysBetweenKeys, localDateKey, normalizeExerciseName, shiftDays, startOfLocalDay, startOfWeekSunday } from "@/lib/format";
import { MUSCLE_LABELS, MUSCLE_REGIONS, type MuscleRegion } from "@/lib/muscles";
import { buildExerciseLookup, computeMuscleActivity, type ExerciseLookup } from "@/lib/muscleCoverage";
import { blockForWeek, DEFAULT_GOALS, goalPaceSeconds, type Goal } from "@/lib/goals";
import { strengthDoseFor } from "@/lib/planner/strength";
import { liftTrends } from "@/lib/planner/progression";
import { progressReport } from "@/lib/planner/strengthRules";
import type { LiftAnchor, PlannerContext, RegionSnapshot } from "@/lib/planner/types";

/** A region counts as neglected once it's gone this long without direct work. */
const STALE_DAYS = 7;
/** How far back cadence is inferred from. */
const CADENCE_WEEKS = 4;

export interface PlannerSourceRow {
  logged_at: string;
  exercises?: { name?: string | null; sets?: { reps?: number | null; weight?: number | null }[] | null }[] | null;
  muscle_groups?: string[] | null;
  summary?: string | null;
}

export interface PlannerRunRow {
  logged_at: string;
  distance_miles?: number | null;
  run_type?: string | null;
  summary?: string | null;
  feel?: string | null;
}

/**
 * Assembles the facts the week generator plans against. Everything here is
 * computed, never inferred by the model — it should only have to decide what
 * to do, not work out what already happened.
 */
export function buildPlannerContext(opts: {
  workouts: PlannerSourceRow[];
  runs: PlannerRunRow[];
  exerciseMuscles: { key: string; primary_muscles?: unknown; secondary_muscles?: unknown }[];
  today?: Date;
  /**
   * Any day in the week being planned, when that isn't the current week —
   * the strip plans the next week ahead of time. Staleness and anchors stay
   * measured from `today`; mileage, marathon position and days remaining
   * follow the planned week.
   */
  weekOf?: Date;
  /** What the training is for (the goals table); defaults to DEFAULT_GOALS. */
  goals?: Goal[];
  /** Sessions still scheduled before the planned week starts. */
  plannedBeforeWeek?: NonNullable<PlannerContext["plannedBeforeWeek"]>["sessions"];
}): PlannerContext {
  const today = startOfLocalDay(opts.today ?? new Date());
  const todayKey = localDateKey(today);
  const currentWeekStartKey = localDateKey(startOfWeekSunday(today));
  const weekStartDate = startOfWeekSunday(opts.weekOf ?? today);
  const weekEndDate = shiftDays(weekStartDate, 6);
  const weekStart = localDateKey(weekStartDate);
  const weekEnd = localDateKey(weekEndDate);

  const lookup: ExerciseLookup = buildExerciseLookup(opts.exerciseMuscles);

  // ── Muscle picture over a rolling fortnight ───────────────────────────
  const windowStart = shiftDays(today, -13);
  const inWindow = (iso: string) => localDateKey(new Date(iso)) >= localDateKey(windowStart);

  const windowWorkouts = opts.workouts.filter((w) => inWindow(w.logged_at));
  const windowRuns = opts.runs.filter((r) => inWindow(r.logged_at));
  const activity = computeMuscleActivity(windowWorkouts, windowRuns, lookup, today);

  const regions: RegionSnapshot[] = MUSCLE_REGIONS.map((region) => ({
    region,
    label: MUSCLE_LABELS[region],
    daysSince: activity[region].daysSince,
    primarySets: activity[region].primarySets,
    secondarySets: activity[region].secondarySets,
    sessions: activity[region].sessions,
    runMiles: Math.round(activity[region].runMiles * 10) / 10,
  }));

  // Never trained, or stale, or only ever hit as a bystander.
  const neglected = regions
    .filter((r) => r.daysSince == null || r.daysSince >= STALE_DAYS || r.primarySets === 0)
    .sort((a, b) => (b.daysSince ?? 999) - (a.daysSince ?? 999))
    .map((r) => r.label);

  // ── This week so far ──────────────────────────────────────────────────
  const thisWeek = (iso: string) => {
    const key = localDateKey(new Date(iso));
    return key >= weekStart && key <= weekEnd;
  };

  const loggedThisWeek = [
    ...opts.workouts.filter((w) => thisWeek(w.logged_at)).map((w) => ({
      date: localDateKey(new Date(w.logged_at)),
      kind: "workout" as const,
      summary: w.summary || (w.muscle_groups ?? []).join(", ") || "Workout",
    })),
    ...opts.runs.filter((r) => thisWeek(r.logged_at)).map((r) => ({
      date: localDateKey(new Date(r.logged_at)),
      kind: "run" as const,
      summary: r.summary || `${r.run_type ?? "Run"}${r.distance_miles ? ` ${r.distance_miles}mi` : ""}`,
    })),
  ].sort((a, b) => a.date.localeCompare(b.date));

  const milesThisWeek =
    Math.round(
      opts.runs.filter((r) => thisWeek(r.logged_at)).reduce((sum, r) => sum + (Number(r.distance_miles) || 0), 0) * 10
    ) / 10;

  // ── What the week is for, from the goals ──────────────────────────────
  // A race build sets `marathon` (the name predates goals: it's whichever
  // race this week builds toward); recovery, focus and base weeks leave it null.
  const blockInfo = blockForWeek(opts.goals?.length ? opts.goals : DEFAULT_GOALS, weekStart, todayKey);
  const marathon = blockInfo.race;
  const g = blockInfo.goal;
  const block: PlannerContext["block"] = {
    kind: blockInfo.kind,
    summary: blockInfo.summary,
    goal: g
      ? {
          title: g.title,
          kind: g.kind,
          date: g.date,
          priority: g.priority,
          distanceMi: g.distance_mi ?? null,
          goalPace: goalPaceSeconds(g),
          focus: g.focus ?? null,
          notes: g.notes ?? null,
        }
      : null,
    upcoming: blockInfo.upcoming,
  };

  // ── Cadence, inferred rather than assumed ─────────────────────────────
  // Complete weeks only: planning next week early mustn't count the current,
  // half-finished week as a full one and drag the average down.
  const cadenceEndKey = weekStart < currentWeekStartKey ? weekStart : currentWeekStartKey;
  const cadenceStart = shiftDays(startOfWeekSunday(new Date(`${cadenceEndKey}T12:00:00Z`)), -CADENCE_WEEKS * 7);
  const cadenceKey = localDateKey(cadenceStart);
  const distinctDays = (rows: { logged_at: string }[]) =>
    new Set(rows.map((r) => localDateKey(new Date(r.logged_at))).filter((d) => d >= cadenceKey && d < cadenceEndKey)).size;

  const liftDaysPerWeek = Math.max(1, Math.round(distinctDays(opts.workouts) / CADENCE_WEEKS));
  const runDaysPerWeek = Math.max(1, Math.round(distinctDays(opts.runs) / CADENCE_WEEKS));

  // Actual recent volume. The plan's target says what the block wants; this
  // says what the athlete is currently built for, and the gap between them
  // is what stops the planner prescribing an unsafe jump.
  const cadenceRuns = opts.runs.filter((r) => {
    const d = localDateKey(new Date(r.logged_at));
    return d >= cadenceKey && d < cadenceEndKey;
  });
  const cadenceMiles = cadenceRuns.reduce((sum, r) => sum + (Number(r.distance_miles) || 0), 0);
  const avgWeeklyMiles = Math.round((cadenceMiles / CADENCE_WEEKS) * 10) / 10;
  const typicalRunMiles = cadenceRuns.length
    ? Math.max(2, Math.round((cadenceMiles / cadenceRuns.length) * 10) / 10)
    : 3;

  // ── Strength anchors: what to progress from ───────────────────────────
  const lifts = new Map<string, { name: string; counts: Map<string, number>; top: number | null; last: string | null; days: Set<string> }>();
  for (const workout of opts.workouts) {
    const day = localDateKey(new Date(workout.logged_at));
    for (const exercise of workout.exercises ?? []) {
      const key = normalizeExerciseName(exercise?.name ?? "");
      if (!key) continue;
      const top = Math.max(0, ...(exercise?.sets ?? []).map((s) => Number(s?.weight) || 0));
      if (!lifts.has(key)) lifts.set(key, { name: exercise!.name!, counts: new Map(), top: null, last: null, days: new Set() });
      const entry = lifts.get(key)!;
      entry.counts.set(exercise!.name!, (entry.counts.get(exercise!.name!) ?? 0) + 1);
      entry.days.add(day);
      if (!entry.last || day > entry.last) {
        entry.last = day;
        entry.top = top > 0 ? top : null;
      }
    }
  }

  const anchors: LiftAnchor[] = Array.from(lifts.entries())
    .map(([key, entry]) => {
      const display = Array.from(entry.counts.entries()).sort((a, b) => b[1] - a[1])[0][0];
      const tags = lookup.get(key);
      return {
        name: display,
        lastTopSet: entry.top,
        lastDate: entry.last,
        sessions: entry.days.size,
        regions: [...(tags?.primary ?? []), ...(tags?.secondary ?? [])] as MuscleRegion[],
      };
    })
    .sort((a, b) => b.sessions - a.sessions || (b.lastDate ?? "").localeCompare(a.lastDate ?? ""))
    .slice(0, 20);

  // ── Recent sessions and readiness ─────────────────────────────────────
  const byNewest = <T extends { logged_at: string }>(rows: T[]) =>
    [...rows].sort((a, b) => b.logged_at.localeCompare(a.logged_at));

  const recentRuns = byNewest(windowRuns).slice(0, 8).map((r) => ({
    date: localDateKey(new Date(r.logged_at)),
    type: r.run_type ?? null,
    miles: r.distance_miles != null ? Number(r.distance_miles) : null,
    feel: r.feel ?? null,
  }));

  const recentLifts = byNewest(windowWorkouts).slice(0, 5).map((w) => ({
    date: localDateKey(new Date(w.logged_at)),
    summary: w.summary || (w.muscle_groups ?? []).join(", ") || "Workout",
    exercises: (w.exercises ?? []).map((e) => e?.name ?? "").filter(Boolean),
  }));

  const adjustments: string[] = [];
  const lastWeekKey = localDateKey(shiftDays(today, -7));
  const roughRuns = recentRuns.filter((r) => r.date >= lastWeekKey && /tough|rough/i.test(r.feel ?? "")).length;
  if (roughRuns >= 2) {
    adjustments.push(
      `${roughRuns} runs in the last 7 days felt tough or rough — accumulated fatigue. Swap the heavy lower session ` +
        "for single-leg control and calves at moderate load this week, and keep every easy run genuinely easy."
    );
  }
  const lastRun = recentRuns[0];
  if (lastRun && /rough/i.test(lastRun.feel ?? "") && daysBetweenKeys(lastRun.date, todayKey) <= 1) {
    adjustments.push("The most recent run felt rough. Open the week gently — no leg-taxing work in the first two days.");
  }
  if (marathon && avgWeeklyMiles > 0 && marathon.weeklyMileage >= avgWeeklyMiles * 1.3) {
    adjustments.push(
      `This week's mileage target (${marathon.weeklyMileage}mi) is well above recent volume (${avgWeeklyMiles}mi/wk). ` +
        "The running is the bigger stress this week: keep lower-body lifting at the dose's minimum — same load, fewer sets."
    );
  }
  const lowerStale = regions.filter(
    // primarySets counts lifting only — run miles credit these regions separately.
    (r) => ["quads", "hamstrings", "glutes", "calves"].includes(r.region) && r.primarySets === 0
  );
  if (lowerStale.length) {
    adjustments.push(
      `No direct lifting for ${lowerStale.map((r) => r.label.toLowerCase()).join(", ")} in the last two weeks (running aside). ` +
        "Bring lower-body strength back in at moderate load before going heavy."
    );
  }

  // Lift trends over the whole history window: what's climbing, what's stuck.
  const progress = progressReport(liftTrends(opts.workouts, today));
  const fatigued =
    roughRuns >= 2 || (!!marathon && avgWeeklyMiles > 0 && marathon.weeklyMileage >= avgWeeklyMiles * 1.3);

  // Recovery weeks: run limits by race distance and how long ago it was.
  const recoveryCaps =
    blockInfo.kind === "recovery" && g ? recoveryCapsFor(g.date, g.distance_mi ?? 26.2, weekStart) : null;

  // Focus weeks: where the standing programme is this week.
  const program = programFor(opts.goals?.length ? opts.goals : DEFAULT_GOALS, weekStart, todayKey);

  const strengthDose = strengthDoseFor({
    marathon,
    block: { kind: block.kind, focus: block.goal?.focus ?? null },
    liftDaysPerWeek,
    recoveryPhase: recoveryCaps?.phase ?? null,
    program,
  });

  // Today is already spoken for once anything is logged on it — a replan
  // starts tomorrow rather than handing out a second session for today.
  const todayLogged =
    opts.workouts.some((w) => localDateKey(new Date(w.logged_at)) === todayKey) ||
    opts.runs.some((r) => localDateKey(new Date(r.logged_at)) === todayKey);
  const firstOpenKey = todayLogged ? localDateKey(shiftDays(today, 1)) : todayKey;
  const fromKey = firstOpenKey > weekStart ? firstOpenKey : weekStart;
  const daysRemaining = Math.max(0, daysBetweenKeys(fromKey, weekEnd) + 1);

  // Gym days already banked this week come off the dose, so a midweek replan
  // plans what's left rather than squeezing a full week into the remaining days.
  const liftDaysDone = new Set(
    opts.workouts.map((w) => localDateKey(new Date(w.logged_at))).filter((d) => d >= weekStart && d < fromKey)
  ).size;
  // Days pinned in code (race day, the shakeout, the no-run days after):
  // the model plans the other days only.
  const weekDates = Array.from({ length: 7 }, (_, i) => localDateKey(shiftDays(weekStartDate, i)));
  const fixedDays = fixedSessionsFor(opts.goals?.length ? opts.goals : DEFAULT_GOALS, weekDates)
    .filter((s) => (s.fixedDate ?? "") >= fromKey)
    .map((s) => ({ date: s.fixedDate!, title: s.title }));
  const openDays = Math.max(0, daysRemaining - fixedDays.length);

  // Heavy leg days and quality runs already done this week come off too (Dec
  // 2026 simulation: a replan after a missed day planned a second MP +
  // heavy-legs session three days after the first, right before the long run).
  const legDaysDone = new Set(
    opts.workouts
      .filter((w) => {
        const d = localDateKey(new Date(w.logged_at));
        return d >= weekStart && d < fromKey && (w.exercises ?? []).filter((e) => ["squat", "hinge"].includes(patternOf(e?.name ?? ""))).length >= 2;
      })
      .map((w) => localDateKey(new Date(w.logged_at)))
  ).size;
  const qualityDone = opts.runs.filter((r) => {
    const d = localDateKey(new Date(r.logged_at));
    return d >= weekStart && d < fromKey && ["Tempo", "Marathon Pace", "Interval"].includes(String(r.run_type));
  }).length;

  const netDose =
    liftDaysDone > 0
      ? {
          ...strengthDose,
          liftSessions: Math.min(daysRemaining, Math.max(0, strengthDose.liftSessions - liftDaysDone)),
          heavyLower: Math.max(0, strengthDose.heavyLower - legDaysDone),
          guidance:
            `${strengthDose.guidance} ${liftDaysDone} gym day(s) are already logged this week (see loggedThisWeek); ` +
            "the count above is what's left — plan around what was trained, not over it.",
        }
      : strengthDose;
  const remainingDose = { ...netDose, liftSessions: Math.min(netDose.liftSessions, openDays) };

  return {
    today: todayKey,
    weekStart,
    weekEnd,
    daysRemaining,
    planFrom: fromKey,
    block,
    qualityDone,
    ...(fixedDays.length ? { fixedDays } : {}),
    ...(recoveryCaps
      ? {
          recovery: {
            ...recoveryCaps,
            note:
              `Easy runs only, at most ${recoveryCaps.maxRunMiles} mi each and ${recoveryCaps.maxWeekMiles} mi for the week ` +
              "(code enforces both). No workouts, no long run.",
          },
        }
      : {}),
    ...(program ? { program: { label: program.label, phase: program.phase, sets: program.sets, run: program.run } } : {}),
    marathon,
    milesThisWeek,
    milesRemaining: Math.max(0, Math.round(((marathon?.weeklyMileage ?? program?.run.weeklyMiles ?? milesThisWeek) - milesThisWeek) * 10) / 10),
    loggedThisWeek,
    regions,
    neglected,
    liftDaysPerWeek,
    runDaysPerWeek,
    avgWeeklyMiles,
    typicalRunMiles,
    anchors,
    strengthDose: remainingDose,
    progress,
    fatigued,
    recentRuns,
    recentLifts,
    adjustments,
    ...(opts.plannedBeforeWeek?.length
      ? {
          plannedBeforeWeek: {
            note:
              "Already scheduled for the days just before this week starts. Count these as done when judging what is " +
              "neglected, and don't open the week by repeating the same regions.",
            sessions: opts.plannedBeforeWeek,
          },
        }
      : {}),
  };
}
