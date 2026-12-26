import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { generateWeekPlan, type GeneratedSession } from "@/lib/anthropic";
import { localDateKey, normalizeExerciseName, shiftDays, startOfLocalDay, startOfWeekSunday } from "@/lib/format";
import { cleanRegions } from "@/lib/muscles";
import { buildExerciseLookup } from "@/lib/muscleCoverage";
import { buildPlannerContext } from "@/lib/planner/context";
import { capQuality, scheduleWeek, type DayLog } from "@/lib/planner/schedule";
import { fitWeekToTargets, reconcileMileage, repairRuns } from "@/lib/planner/mileage";
import { liftTrends } from "@/lib/planner/progression";
import { applyStrengthRules } from "@/lib/planner/strengthRules";
import { doneThisWeek, fillGaps, varyCore } from "@/lib/planner/gaps";
import { applyRaceWeekRules, applyRecoveryRules, fixedSessionsFor, keepForOpenDays } from "@/lib/planner/raceDays";
import { withCues } from "@/lib/exerciseCues";
import { applyAthletics, applyForearms, easeLegLoads, fitVolume, programFor } from "@/lib/planner/program";
import { hasLegWork, isHard, isLong as isLongSession, lastTrainedFrom, RECOVERY_AFTER_MILES, validateWeek } from "@/lib/planner/validate";
import type { PlanDay, PlanSession, PlanWeekMeta, WeekPlan } from "@/lib/planner/types";
import { loadGoals } from "@/lib/goalsStore";
import { loadPaceZones } from "@/lib/paceZonesStore";
import { blockForWeek } from "@/lib/goals";
import { patternOf } from "@/lib/planner/patterns";
import { RUN_TYPES, type RunType } from "@/lib/types";
import { cutVolume, rehabBaseline, rehabDays, rehabForWeek, rehabSessions, volumeCut, type RehabState } from "@/lib/rehab";
import { loadRehab, loadRehabCheckins } from "@/lib/rehabStore";
import { withProfile } from "@/lib/profile";


export const runtime = "nodejs";

/** How far back the planner looks when building its picture. */
// Long enough to see a lift stall (three sessions over three-plus weeks).
const HISTORY_DAYS = 120;

function weekDatesFrom(weekStart: string): string[] {
  return Array.from({ length: 7 }, (_, i) => {
    const [y, m, day] = weekStart.split("-").map(Number);
    return localDateKey(shiftDays(new Date(Date.UTC(y, m - 1, day, 12)), i));
  });
}

function toSessions(generated: GeneratedSession[]): PlanSession[] {
  return generated.map((s, i) => ({
    id: `s${i + 1}`,
    kind: s.kind,
    title: s.title,
    rationale: s.rationale,
    regions: cleanRegions(s.regions),
    priority: Number.isFinite(s.priority) ? s.priority : 50,
    preferredDow: s.preferred_dow != null && s.preferred_dow >= 0 && s.preferred_dow <= 6 ? s.preferred_dow : null,
    taxesLegs: !!s.taxes_legs,
    miles: typeof s.miles === "number" && s.miles > 0 ? s.miles : null,
    run:
      s.kind === "run" || s.kind === "lift_and_run"
        ? {
            type: s.run?.run_type && (RUN_TYPES as readonly string[]).includes(s.run.run_type) ? (s.run.run_type as RunType) : null,
            structure: s.run?.structure?.trim() || null,
          }
        : null,
    exercises: (s.exercises ?? []).map((e) => ({
      name: e.name,
      sets: Number(e.sets) || 3,
      reps: e.reps ?? "",
      target: e.target ?? null,
      cue: e.cue ?? null,
      isNew: !!e.is_new,
      regions: cleanRegions(e.regions),
    })),
  }));
}

/** Every exercise name ever logged, normalized — what makes a movement "new". */
async function loggedExerciseNames(): Promise<Set<string>> {
  const { data } = await supabaseAdmin().from("workouts").select("exercises").eq("counts_as_training", true);
  const names = new Set<string>();
  for (const w of data ?? []) {
    for (const ex of (w.exercises ?? []) as { name?: string }[]) {
      const key = normalizeExerciseName(ex?.name ?? "");
      if (key) names.add(key);
    }
  }
  return names;
}

