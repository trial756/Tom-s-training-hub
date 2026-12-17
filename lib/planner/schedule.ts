import { daysBetweenKeys } from "@/lib/format";
import type { MuscleRegion } from "@/lib/muscles";
import { plannedRunFor } from "@/lib/planner/runPlan";
import { blockOf } from "@/lib/planner/blocks";
import { exerciseKey } from "@/lib/exerciseNames";
import { patternOf } from "@/lib/planner/patterns";
import type { PlanDay, PlanDayStatus, PlanSession } from "@/lib/planner/types";

export interface DayLog {
  hasWorkout: boolean;
  hasRun: boolean;
  summary: string;
  /** Regions the logged workout actually hit, resolved via the lookup. */
  regions: MuscleRegion[];
  /** Each run logged that day — its type and distance. */
  runs?: { type: string | null; miles: number | null }[];
  /** The exercises logged that day, so a session done on the wrong day is recognised. */
  names?: string[];
}

const KEY_RUN_TYPES = new Set(["Long", "Tempo", "Marathon Pace", "Interval", "Race"]);

/**
 * A planned key run (long, tempo, MP, intervals) only counts when a run of
 * that type was logged — a long run logged as Easy leaves the long run owed,
 * so the day goes off-script and the long run moves to a later day. A long
 * run also counts if the distance was there (80% of plan) whatever its label.
 * Easy runs are satisfied by any run.
 */
function runMatched(session: PlanSession, log: DayLog): boolean {
  if (!log.hasRun) return false;
  const planned = plannedRunFor(session);
  if (!planned || !KEY_RUN_TYPES.has(planned.type)) return true;
  const runs = log.runs ?? [];
  if (runs.length === 0) return true; // no detail — give it the benefit
  // A long run or a race also counts on distance, whatever label it was logged under.
  const byDistance = planned.type === "Long" || planned.type === "Race";
  return runs.some(
    (r) => r.type === planned.type || (byDistance && planned.miles != null && r.miles != null && r.miles >= planned.miles * 0.8)
  );
}

/**
 * A "long run" under 8 miles with no leg lifting isn't a hard day (Dec 2026
 * simulation: the 4–5 mile long runs of the muscle programme were treated as
 * key sessions, flagging leg days next to them).
 */
export const KEY_LONG_MILES = 8;
export function isShortLong(session: PlanSession): boolean {
  if (plannedRunFor(session)?.type !== "Long" || (session.miles ?? 99) >= KEY_LONG_MILES) return false;
  return !session.exercises.some((e) => ["squat", "hinge"].includes(patternOf(e.name)) && blockOf(e, true) === "main");
}

/**
 * A long, tempo, marathon-pace or interval run — decided by the run type in
 * code, not by the model's taxes_legs flag, which it sometimes leaves off.
 */
function isKeyRun(session: PlanSession): boolean {
  if (session.kind !== "run" && session.kind !== "lift_and_run") return false;
  if (isShortLong(session)) return false;
  const planned = plannedRunFor(session);
  return session.taxesLegs || (!!planned && KEY_RUN_TYPES.has(planned.type));
}

/**
 * How much of a session's lifting a day's log covers — the share of its main
 * lifts logged that day. A session trained on the wrong day (Dec 2026
 * simulation: "did tomorrow's workout today") is recognised by this and not
 * served again the next day.
 */
function liftOverlap(session: PlanSession, log: DayLog): number {
  if (!log.names?.length || (session.kind !== "lift" && session.kind !== "lift_and_run")) return 0;
  const want = session.exercises
    .filter((e) => blockOf(e, session.kind === "lift_and_run") === "main" && !["core", "mobility", "power"].includes(patternOf(e.name)))
    .map((e) => exerciseKey(e.name));
  if (!want.length) return 0;
  const have = new Set(log.names.map(exerciseKey));
  return want.filter((n) => have.has(n)).length / want.length;
}

/** A key run logged as its own type (and, for a long run, near its distance) on another day. */
function keyRunDoneAs(session: PlanSession, log: DayLog): boolean {
  if (session.kind !== "run" || !isKeyRun(session)) return false;
  const planned = plannedRunFor(session);
  return !!planned && (log.runs ?? []).some(
    (r) => r.type === planned.type && (planned.type !== "Long" || planned.miles == null || (r.miles ?? 0) >= planned.miles * 0.8)
  );
}

