import type { MuscleRegion } from "@/lib/muscles";
import type { RunType } from "@/lib/types";
import type { PaceZones } from "@/lib/paceZones";

/** What a day's session asks for. */
export type PlanDayKind = "lift" | "run" | "lift_and_run" | "active_recovery" | "rest";

export interface PlanExercise {
  name: string;
  sets: number;
  reps: string; // a range, e.g. "6-8"
  /** Suggested load, anchored to the last top set where there's history. */
  target: string | null;
  /** How to do it: two short sentences for a new movement, a one-line reminder for a familiar one. */
  cue: string | null;
  isNew: boolean;
  regions: MuscleRegion[];
  /** Why this load or slot — set by the strength rules ("hit 140x6 — add 5 lb"). */
  note?: string | null;
  /** Part of a rehab programme (lib/rehab.ts): what a bad morning cuts back. */
  rehab?: boolean;
}

/**
 * A session the week needs, independent of which day it lands on. The
 * generator produces these; the scheduler assigns them to days and can
 * reassign them when a day goes off script.
 */
export interface PlanSession {
  id: string;
  kind: PlanDayKind;
  title: string;
  /** Why this session is in the week at all — shown under the title. */
  rationale: string;
  regions: MuscleRegion[];
  exercises: PlanExercise[];
  /** Lower sorts earlier when the scheduler places sessions. */
  priority: number;
  /** 0=Sunday..6=Saturday hint from the generator; the scheduler decides. */
  preferredDow: number | null;
  /** True when heavy legs make this a poor neighbour for a key run day. */
  taxesLegs: boolean;
  /** Planned distance for run sessions, so weekly mileage can be reconciled. */
  miles: number | null;
  /** What the run is. Target paces are derived from the type in code (lib/planner/runPlan). */
  run?: { type: RunType | null; structure: string | null } | null;
  /** Set when the reconciler added or lengthened this run to close a gap. */
  addedByReconciler?: boolean;
  /**
   * Kept from before a replan, pinned to the day it already had. It shows
   * what that day was asked for but never moves to another day — the new
   * plan already accounts for whatever it was.
   */
  frozen?: boolean;
  /**
   * Pinned to this date by code (race day, the shakeout, the no-run days
   * after a race — lib/planner/raceDays.ts). Never placed on another day.
   */
  fixedDate?: string;
}

export type PlanDayStatus = "upcoming" | "today" | "done" | "off_script" | "missed";

export interface PlanDay {
  date: string; // local date key
  /** Sunday of the training week this day belongs to. Set when days from several weeks share a strip. */
  weekStart?: string;
  sessionId: string | null;
  /** Running the marathon plan asks for on this day, if any. */
  runNote: string | null;
  isKeyRunDay: boolean;
  status: PlanDayStatus;
  /** Set once the day is in the past and something was logged. */
  loggedSummary: string | null;
  /** What has been logged on this day so far, so each half of a run + lift day can show as done. */
  loggedRun?: boolean;
  loggedLift?: boolean;
  /** Set when the weekly check moved this day's session (lib/planner/validate.ts). */
  adjustNote?: string | null;
  /** A rule the weekly check couldn't fix — shown on the card. */
  warning?: string | null;
  /** Where the day sits against the long run, computed after placement. */
  contextNote?: string | null;
}

/** One training week touched by the day strip. */
export interface PlanWeekMeta {
  weekStart: string;
  weekEnd: string;
  planWeek: number | null;
  phase: string | null;
  headline: string;
  weeklyMileage: number | null;
  /** A future week with no plan yet — the client asks for it separately. */
  pending: boolean;
  /** Week-level notes from the weekly check, e.g. mileage well off target. */
  warnings?: string[];
}

/**
 * The current week's plan, plus an 11-day strip centred on today that can
 * reach into the previous and next weeks. `days` is the strip; `sessions`
 * covers every week it touches, with ids prefixed by week ("2026-10-11:s3")
 * so weeks can't collide.
 */
export interface WeekPlan {
  /** Today's date key — today's status is "done" once it's logged, so it can't be found by status. */
  today: string;
  weekStart: string;
  weekEnd: string;
  planWeek: number | null;
  phase: string | null;
  headline: string;
  sessions: PlanSession[];
  days: PlanDay[];
  weeks: PlanWeekMeta[];
  /** Today's pace zones and HR caps (lib/paceZones.ts); absent on plans from before they existed. */
  zones?: PaceZones;
  generatedAt: string;
}