/** The week's mileage target: the race block's, else the focus programme's; none during rehab. */
const weeklyTargetOf = (c: { marathon: { weeklyMileage: number } | null; program?: { run: { weeklyMiles: number } }; rehab?: unknown }) =>
  c.rehab ? null : c.marathon?.weeklyMileage ?? c.program?.run.weeklyMiles ?? null;

/** The rehab programme behind a week, as the plan's context carries it. */
const rehabContext = (state: RehabState | null, week: string) => {
  const r = rehabForWeek(state, week);
  return r && state
    ? {
        condition: state.condition,
        phase: state.phase,
        week: r.week,
        startedOn: state.startedOn,
        note: "Achilles rehab, Phase 1: no running. Daily isometrics, ankle/knee/hip strength Mon/Wed/Fri, easy bike or elliptical + balance + seated upper body Tue/Thu/Sat, rest or an easy walk Sunday.",
      }
    : null;
};

/** Days either side of today in the strip — 11 days with today in the middle. */
const STRIP_RADIUS = 5;

/** A date key as an instant safely inside that day in the app zone. */
function keyToDate(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 18));
}

type StoredWeek = {
  week_start: string;
  sessions: PlanSession[];
  assignments: Record<string, string>;
  headline: string | null;
};

async function GET_(req: NextRequest) {
  return handle({ regenerate: req.nextUrl.searchParams.get("regenerate") === "1" ? "current" : null, ensure: null });
}

/**
 * `?week=YYYY-MM-DD` regenerates that week (current or future). With
 * `&ensure=1` it only generates when the week has no plan yet — how the
 * client fills in next week without ever paying for two AI calls in one
 * request. No `week` means the current week, as before.
 */
async function POST_(req: NextRequest) {
  const week = req.nextUrl.searchParams.get("week");
  const ensure = req.nextUrl.searchParams.get("ensure") === "1";
  const target = week && /^\d{4}-\d{2}-\d{2}$/.test(week) ? week : "current";
  return ensure ? handle({ regenerate: null, ensure: target }) : handle({ regenerate: target, ensure: null });
}