/**
 * A lift session only counts as done if the work actually overlapped what it
 * targeted. Training chest on the day legs were planned is training — but it
 * isn't *this* session, so the session returns to the pool and the rest of
 * the week re-flows to pick it back up.
 */
function liftMatched(session: PlanSession, log: DayLog): boolean {
  if (!log.hasWorkout) return false;
  // Core and mobility regions ride along on almost every session, so they
  // don't decide whether a lift was the planned one (Dec 2026 simulation: a
  // pull logged on the push day "matched" through abs).
  const own = session.regions.filter((r) => !CORE_REGIONS.has(r));
  const hit = log.regions.filter((r) => !CORE_REGIONS.has(r));
  // The same lifts logged settles it either way.
  if (log.names?.length) {
    const overlap = liftOverlap(session, log);
    if (overlap >= 0.5) return true;
  }
  if (own.length === 0) return true;
  if (hit.length === 0) return true; // untagged workout — give it the benefit
  return own.some((r) => hit.includes(r));
}

const CORE_REGIONS = new Set<MuscleRegion>(["abs", "obliques", "lower_back"]);

function addDaysKey(key: string, n: number): string {
  const d = new Date(`${key}T00:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Two sessions built mostly from the same main lifts (half of the smaller one). */
function sameLifts(a: PlanSession, b: PlanSession): boolean {
  const keys = (s: PlanSession) =>
    s.kind === "lift" || s.kind === "lift_and_run"
      ? s.exercises
          .filter((e) => blockOf(e, s.kind === "lift_and_run") === "main" && !["core", "mobility", "power"].includes(patternOf(e.name)))
          .map((e) => exerciseKey(e.name))
      : [];
  const ka = keys(a);
  const kb = new Set(keys(b));
  if (!ka.length || !kb.size) return false;
  return ka.filter((k) => kb.has(k)).length / Math.min(ka.length, kb.size) >= 0.5;
}

function satisfiedBy(session: PlanSession, log: DayLog): boolean {
  switch (session.kind) {
    case "lift":
      return liftMatched(session, log);
    case "run":
      return runMatched(session, log);
    case "lift_and_run":
      // Either half done counts: re-placing the session would repeat the half
      // already done (Nov 12 2026: heavy legs lifted without the easy run came
      // back the next day — the day before the long run — as the same leg
      // workout). Missed run miles reappear through the mileage reconciler,
      // and a replan nets the lift dose against what was logged.
      return liftMatched(session, log) || runMatched(session, log);
    case "active_recovery":
      return log.hasWorkout || log.hasRun;
    case "rest":
      return true; // resting needs nothing logged to count
  }
}

/**
 * What an otherwise empty day gets. Never a day off — a short mobility and
 * core block, which the mileage reconciler can fold an easy run into.
 */
export function fallbackSession(id: string): PlanSession {
  const move = (name: string, sets: number, reps: string, regions: PlanSession["regions"]) => ({
    name, sets, reps, target: null, cue: null, isNew: false, regions,
  });
  return {
    id,
    kind: "active_recovery",
    title: "Mobility + core",
    rationale: "Nothing else landed here, so the day goes to mobility and core rather than sitting empty.",
    regions: ["abs", "obliques", "glutes"],
    exercises: [
      move("Brisk walk", 1, "20-30 min", ["calves", "glutes"]),
      move("World's Greatest Stretch", 2, "5 per side", ["glutes", "hamstrings"]),
      move("Dead Bug", 3, "8 per side", ["abs", "obliques"]),
      move("Side Plank", 3, "30s per side", ["obliques"]),
    ],
    priority: 99,
    preferredDow: null,
    taxesLegs: false,
    miles: null,
  };
}

/**
 * Places sessions onto the week's days.
 *
 * Past days are frozen: they report what actually happened. A past day whose
 * logged work doesn't match what was planned is marked off-script and its
 * session returns to the pool, so the week re-flows forward to keep the
 * athlete on track rather than quietly dropping the missed work.
 *
 * Deterministic by design — a reshuffle after a logged session is instant
 * and never costs an AI call.
 */
export function scheduleWeek(opts: {
  sessions: PlanSession[];
  weekDates: string[];
  today: string;
  logs: Record<string, DayLog>;
  priorAssignments?: Record<string, string>; // sessionId -> date
  /**
   * What happened just before the week (the previous Saturday): its hard
   * days keep hard sessions off the Sunday, and a 16+ mile long run gives the
   * Sunday the week's lightest session (Dec 2026 simulation: the week's MP
   * intervals + heavy legs landed on the Sunday after a 20-mile Saturday).
   */
  before?: { hard: string[]; longs: { date: string; miles: number }[]; legs?: string[] };
}): PlanDay[] {
  const { sessions, weekDates, today, logs, priorAssignments = {} } = opts;

  const byId = new Map(sessions.map((s) => [s.id, s]));
  const assignment = new Map<string, string>(); // date -> sessionId, live placements
  // What a past day had been asked to do, kept only so the day can still
  // show it. Deliberately separate from `assignment`: a session shown on a
  // missed or off-script day is NOT placed, so it stays eligible to be
  // re-scheduled onto a day that's still ahead.
  const plannedHistory = new Map<string, string>();
  const consumed = new Set<string>();
  const statuses = new Map<string, PlanDayStatus>();

  /** A session still to do that this day's log covers instead of the one it was given. */
  const doneInstead = (log: DayLog, except?: string) => {
    let best: { s: PlanSession; score: number } | null = null;
    for (const s of sessions) {
      if (s.id === except || consumed.has(s.id) || s.fixedDate || s.frozen) continue;
      if (Array.from(assignment.values()).includes(s.id)) continue;
      const score = Math.max(liftOverlap(s, log), keyRunDoneAs(s, log) ? 1 : 0);
      if (score >= 0.5 && (!best || score > best.score)) best = { s, score };
    }
    return best?.s;
  };

  /**
   * A second session also trained that day (a double: a missed session made
   * up beside the day's own, or a log dated a day late landing on a day that
   * had its own). Counted only on lifts the day's session didn't use, so two
   * sessions sharing lifts are never both credited off the same work (Dec
   * 2026 simulation: Tuesday's legs logged under Wednesday beside Wednesday's
   * pull were served again on Thursday).
   */
  const alsoOn = new Map<string, PlanSession>(); // date -> a second session done that day
  const alsoDone = (date: string, log: DayLog, taken: PlanSession) => {
    if (!log.names?.length) return;
    const used = new Set(
      taken.kind === "lift" || taken.kind === "lift_and_run" ? taken.exercises.map((e) => exerciseKey(e.name)) : []
    );
    const rest = { ...log, names: log.names.filter((n) => !used.has(exerciseKey(n))) };
    const extra = doneInstead(rest, taken.id);
    if (extra && liftOverlap(extra, rest) >= 0.5) {
      consumed.add(extra.id);
      alsoOn.set(date, extra);
    }
  };

  /**
   * A day whose planned session counts as done. Its lifting may still have
   * been another of the week's sessions (Dec 2026 simulation: the push done a
   * day early on the walk day "satisfied" the walk and was served again the
   * next day). Then that session is the one done: on a walk / rest or a lift
   * day it takes the day (the day's own session goes back in the pool); on a
   * run day both count.
   */
  const settle = (date: string, prior: PlanSession, log: DayLog) => {
    // A key run logged on an easy-run or walk day is that key run, done early
    // (simulation: Saturday's 16-miler run on Friday was served again Saturday).
    if (!isKeyRun(prior) && prior.kind !== "lift" && prior.kind !== "lift_and_run") {
      const key = sessions.find(
        (s) => s.id !== prior.id && !consumed.has(s.id) && !s.fixedDate && !s.frozen && !Array.from(assignment.values()).includes(s.id) && keyRunDoneAs(s, log)
      );
      if (key) {
        assignment.set(date, key.id);
        consumed.add(key.id);
        statuses.set(date, "done");
        alsoDone(date, log, key);
        return;
      }
    }
    const instead = log.names?.length && liftOverlap(prior, log) < 0.5 ? doneInstead(log, prior.id) : undefined;
    const liftInstead = instead && liftOverlap(instead, log) >= 0.5 ? instead : undefined;
    if (liftInstead && (prior.kind === "active_recovery" || prior.kind === "rest" || prior.kind === "lift")) {
      assignment.set(date, liftInstead.id);
      consumed.add(liftInstead.id);
      alsoDone(date, log, liftInstead);
    } else {
      assignment.set(date, prior.id);
      consumed.add(prior.id);
      if (liftInstead && prior.kind === "run") consumed.add(liftInstead.id);
      else alsoDone(date, log, prior);
    }
    statuses.set(date, "done");
  };

  // ── Freeze the past ───────────────────────────────────────────────────
  for (const date of weekDates) {
    if (date >= today) continue;
    const log = logs[date];
    const priorSessionId = Object.entries(priorAssignments).find(([, d]) => d === date)?.[0];
    const prior = priorSessionId ? byId.get(priorSessionId) : undefined;

    if (prior && log && satisfiedBy(prior, log)) {
      settle(date, prior, log);
    } else if (log && (log.hasWorkout || log.hasRun)) {
      // Trained, but not what was planned. If it was another of the week's
      // sessions done on the wrong day, that session is done; either way the
      // day's own session goes back in the pool. With no prior assignment
      // there was no plan to deviate from, so the day simply counts as done.
      const instead = doneInstead(log, prior?.id);
      if (instead) {
        assignment.set(date, instead.id);
        consumed.add(instead.id);
        statuses.set(date, "done");
        alsoDone(date, log, instead);
      } else if (prior) {
        plannedHistory.set(date, prior.id);
        statuses.set(date, "off_script");
      } else {
        statuses.set(date, "done");
      }
    } else if (prior && prior.kind === "rest") {
      assignment.set(date, prior.id);
      consumed.add(prior.id);
      statuses.set(date, "done");
    } else {
      if (prior) plannedHistory.set(date, prior.id);
      statuses.set(date, "missed");
    }
  }

  // Today counts as done the moment something matching is logged.
  const todayLog = logs[today];
  const todayPriorId = Object.entries(priorAssignments).find(([, d]) => d === today)?.[0];
  const todayPrior = todayPriorId ? byId.get(todayPriorId) : undefined;
  if (todayPrior && todayLog && satisfiedBy(todayPrior, todayLog)) {
    settle(today, todayPrior, todayLog);
  } else if (todayPrior?.frozen) {
    // Kept through a replan: today keeps what it had, even half logged.
    assignment.set(today, todayPrior.id);
    consumed.add(todayPrior.id);
  } else if (todayLog && (todayLog.hasWorkout || todayLog.hasRun)) {
    // Today's log is another of the week's sessions, done early.
    const instead = doneInstead(todayLog, todayPrior?.id);
    if (instead) {
      assignment.set(today, instead.id);
      consumed.add(instead.id);
      statuses.set(today, "done");
      alsoDone(today, todayLog, instead);
    }
  }

  // Sessions pinned to a date (race day, the days around it) take that day
  // and no other; one whose date has passed is never moved to a later day.
  for (const s of sessions) {
    if (!s.fixedDate || consumed.has(s.id)) continue;
    if (s.fixedDate >= today && weekDates.includes(s.fixedDate) && !assignment.has(s.fixedDate)) assignment.set(s.fixedDate, s.id);
  }

  // ── Place what's left on the days that remain ─────────────────────────
  const openDays = weekDates.filter((d) => d >= today && !assignment.has(d));
  const pending = sessions
    .filter((s) => !s.frozen && !s.fixedDate && !consumed.has(s.id) && !Array.from(assignment.values()).includes(s.id))
    .sort((a, b) => a.priority - b.priority);

  const dowOf = (date: string) => new Date(`${date}T00:00:00`).getDay();
  const take = (date: string, session: PlanSession) => {
    assignment.set(date, session.id);
    const idx = openDays.indexOf(date);
    if (idx >= 0) openDays.splice(idx, 1);
  };

  // Hard sessions (key runs and heavy legs) choose their days first, while
  // there's still room to space them; everything else fills in around them.
  // A model's day preference is honoured only when it doesn't put two hard
  // days side by side — a preference for a day that has already passed (or
  // is taken) never pushes a key session into a bad slot.
  const hard = (s: PlanSession) => (s.taxesLegs && !isShortLong(s)) || isKeyRun(s);
  const isLong = (s: PlanSession) => plannedRunFor(s)?.type === "Long";
  const hardDates = new Set(
    Array.from(assignment.entries())
      .filter(([, id]) => {
        const s = byId.get(id);
        return s ? hard(s) : false;
      })
      .map(([date]) => date)
  );
  for (const d of opts.before?.hard ?? []) hardDates.add(d);
  // A day already trained is hard by what was done, not only by what it was
  // given: a second hard session made up there, or a key run logged on an
  // easy day (Dec 2026 simulation: a leg day logged beside the day's pull,
  // then the week's other heavy legs placed the next morning).
  for (const [date, s] of alsoOn) if (hard(s)) hardDates.add(date);
  for (const date of weekDates) {
    if (date > today) continue;
    const runs = logs[date]?.runs ?? [];
    if (runs.some((r) => !!r.type && KEY_RUN_TYPES.has(r.type) && (r.type !== "Long" || (r.miles ?? 0) >= 8))) hardDates.add(date);
  }
  const nextToHard = (date: string) => {
    for (const key of hardDates) if (Math.abs(daysBetweenKeys(key, date)) <= 1) return true;
    return false;
  };

  // The long run first (it anchors the week), then other key runs, then heavy
  // legs; each by priority within its group.
  const rank = (s: PlanSession) => (isLong(s) ? 0 : isKeyRun(s) ? 1 : 2);
  const hardOnes = pending.filter(hard).sort((a, b) => rank(a) - rank(b) || a.priority - b.priority);
  for (const session of hardOnes) {
    if (openDays.length === 0) break;
    // A long run never follows leg lifting the day before the week either
    // (simulation: a Sunday long run after Saturday's pull day with deadlifts).
    const legsEve = new Set(opts.before?.legs ?? []);
    const spaced = openDays.filter((d) => !nextToHard(d) && !(isLong(session) && Array.from(legsEve).some((l) => daysBetweenKeys(l, d) === 1)));
    const wanted = session.preferredDow == null ? undefined : spaced.find((d) => dowOf(d) === session.preferredDow);
    // Without a usable preference the long run goes as late as the spacing
    // allows (the weekend, after the week's other work); others go earliest.
    const spacedDate = wanted ?? (isLong(session) ? spaced[spaced.length - 1] : spaced[0]);
    if (!spacedDate && !isLong(session)) {
      // No day left that keeps hard days apart (Dec 2026 simulation: after a
      // missed stretch, the remaining days were packed with hard sessions
      // back to back). The session is kept, made easy: the run easy at the
      // same distance, the leg lifting dropped, the rest of the lift kept.
      const eased = easedVersion(session);
      const at = sessions.indexOf(session);
      if (at >= 0) sessions[at] = eased;
      byId.set(eased.id, eased);
      pending.splice(pending.indexOf(session), 1, eased);
      continue;
    }
    const date = spacedDate ?? openDays[openDays.length - 1];
    take(date, session);
    hardDates.add(date);
    pending.splice(pending.indexOf(session), 1);
  }

  // The day after a 16+ mile long run takes the week's lightest session.
  const isLightSession = (s: PlanSession) => {
    if (s.kind === "active_recovery" || s.kind === "rest") return true;
    if (s.kind !== "run" || s.taxesLegs || s.fixedDate) return false;
    const r = plannedRunFor(s);
    return (!r || r.type === "Easy") && (s.miles ?? 0) <= 4;
  };
  const bigLongs = [
    ...(opts.before?.longs ?? []).filter((l) => l.miles >= 16).map((l) => l.date),
    ...Array.from(assignment.entries())
      .filter(([, id]) => {
        const s = byId.get(id);
        return !!s && plannedRunFor(s)?.type === "Long" && (s.miles ?? 0) >= 16;
      })
      .map(([date]) => date),
  ];
  for (const longDate of bigLongs) {
    const next = weekDates.find((d) => daysBetweenKeys(longDate, d) === 1);
    if (!next || !openDays.includes(next)) continue;
    const light = pending
      .filter(isLightSession)
      .sort((a, b) => Number(b.kind === "active_recovery") - Number(a.kind === "active_recovery") || (a.miles ?? 0) - (b.miles ?? 0))[0];
    if (!light) continue;
    take(next, light);
    pending.splice(pending.indexOf(light), 1);
  }

  // Then the rest: their preferred day if it's still open, else the first open
  // day — never beside a day with the same lifts (Dec 2026 simulation: two
  // "Shoulders & arms" sessions landed on consecutive days) unless no other
  // day is left.
  const besideSame = (date: string, session: PlanSession) =>
    [addDaysKey(date, -1), addDaysKey(date, 1)].some((n) => {
      const id = assignment.get(n);
      const other = id ? byId.get(id) : undefined;
      if (other && sameLifts(session, other)) return true;
      const log = n < date ? logs[n] : undefined;
      return !!log && liftOverlap(session, log) >= 0.5;
    });
  for (const session of [...pending].sort((a, b) => a.priority - b.priority)) {
    if (session.preferredDow == null) continue;
    const match = openDays.find((d) => dowOf(d) === session.preferredDow);
    if (match && !besideSame(match, session)) {
      take(match, session);
      pending.splice(pending.indexOf(session), 1);
    }
  }
  for (const session of [...pending]) {
    if (openDays.length === 0) break;
    const free = openDays.find((d) => !besideSame(d, session));
    if (free) take(free, session);
    else {
      // Every open day sits beside the same lifts: trade days with a
      // non-hard session already placed ahead, if that separates them.
      const d = openDays[0];
      const swap = Array.from(assignment.entries()).find(([x, id]) => {
        const other = byId.get(id);
        if (!other || x < today || x === d || consumed.has(id) || other.fixedDate || other.frozen || hard(other) || isLightSession(other)) return false;
        assignment.delete(x);
        assignment.set(d, other.id);
        const ok = !besideSame(x, session) && !besideSame(d, other);
        assignment.delete(d);
        assignment.set(x, id);
        return ok;
      });
      if (swap) {
        const [x, id] = swap;
        take(d, byId.get(id)!);
        assignment.set(x, session.id);
      } else take(d, session);
    }
    pending.splice(pending.indexOf(session), 1);
  }

  // No day is ever blank — anything still unfilled gets easy movement.
  const extras: PlanSession[] = [];
  for (const date of openDays) {
    const filler = fallbackSession(`fallback-${date}`);
    extras.push(filler);
    byId.set(filler.id, filler);
    assignment.set(date, filler.id);
  }
  if (extras.length) sessions.push(...extras);

  // ── Build the days ────────────────────────────────────────────────────
  return weekDates.map((date) => {
    const sessionId = assignment.get(date) ?? plannedHistory.get(date) ?? null;
    const session = sessionId ? byId.get(sessionId) : undefined;
    const log = logs[date];
    let status = statuses.get(date);
    if (!status) status = date === today ? "today" : "upcoming";

    return {
      date,
      sessionId,
      runNote: null,
      isKeyRunDay: session ? isKeyRun(session) : false,
      status,
      loggedSummary: log && (log.hasWorkout || log.hasRun) ? log.summary : null,
      loggedRun: !!log?.hasRun,
      loggedLift: !!log?.hasWorkout,
    };
  });
}

/** A hard session made easy: an easy run at the same distance, the leg lifting dropped. */
export function easedVersion(s: PlanSession): PlanSession {
  const upper = s.exercises.filter((e) => !["squat", "hinge", "power"].includes(patternOf(e.name)) || blockOf(e, true) !== "main");
  const hasRunPart = s.kind === "run" || s.kind === "lift_and_run";
  const hasLift = upper.some((e) => blockOf(e, hasRunPart) === "main" && !["core", "mobility"].includes(patternOf(e.name)));
  const miles = s.miles;
  const kind: PlanSession["kind"] = hasRunPart && miles ? (hasLift ? "lift_and_run" : "run") : hasLift ? "lift" : "active_recovery";
  return {
    ...s,
    kind,
    taxesLegs: false,
    exercises: upper,
    run: hasRunPart && miles ? { type: "Easy", structure: null } : null,
    title: hasRunPart && miles ? `Easy run ${miles} mi${hasLift ? " + upper body" : ""}` : hasLift ? "Upper body" : "Walk + mobility",
    rationale: `${s.title} didn't fit this week without two hard days in a row, so it's run easy instead. ${s.rationale}`.trim(),
  };
}

const QUALITY_TYPES = new Set(["Tempo", "Marathon Pace", "Interval"]);

/**
 * One quality run a week once one is done: when a tempo, MP or interval run
 * is already logged this week, any new one a replan adds is run easy instead
 * (Dec 2026 simulation: a replan put a second MP + heavy-legs session three
 * days after the first, the day before the long run).
 */
export function capQuality(sessions: PlanSession[], qualityDone: number): PlanSession[] {
  if (qualityDone < 1) return sessions;
  return sessions.map((s) => {
    const r = plannedRunFor(s);
    return r && QUALITY_TYPES.has(r.type) && !s.fixedDate ? easedVersion(s) : s;
  });
}