export interface RegionSnapshot {
  region: MuscleRegion;
  label: string;
  daysSince: number | null;
  primarySets: number;
  secondarySets: number;
  sessions: number;
  runMiles: number;
}

export interface LiftAnchor {
  name: string;
  lastTopSet: number | null;
  lastDate: string | null;
  sessions: number;
  regions: MuscleRegion[];
}

/** The week's lifting dose — set in code from the block position. */
export interface StrengthDose {
  mode: "base" | "maintain" | "taper" | "build";
  /** Lift sessions the week should carry (lift or lift_and_run). */
  liftSessions: number;
  /** How many of those are heavy lower-body sessions. */
  heavyLower: number;
  guidance: string;
}

/**
 * Everything the generator is allowed to reason from — computed in code so
 * the model never has to infer history, only plan against it.
 */
export interface PlannerContext {
  today: string;
  weekStart: string;
  weekEnd: string;
  daysRemaining: number;
  /** First day still to plan — tomorrow once today has something logged. */
  planFrom: string;
  /** What this week is for, from the goals (lib/goals.ts). */
  block: {
    kind: "race" | "recovery" | "focus" | "base";
    summary: string;
    goal: {
      title: string;
      kind: "race" | "focus";
      date: string;
      priority: "A" | "B" | "C";
      distanceMi: number | null;
      /** Seconds per mile, races with a target time only. */
      goalPace: number | null;
      focus: string | null;
      notes: string | null;
    } | null;
    /** Other races within three weeks (C races, tune-ups): ease off around them. */
    upcoming: { title: string; date: string; distance_mi: number | null; priority: "A" | "B" | "C"; daysAway: number }[];
  };
  /** Days already set in code (race day and the days around it): plan the other days only. */
  fixedDays?: { date: string; title: string }[];
  /** Quality runs (tempo, MP, intervals) already logged this week — a replan doesn't add another. */
  qualityDone?: number;
  /** Recovery weeks only: run limits enforced in code. */
  recovery?: { phase: 1 | 2; maxWeekMiles: number; maxRunMiles: number; note: string };
  /** Focus weeks: where the muscle & athleticism programme is (lib/planner/program.ts). */
  program?: {
    label: string;
    phase: "ramp" | "build" | "deload";
    /** Hard sets per muscle group this week; code tops up or trims to it. */
    sets: Record<string, number>;
    run: { weeklyMiles: number; longRunMiles: number | null; intervals: string | null };
  };
  /** The race block this week sits in (whichever race it builds toward), or null outside one. */
  marathon: {
    planWeek: number;
    totalWeeks?: number;
    phase: string;
    weeklyMileage: number;
    longRunMiles: number;
    focus: string;
    isRecoveryWeek: boolean;
    isRaceWeek: boolean;
    daysToRace: number;
  } | null;
  milesThisWeek: number;
  milesRemaining: number;
  loggedThisWeek: { date: string; kind: "workout" | "run"; summary: string }[];
  regions: RegionSnapshot[];
  neglected: string[];
  liftDaysPerWeek: number;
  runDaysPerWeek: number;
  /** Recent actual weekly mileage, which bounds how fast volume may grow. */
  avgWeeklyMiles: number;
  /** Typical single-run distance, used when sizing an added run. */
  typicalRunMiles: number;
  anchors: LiftAnchor[];
  strengthDose: StrengthDose;
  /** Each logged lift's trend (progressing / stalled / regressing) and the stalls with their fixes. */
  progress: {
    lifts: { lift: string; pattern: string; status: string; trend: string }[];
    stalls: { lift: string; status: string; trend: string; breakers: string[] }[];
  };
  /** Mileage jump or rough runs: hold leg-lift loads. */
  fatigued: boolean;
  /** Last fortnight of runs, newest first — how hard they were and how they felt. */
  recentRuns: { date: string; type: string | null; miles: number | null; feel: string | null }[];
  /** Last few lift sessions, newest first, so the week can rotate movements rather than repeat them. */
  recentLifts: { date: string; summary: string; exercises: string[] }[];
  /** Readiness flags computed from the logs; the planner backs off when any are set. */
  adjustments: string[];
  /** Set when planning a week ahead: what the current week still has scheduled. */
  plannedBeforeWeek?: {
    note: string;
    sessions: { date: string; title: string; kind: PlanDayKind; regions: MuscleRegion[] }[];
  };
}