async function handle(opts: { regenerate: string | null; ensure: string | null }) {
  try {
    const db = supabaseAdmin();
    const today = startOfLocalDay(new Date());
    const todayKey = localDateKey(today);
    const weekStart = localDateKey(startOfWeekSunday(today));
    const weekDates = weekDatesFrom(weekStart);
    const weekEnd = weekDates[6];
    const resolve = (w: string | null) => (w === "current" ? weekStart : w);
    const regenerateWeek = resolve(opts.regenerate);
    const ensureWeek = resolve(opts.ensure);

    // The strip, and every training week it touches (two, or three midweek).
    const stripDates = Array.from({ length: STRIP_RADIUS * 2 + 1 }, (_, i) =>
      localDateKey(shiftDays(today, i - STRIP_RADIUS))
    );
    const stripWeeks = Array.from(new Set(stripDates.map((d) => localDateKey(startOfWeekSunday(keyToDate(d))))));

    const historyStart = shiftDays(today, -HISTORY_DAYS);

    const [workoutsRes, runsRes, lookupRes, storedRes, goals, rehab] = await Promise.all([
      db
        .from("workouts")
        .select("logged_at, exercises, muscle_groups, summary")
        .eq("counts_as_training", true)
        .gte("logged_at", historyStart.toISOString())
        .order("logged_at", { ascending: false }),
      db
        .from("runs")
        .select("logged_at, distance_miles, run_type, summary, feel")
        .gte("logged_at", historyStart.toISOString())
        .order("logged_at", { ascending: false }),
      db.from("exercise_muscles").select("key, primary_muscles, secondary_muscles"),
      db.from("week_plans").select("week_start, sessions, assignments, headline").in("week_start", stripWeeks),
      loadGoals(),
      loadRehab(),
    ]);
    // Started now, awaited when the plan is assembled.
    const zonesPromise = loadPaceZones(goals);
    const checkinsPromise = rehab ? loadRehabCheckins(rehab.startedOn) : Promise.resolve([]);

    const err = workoutsRes.error || runsRes.error || lookupRes.error || storedRes.error;
    if (err) return NextResponse.json({ error: err.message }, { status: 500 });

    const workouts = workoutsRes.data ?? [];
    const runs = runsRes.data ?? [];
    const lookup = buildExerciseLookup(lookupRes.data ?? []);
    // Duplicate session ids (an old mileage-reconciler bug) are dropped on read.
    const uniqueSessions = (list: PlanSession[]) => {
      const seen = new Set<string>();
      return (list ?? []).filter((s) => !seen.has(s.id) && !!seen.add(s.id));
    };
    // A stored week holding only code-made sessions (catch-up runs, filler)
    // never got a real plan — a truncated AI response once saved exactly that.
    // Treat it as unplanned so it regenerates.
    const isPlanned = (row: StoredWeek | undefined) =>
      !!row?.sessions?.some((s) => !s.id.startsWith("add-") && !s.id.startsWith("fallback-"));
    const storedByWeek = new Map(
      ((storedRes.data ?? []) as StoredWeek[]).map((row) => [row.week_start, { ...row, sessions: uniqueSessions(row.sessions) }])
    );

    const contextFor = (week: string, plannedBeforeWeek?: Parameters<typeof buildPlannerContext>[0]["plannedBeforeWeek"]) => {
      const base = buildPlannerContext({
        workouts,
        goals,
        runs,
        exerciseMuscles: lookupRes.data ?? [],
        today,
        weekOf: week === weekStart ? undefined : keyToDate(week),
        plannedBeforeWeek,
      });
      const r = rehabContext(rehab, week);
      return r ? { ...base, rehab: r } : base;
    };
    type Ctx = ReturnType<typeof contextFor>;

    // A stored week out of step with the rehab programme (it started, or it
    // ended, after the week was planned) is planned again from the first day
    // still ahead.
    const tomorrowKey = localDateKey(shiftDays(today, 1));
    const rehabMismatch = (week: string, row: StoredWeek | undefined) => {
      if (!row) return false;
      const from = week === weekStart ? tomorrowKey : week;
      const want = rehabDays(rehab, weekDatesFrom(week), from).length > 0;
      const has = row.sessions.some((s) => s.id.startsWith("rehab-") && (s.fixedDate ?? "") >= from);
      return want !== has;
    };

    /**
     * Regenerates a week. Days before `context.planFrom` (the past, and today
     * once anything is logged on it) keep the sessions they had, pinned in
     * place; only the days still ahead are replanned.
     */
    async function generate(week: string, context: Ctx, previous?: StoredWeek): Promise<StoredWeek> {
      const keptAssignments: Record<string, string> = {};
      const kept: PlanSession[] = [];
      for (const s of previous?.sessions ?? []) {
        const date = previous?.assignments?.[s.id];
        if (date && date < context.planFrom) {
          kept.push({ ...s, frozen: true });
          keptAssignments[s.id] = date;
        }
      }
      if (context.daysRemaining === 0 && previous) return previous;

      // Rehab: the programme is fixed, so the days it covers are built in
      // code (lib/rehab.ts) — no AI call, no running, nothing to fit.
      const rehabDates = rehabDays(rehab, weekDatesFrom(week), context.planFrom);
      if (rehab && rehabDates.length) {
        const sessions = [
          ...kept,
          ...rehabSessions(rehab, rehabDates, { trends: liftTrends(workouts, today), knownNames: await loggedExerciseNames() }),
        ];
        for (const s of sessions) if (s.fixedDate) keptAssignments[s.id] = s.fixedDate;
        const r = rehabForWeek(rehab, week);
        const headline = `Achilles rehab · Phase ${rehab.phase}, week ${r?.week ?? 1} — no running`;
        const { error: upsertError } = await db.from("week_plans").upsert(
          {
            week_start: week,
            plan_week: null,
            phase: null,
            headline,
            sessions,
            assignments: keptAssignments,
            context,
            generated_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
          { onConflict: "week_start" }
        );
        if (upsertError) throw new Error(upsertError.message);
        const stored = { week_start: week, sessions, assignments: keptAssignments, headline };
        storedByWeek.set(week, stored);
        return stored;
      }

      // Race day and the days around it are made in code and pinned to their
      // dates (lib/planner/raceDays.ts); the model plans the days left over.
      const fixed = fixedSessionsFor(goals, weekDatesFrom(week)).filter((s) => !kept.some((k) => k.id === s.id));
      for (const s of fixed) keptAssignments[s.id] = s.fixedDate!;
      const openDays = context.daysRemaining - (context.fixedDays?.length ?? 0);
      const raceWeek = !!context.marathon?.isRaceWeek;

      const generated =
        openDays > 0
          ? await generateWeekPlan(JSON.stringify(context, null, 2))
          : { headline: context.block.summary, sessions: [] };
      // Fresh ids that can't collide with the sessions being kept.
      const tag = Date.now().toString(36);
      let fresh = toSessions(generated.sessions ?? []).map((s) => (kept.length ? { ...s, id: `${s.id}-${tag}` } : s));
      fresh = keepForOpenDays(repairRuns(fresh, Math.round(context.typicalRunMiles) || 3), openDays);
      fresh = capQuality(fresh, context.qualityDone ?? 0);
      if (raceWeek) fresh = applyRaceWeekRules(fresh);
      const fixedEasyMiles = fixed.reduce((sum, s) => sum + (s.run?.type === "Race" ? 0 : s.miles ?? 0), 0);
      const fitted = fitWeekToTargets(fresh, {
        weeklyTarget: weeklyTargetOf(context),
        // Race week has no long run.
        longRunMiles: raceWeek ? null : context.marathon?.longRunMiles ?? context.program?.run.longRunMiles ?? null,
        milesAlreadyRun: context.milesThisWeek + fixedEasyMiles,
      }).sessions;
      // Structure, loads, stall breakers and "new" tags are rules, not model output.
      // What the days before planFrom actually did — logged workouts, not just
      // the sessions the plan had there.
      const done = doneThisWeek(
        kept,
        keptAssignments,
        workouts
          .map((w) => ({ date: localDateKey(new Date(w.logged_at)), exercises: w.exercises ?? [] }))
          .filter((w) => w.date >= week && w.date < context.planFrom)
      );
      // Focus weeks follow the standing programme (lib/planner/program.ts).
      const program = programFor(goals, week, todayKey);
      // Weekly floors for legs, power, mobility and hips, then no core
      // movement more than twice a week (lib/planner/gaps.ts).
      const floored = fillGaps(fitted, {
        mode: context.strengthDose.mode,
        daysToRace: context.marathon?.daysToRace ?? null,
        recoveryWeek: !!context.marathon?.isRecoveryWeek,
        afterRace: context.block.kind === "recovery",
        alreadyThisWeek: done,
      });
      // The programme's jumps and sprints replace any other power work, and
      // each muscle group is brought to its hard-set target for the week.
      const shaped = program ? fitVolume(varyCore(applyForearms(applyAthletics(floored, program), program), done), program.sets, done) : varyCore(floored, done);
      const loaded = applyStrengthRules(shaped, {
        trends: liftTrends(workouts, today),
        knownNames: await loggedExerciseNames(),
        fatigued: context.fatigued,
        hold: program?.hold,
        alreadyThisWeek: [...kept, ...done.filter((s) => s.id.startsWith("logged-"))],
      });
      // Every exercise carries a how-to: the model's, else one from lib/exerciseCues.
      const ruled = (program ? easeLegLoads(loaded, program.legLoadFactor) : loaded).map((s) => ({ ...s, exercises: withCues(s.exercises) }));
      const sessions = [
        ...kept,
        ...fixed,
        // Recovery weeks: easy runs within the caps, legs out or light — after the
        // strength rules, so their loads can't put heavy legs back.
        ...(context.recovery ? applyRecoveryRules(ruled, context.recovery) : ruled),
      ];
      const row = {
        week_start: week,
        plan_week: context.marathon?.planWeek ?? null,
        phase: context.marathon?.phase ?? null,
        headline: generated.headline,
        sessions,
        assignments: keptAssignments,
        context,
        generated_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      const { error: upsertError } = await db.from("week_plans").upsert(row, { onConflict: "week_start" });
      if (upsertError) throw new Error(upsertError.message);
      const stored = { week_start: week, sessions, assignments: keptAssignments, headline: generated.headline };
      storedByWeek.set(week, stored);
      return stored;
    }

    /** Saves where each session landed, so placement stays stable between loads. */
    async function persistPlacement(week: string, sessions: PlanSession[], days: PlanDay[]) {
      const assignments: Record<string, string> = {};
      for (const day of days) {
        if (day.sessionId && (day.status === "done" || day.status === "today" || day.status === "upcoming")) {
          assignments[day.sessionId] = day.date;
        }
      }
      await db
        .from("week_plans")
        .update({ sessions, assignments, updated_at: new Date().toISOString() })
        .eq("week_start", week);
    }

    // ── What actually happened, per day (every day of every touched week) ──
    const logs: Record<string, DayLog> = {};
    for (const week of stripWeeks) {
      for (const date of weekDatesFrom(week)) logs[date] = { hasWorkout: false, hasRun: false, summary: "", regions: [], runs: [] };
    }

    for (const workout of workouts) {
      const date = localDateKey(new Date(workout.logged_at));
      if (!logs[date]) continue;
      const regions = new Set(logs[date].regions);
      for (const exercise of (workout.exercises ?? []) as { name?: string }[]) {
        const entry = lookup.get(normalizeExerciseName(exercise?.name ?? ""));
        for (const r of entry?.primary ?? []) regions.add(r);
      }
      logs[date] = {
        ...logs[date],
        hasWorkout: true,
        names: [...(logs[date].names ?? []), ...((workout.exercises ?? []) as { name?: string }[]).map((e) => e?.name ?? "").filter(Boolean)],
        hasRun: logs[date].hasRun,
        summary: [logs[date].summary, workout.summary || (workout.muscle_groups ?? []).join(", ")].filter(Boolean).join(" · "),
        regions: Array.from(regions),
      };
    }

    for (const run of runs) {
      const date = localDateKey(new Date(run.logged_at));
      if (!logs[date]) continue;
      const label = run.summary || `${run.run_type ?? "Run"}${run.distance_miles ? ` ${run.distance_miles}mi` : ""}`;
      logs[date] = {
        ...logs[date],
        hasRun: true,
        summary: [logs[date].summary, label].filter(Boolean).join(" · "),
        runs: [...(logs[date].runs ?? []), { type: run.run_type ?? null, miles: run.distance_miles == null ? null : Number(run.distance_miles) }],
      };
    }

    // ── Current week: stored, or generated once, then placed ────────────
    const context = contextFor(weekStart);
    let current = storedByWeek.get(weekStart);
    if (!current || !isPlanned(current) || rehabMismatch(weekStart, current) || regenerateWeek === weekStart)
      current = await generate(weekStart, context, current);

    // The day before the week: a hard session or a 16+ mile long run there
    // shapes the Sunday (from the logs; for next week, from the plan too).
    const KEY_TYPES = new Set(["Long", "Tempo", "Marathon Pace", "Interval", "Race"]);
    const hardLoggedOn = (date: string) =>
      runs.some((r) => localDateKey(new Date(r.logged_at)) === date && (KEY_TYPES.has(String(r.run_type)) || Number(r.distance_miles) >= 10)) ||
      workouts.some(
        (w) =>
          localDateKey(new Date(w.logged_at)) === date &&
          ((w.exercises ?? []) as { name?: string }[]).filter((e) => ["squat", "hinge"].includes(patternOf(e?.name ?? ""))).length >= 2
      );
    const longsLoggedOn = (date: string) =>
      runs
        .filter((r) => localDateKey(new Date(r.logged_at)) === date && Number(r.distance_miles) >= RECOVERY_AFTER_MILES)
        .map((r) => ({ date, miles: Math.round(Number(r.distance_miles)) }));
    const prevDay = localDateKey(shiftDays(keyToDate(weekStart), -1));
    // Yesterday's long run, not logged yet, gets the same day's grace the
    // mileage does: logs often arrive the next day (Dec 2026 simulation: a
    // 16-miler logged late was followed by MP + heavy legs on the Sunday).
    const prevWeek = storedByWeek.get(localDateKey(startOfWeekSunday(keyToDate(prevDay))));
    const prevPlanned = prevWeek
      ? prevWeek.sessions.find((s) => prevWeek.assignments?.[s.id] === prevDay)
      : undefined;
    const prevLogged =
      runs.some((r) => localDateKey(new Date(r.logged_at)) === prevDay) ||
      workouts.some((w) => localDateKey(new Date(w.logged_at)) === prevDay);
    const graceLong =
      !prevLogged && prevPlanned && isLongSession(prevPlanned) && (prevPlanned.miles ?? 0) >= RECOVERY_AFTER_MILES
        ? [{ date: prevDay, miles: prevPlanned.miles! }]
        : [];
    const legsLoggedOn = (date: string) =>
      workouts.some(
        (w) =>
          localDateKey(new Date(w.logged_at)) === date &&
          ((w.exercises ?? []) as { name?: string }[]).some((e) => ["squat", "hinge", "power"].includes(patternOf(e?.name ?? "")))
      );
    const currentBefore = {
      hard: hardLoggedOn(prevDay) || graceLong.length ? [prevDay] : [],
      longs: [...longsLoggedOn(prevDay), ...graceLong],
      legs: legsLoggedOn(prevDay) || (!prevLogged && hasLegWork(prevPlanned)) ? [prevDay] : [],
    };

    // scheduleWeek adds a filler session for any day it can't fill; the same
    // array goes on to the reconciler, or that day points at nothing
    // (Dec 2026 simulation: a blank day, then a crash).
    const currentSessions = [...(current.sessions ?? [])];
    const scheduled = scheduleWeek({
      sessions: currentSessions,
      weekDates,
      today: todayKey,
      logs,
      priorAssignments: current.assignments ?? {},
      before: currentBefore,
    });

    // Falling behind shouldn't just reshuffle — the miles have to reappear.
    const reconciled = reconcileMileage({
      keepLight: currentBefore.longs.some((l) => l.miles >= RECOVERY_AFTER_MILES) ? [weekStart] : [],
      sessions: currentSessions,
      days: scheduled,
      today: todayKey,
      milesThisWeek: context.milesThisWeek,
      weeklyTarget: weeklyTargetOf(context),
      avgWeeklyMiles: context.avgWeeklyMiles,
      typicalRunMiles: context.typicalRunMiles,
    });

    // The week's last check: hard days apart, no legs before the long run,
    // mileage in range, words that match where things landed.
    // What the logs say: when chest, back and shoulders were last trained, and
    // any 16+ mile run on a given day (for the day-after-the-long-run rule).
    const loggedLifts = workouts
      .map((w) => ({ date: localDateKey(new Date(w.logged_at)), names: ((w.exercises ?? []) as { name?: string }[]).map((e) => e?.name ?? "") }))
      .filter((w) => w.date <= todayKey);
    const longLoggedOn = (date: string) =>
      runs
        .filter((r) => localDateKey(new Date(r.logged_at)) === date && Number(r.distance_miles) >= RECOVERY_AFTER_MILES)
        .map((r) => ({ date, miles: Math.round(Number(r.distance_miles)) }));
    const checked = validateWeek({
      days: reconciled.days,
      sessions: reconciled.sessions,
      today: todayKey,
      outsideHard: currentBefore.hard,
      longBefore: longLoggedOn(localDateKey(shiftDays(keyToDate(weekStart), -1))),
      lastTrained: lastTrainedFrom(loggedLifts),
      weeklyTarget: weeklyTargetOf(context),
      milesDone: context.milesThisWeek,
    });
    reconciled.days = checked.days;
    reconciled.sessions = checked.sessions;
    const currentHard = checked.days
      .filter((d) => d.sessionId && isHard(checked.sessions.find((s) => s.id === d.sessionId)))
      .map((d) => d.date);

    await persistPlacement(weekStart, reconciled.sessions, reconciled.days);

    // ── The other weeks the strip touches ───────────────────────────────
    type WeekResult = { meta: PlanWeekMeta; sessions: PlanSession[]; days: PlanDay[] };
    const results: WeekResult[] = [];

    for (const week of stripWeeks) {
      const dates = weekDatesFrom(week);
      const block = blockForWeek(goals, week, todayKey);
      const rehabWeek = rehabForWeek(rehab, week);
      const baseMeta = {
        weekStart: week,
        weekEnd: dates[6],
        planWeek: block.race?.planWeek ?? null,
        phase: rehabWeek
          ? `Achilles rehab · Phase ${rehab!.phase}, week ${rehabWeek.week}`
          : block.race?.phase ?? (block.kind === "race" ? null : block.summary),
        weeklyMileage: block.race?.weeklyMileage ?? null,
      };

      if (week === weekStart) {
        results.push({
          meta: { ...baseMeta, headline: current.headline ?? "", pending: false, warnings: checked.warnings },
          sessions: reconciled.sessions,
          days: reconciled.days,
        });
        continue;
      }

      let stored = storedByWeek.get(week);
      if (week > weekStart && (!isPlanned(stored) || rehabMismatch(week, stored))) stored = undefined;

      if (week < weekStart) {
        // The past is read-only: show what was planned and what got logged.
        const pastSessions = [...(stored?.sessions ?? [])];
        const days: PlanDay[] = stored
          ? scheduleWeek({
              sessions: pastSessions,
              weekDates: dates,
              today: todayKey,
              logs,
              priorAssignments: stored.assignments ?? {},
            })
          : dates.map((date) => {
              const log = logs[date];
              const logged = !!log && (log.hasWorkout || log.hasRun);
              return {
                date,
                sessionId: null,
                runNote: null,
                isKeyRunDay: false,
                status: logged ? "done" : "missed",
                loggedSummary: logged ? log.summary : null,
                loggedRun: !!log?.hasRun,
                loggedLift: !!log?.hasWorkout,
              };
            });
        results.push({ meta: { ...baseMeta, headline: stored?.headline ?? "", pending: false }, sessions: pastSessions, days });
        continue;
      }

      // A future week. Its planner hears what the current week still has
      // scheduled, so a Thursday leg day isn't followed by a Sunday one.
      const stillPlanned = reconciled.days
        .filter((d) => d.date >= todayKey && d.status !== "done" && d.sessionId)
        .map((d) => {
          const s = reconciled.sessions.find((x) => x.id === d.sessionId)!;
          return { date: d.date, title: s.title, kind: s.kind, regions: s.regions };
        });
      const futureContext = contextFor(week, stillPlanned);

      // A rehab week costs no AI call, so it's built inline.
      if (!stored && ensureWeek !== week && regenerateWeek !== week && !rehabDays(rehab, dates, week).length) {
        // Not generated inline — one AI call per request. The client sees
        // `pending` and asks for this week on its own.
        results.push({
          meta: { ...baseMeta, headline: "", pending: true },
          sessions: [],
          days: dates.map((date) => ({ date, sessionId: null, runNote: null, isKeyRunDay: false, status: "upcoming", loggedSummary: null })),
        });
        continue;
      }
      if (!stored || regenerateWeek === week) stored = await generate(week, futureContext, stored);

      // Placed as if the week started now, then every day reads as upcoming.
      const eveDay = localDateKey(shiftDays(keyToDate(week), -1));
      const eveSession = reconciled.days.find((d) => d.date === eveDay && d.status !== "done" && d.sessionId);
      const eveS = eveSession ? reconciled.sessions.find((x) => x.id === eveSession.sessionId) : undefined;
      const futureSessions = [...(stored.sessions ?? [])];
      const futureBefore = {
        hard: [...new Set([...currentHard.filter((d) => d === eveDay), ...(hardLoggedOn(eveDay) ? [eveDay] : [])])],
        longs: [
          ...longsLoggedOn(eveDay),
          ...(eveS && isLongSession(eveS) && (eveS.miles ?? 0) >= RECOVERY_AFTER_MILES ? [{ date: eveDay, miles: eveS.miles! }] : []),
        ],
        legs: legsLoggedOn(eveDay) || hasLegWork(eveS) ? [eveDay] : [],
      };
      const placed = scheduleWeek({
        sessions: futureSessions,
        weekDates: dates,
        today: week,
        logs,
        priorAssignments: stored.assignments ?? {},
        before: futureBefore,
      });
      const futureReconciled = reconcileMileage({
        keepLight: futureBefore.longs.length ? [week] : [],
        sessions: futureSessions,
        days: placed,
        today: week,
        milesThisWeek: 0,
        weeklyTarget: weeklyTargetOf(futureContext),
        avgWeeklyMiles: futureContext.avgWeeklyMiles,
        typicalRunMiles: futureContext.typicalRunMiles,
      });
      // Before this week: what's logged, plus what the current week still has planned.
      const eve = localDateKey(shiftDays(keyToDate(week), -1));
      const stillToCome = reconciled.days
        .filter((d) => d.date >= todayKey && d.status !== "done" && d.sessionId)
        .map((d) => ({ date: d.date, s: reconciled.sessions.find((x) => x.id === d.sessionId) }));
      const plannedEve = stillToCome.find((x) => x.date === eve && isLongSession(x.s) && (x.s?.miles ?? 0) >= RECOVERY_AFTER_MILES);
      const futureChecked = validateWeek({
        days: futureReconciled.days.map((d) => ({ ...d, status: "upcoming" as const })),
        sessions: futureReconciled.sessions,
        longBefore: [...longLoggedOn(eve), ...(plannedEve ? [{ date: eve, miles: plannedEve.s!.miles! }] : [])],
        lastTrained: lastTrainedFrom([
          ...loggedLifts,
          ...stillToCome
            .filter((x) => x.s && (x.s.kind === "lift" || x.s.kind === "lift_and_run"))
            .map((x) => ({ date: x.date, names: x.s!.exercises.map((e) => e.name) })),
        ]),
        // Every day of a future week may still move.
        today: localDateKey(shiftDays(keyToDate(week), -1)),
        outsideHard: currentHard,
        weeklyTarget: weeklyTargetOf(futureContext),
        milesDone: 0,
      });
      const days = futureChecked.days;
      await persistPlacement(week, futureChecked.sessions, days);
      results.push({
        meta: { ...baseMeta, headline: stored.headline ?? "", pending: false, warnings: futureChecked.warnings },
        sessions: futureChecked.sessions,
        days,
      });
    }

    // ── Stitch the strip together ───────────────────────────────────────
    const stripSet = new Set(stripDates);
    const prefixed = (week: string, id: string | null) => (id ? `${week}:${id}` : null);

    const plan: WeekPlan = {
      today: todayKey,
      weekStart,
      weekEnd,
      planWeek: context.marathon?.planWeek ?? null,
      phase: rehabForWeek(rehab, weekStart)
        ? results.find((r) => r.meta.weekStart === weekStart)?.meta.phase ?? null
        : context.marathon?.phase ?? context.block.summary,
      headline: current.headline ?? "",
      sessions: results.flatMap((r) => r.sessions.map((s) => ({ ...s, id: prefixed(r.meta.weekStart, s.id)! }))),
      days: results
        .flatMap((r) => r.days.map((d) => ({ ...d, weekStart: r.meta.weekStart, sessionId: prefixed(r.meta.weekStart, d.sessionId) })))
        .filter((d) => stripSet.has(d.date))
        .sort((a, b) => a.date.localeCompare(b.date)),
      weeks: results.map((r) => r.meta),
      zones: await zonesPromise,
      generatedAt: new Date().toISOString(),
    };

    // A rough morning cuts today's rehab volume by a third. Applied as the
    // plan is served, never stored: it follows today's check-in, and changes
    // with it.
    const checkins = await checkinsPromise;
    const cut = volumeCut(checkins.find((c) => c.day === todayKey), rehabBaseline(checkins));
    const todayDay = plan.days.find((d) => d.date === todayKey);
    if (cut && todayDay?.sessionId && todayDay.status !== "done" && todayDay.sessionId.includes("rehab-")) {
      plan.sessions = plan.sessions.map((s) => (s.id === todayDay.sessionId ? cutVolume(s) : s));
      todayDay.adjustNote = [todayDay.adjustNote, cut].filter(Boolean).join(" ");
    }

    return NextResponse.json({ plan, context, mileage: { gap: reconciled.gap, added: reconciled.added, residual: reconciled.residual, note: reconciled.note } });
  } catch (err) {
    if ((globalThis as { __TTH_SIM_DB__?: unknown }).__TTH_SIM_DB__) console.error(err);
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export const GET = withProfile(GET_);
export const POST = withProfile(POST_);
