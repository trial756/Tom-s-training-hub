/**
 * Planner simulator. Drives the real /api/plan route day by day through
 * months of training against an in-memory database, with a stand-in for the
 * AI planner and simulated athletes who miss days, train off-schedule, log
 * late, split sessions, press Replan, and so on. Every plan the route returns
 * is checked against the planner's own rules, and the logs are scored
 * against what each week asked for.
 *
 *   TZ=America/Chicago npx tsx sim/run.ts [scenario…] [--from=YYYY-MM-DD] [--to=YYYY-MM-DD]
 *
 * Writes sim/out/<scenario>.json and sim/out/summary.md.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { addDays, dowOf, installClock, setClock } from "./clock";
import { FakeDb } from "./fakeDb";
import { makeFakePlanner, rng, type PlannerNoise } from "./fakePlanner";
import { Body, type BodyOptions } from "./body";

installClock();

type Session = {
  id: string; kind: string; title: string; miles: number | null; taxesLegs: boolean; fixedDate?: string;
  run?: { type: string | null; structure: string | null } | null;
  exercises: { name: string; sets: number; reps: string; target: string | null; regions: string[] }[];
  regions: string[];
};
type Day = { date: string; weekStart?: string; sessionId: string | null; status: string; warning?: string | null; adjustNote?: string | null; loggedRun?: boolean; loggedLift?: boolean };
type Plan = { today: string; days: Day[]; sessions: Session[]; weeks: { weekStart: string; pending: boolean; weeklyMileage: number | null; warnings?: string[]; phase: string | null }[] };

// ── Athletes ──────────────────────────────────────────────────────────

type Action =
  | { kind: "planned" }
  | { kind: "skip"; why: string }
  | { kind: "session"; session: Session; why: string } // do another session instead
  | { kind: "liftOnly" }
  | { kind: "runOnly" }
  | { kind: "wrongLift"; why: string } // an upper push day instead of what was planned
  | { kind: "easyInstead"; why: string } // key run logged as an easy run
  | { kind: "junk"; text: string } // logs something that isn't training ("15 min couch sitting")
  | { kind: "fault"; fault: "typo" | "tomorrow" | "double" | "blankSets" | "deleteYesterday" }; // a mistake in the log itself

interface Persona {
  name: string;
  about: string;
  noise?: PlannerNoise;
  /** Log the day's training this many days late (0 = same evening). */
  lateDays?: (date: string, r: () => number) => number;
  /** Press Replan week the morning after a miss. */
  replanAfterMiss?: boolean;
  /** An extra unplanned lift on top of the plan. */
  extraLift?: (date: string, r: () => number) => boolean;
  decide: (ctx: { date: string; today: Session | null; tomorrow: Session | null; r: () => number }) => Action;
  /** When the app is opened (local hour, minute) — default 7:00. */
  open?: [number, number];
  /** When the day's training is logged (local hour) — default 18 (runs at 7). */
  logHour?: number;
  /** An Achilles rehab programme (lib/rehab.ts) set from its first day. */
  rehab?: { startedOn: string; endedOn: string };
  /** Doesn't start the race (race day skipped like any other day). */
  dns?: boolean;
  /**
   * A body whose strength responds to training (sim/body.ts): sets are done
   * for what it can lift, and the report follows whether the app's progress
   * (best set, status, next load) tracks what the body really did.
   */
  body?: BodyOptions;
  /** Last day simulated when no --to is given (long-term personas run a year). */
  until?: string;
  /** Days the app isn't opened at all; the athlete still trains (an easy 4 mi). */
  appOff?: (date: string) => boolean;
}

const inRange = (d: string, from: string, to: string) => d >= from && d <= to;
const isKey = (s: Session | null) => !!s?.run?.type && ["Long", "Tempo", "Marathon Pace", "Interval"].includes(s.run.type);
const hasLift = (s: Session | null) => !!s && (s.kind === "lift" || s.kind === "lift_and_run");

const PERSONAS: Persona[] = [
  { name: "perfect", about: "Does exactly what the plan says, every day.", decide: () => ({ kind: "planned" }) },
  {
    name: "miss25",
    about: "Skips about one day in four, at random.",
    decide: ({ r }) => (r() < 0.25 ? { kind: "skip", why: "random miss" } : { kind: "planned" }),
  },
  {
    name: "vacations",
    about: "Misses whole weeks: Nov 22–29 (peak), Jan 10–17 (programme build) and Feb 7–12.",
    decide: ({ date }) =>
      inRange(date, "2026-11-22", "2026-11-29") || inRange(date, "2027-01-10", "2027-01-17") || inRange(date, "2027-02-07", "2027-02-12")
        ? { kind: "skip", why: "away" }
        : { kind: "planned" },
  },
  {
    name: "sickTaper",
    about: "Sick Dec 6–11 (race week), back for the race; then sick again Dec 27–Jan 2 (programme ramp-in).",
    decide: ({ date }) =>
      inRange(date, "2026-12-06", "2026-12-11") || inRange(date, "2026-12-27", "2027-01-02") ? { kind: "skip", why: "sick" } : { kind: "planned" },
  },
  {
    name: "shuffler",
    about: "Three days in ten does tomorrow's session today instead (training out of order).",
    decide: ({ tomorrow, r }) => (tomorrow && r() < 0.3 ? { kind: "session", session: tomorrow, why: "did tomorrow's" } : { kind: "planned" }),
  },
  {
    name: "halves",
    about: "On run + lift days does only one half (lift or run, 50/50).",
    decide: ({ today, r }) => (today?.kind === "lift_and_run" ? (r() < 0.5 ? { kind: "liftOnly" } : { kind: "runOnly" }) : { kind: "planned" }),
  },
  {
    name: "offScript",
    about: "Half the time trains chest on a planned leg day, and logs a planned key run as an easy run.",
    decide: ({ today, r }) => {
      if (today?.taxesLegs && hasLift(today) && r() < 0.5) return { kind: "wrongLift", why: "push on leg day" };
      if (isKey(today) && today?.run?.type !== "Race" && r() < 0.5) return { kind: "easyInstead", why: "key run done easy" };
      return { kind: "planned" };
    },
  },
  {
    name: "lateLogger",
    about: "Trains as planned but logs 1–2 days late (backdated).",
    lateDays: (_d, r) => (r() < 0.5 ? 1 : 2),
    decide: () => ({ kind: "planned" }),
  },
  {
    name: "replanner",
    about: "Skips a quarter of days and presses Replan week the next morning.",
    replanAfterMiss: true,
    decide: ({ r }) => (r() < 0.25 ? { kind: "skip", why: "random miss" } : { kind: "planned" }),
  },
  {
    name: "doubler",
    about: "Follows the plan and adds an unplanned pull session on a third of run-only days.",
    extraLift: (_d, r) => r() < 0.33,
    decide: () => ({ kind: "planned" }),
  },
  {
    name: "chaos",
    about: "Everything at once, with a sloppy planner (bad day preferences, runs without miles, missing long runs, extra sessions).",
    noise: { badDayPrefs: 0.5, runWithoutMiles: 0.5, dropLongRun: 0.25, extraSession: 0.3, stretchMidLift: 0.5 },
    replanAfterMiss: true,
    lateDays: (_d, r) => (r() < 0.2 ? 1 : 0),
    extraLift: (_d, r) => r() < 0.15,
    decide: ({ today, tomorrow, r }) => {
      const x = r();
      if (x < 0.18) return { kind: "skip", why: "random miss" };
      if (x < 0.3 && tomorrow) return { kind: "session", session: tomorrow, why: "did tomorrow's" };
      if (x < 0.38 && today?.kind === "lift_and_run") return r() < 0.5 ? { kind: "liftOnly" } : { kind: "runOnly" };
      if (x < 0.45 && isKey(today) && today?.run?.type !== "Race") return { kind: "easyInstead", why: "key run done easy" };
      return { kind: "planned" };
    },
  },
  {
    name: "nightOwl",
    about: "Opens the app at 00:30 and logs everything at 23:00 — across the UTC date line every day.",
    open: [0, 30],
    logHour: 23,
    decide: ({ r }) => (r() < 0.1 ? { kind: "skip", why: "random miss" } : { kind: "planned" }),
  },
  {
    name: "appGap",
    about: "Doesn't open the app Nov 29–Dec 6 or Jan 20–27 but keeps running easy 4s; follows the plan otherwise.",
    appOff: (d) => inRange(d, "2026-11-29", "2026-12-06") || inRange(d, "2027-01-20", "2027-01-27"),
    decide: () => ({ kind: "planned" }),
  },
  {
    name: "junkLogs",
    about: "One day in five skips the session and logs something that isn't training instead (couch sitting, a nap, a joke) — saved, never counted.",
    decide: ({ r }) =>
      r() < 0.2 ? { kind: "junk", text: ["15 min couch sitting", "napped 2 hours", "watched football 3h", "lol nothing", "drove to Dallas"][Math.floor(r() * 5)] } : { kind: "planned" },
  },
  {
    name: "faultyLogs",
    about: "Trains as planned but one day in five gets the log itself wrong: a run typed 10× too long, a log dated tomorrow, the same run logged twice, a lift with blank sets, or yesterday's log deleted.",
    decide: ({ r }) => {
      if (r() >= 0.2) return { kind: "planned" };
      const faults = ["typo", "tomorrow", "double", "blankSets", "deleteYesterday"] as const;
      return { kind: "fault", fault: faults[Math.floor(r() * faults.length)] };
    },
  },
  {
    name: "rehab",
    about: "Achilles Phase 1 from Dec 20 to Jan 9 (no running), does what it says, then back to the normal plan.",
    rehab: { startedOn: "2026-12-20", endedOn: "2027-01-09" },
    decide: () => ({ kind: "planned" }),
  },
  {
    name: "dns",
    about: "Random misses, and doesn't start the Dallas Marathon (race day skipped, nothing logged).",
    dns: true,
    decide: ({ r }) => (r() < 0.15 ? { kind: "skip", why: "random miss" } : { kind: "planned" }),
  },
  // ── Long-term progress (Tom, Dec 2026): does following the plan show improvement? ──
  {
    name: "follower",
    about: "Follows the plan for a year (Achilles rehab Dec 20–Jan 9) with a body that gets stronger, aiming for the top of each rep range.",
    body: { ceiling: 1.3 },
    rehab: { startedOn: "2026-12-20", endedOn: "2027-01-09" },
    until: "2027-12-21",
    decide: () => ({ kind: "planned" }),
  },
  {
    name: "followerLowEnd",
    about: "The same year, but doing the bottom of each rep range (how logging used to default).",
    body: { ceiling: 1.3, lowEnd: true },
    rehab: { startedOn: "2026-12-20", endedOn: "2027-01-09" },
    until: "2027-12-21",
    decide: () => ({ kind: "planned" }),
  },
  {
    name: "plateau",
    about: "Follows the plan for a year, but the body tops out about 8% above where it started: the app should say so.",
    body: { ceiling: 1.08 },
    rehab: { startedOn: "2026-12-20", endedOn: "2027-01-09" },
    until: "2027-12-21",
    decide: () => ({ kind: "planned" }),
  },
  {
    name: "sloppyAI",
    about: "A perfect athlete with a sloppy planner — isolates what the code fixes from what the model gets wrong.",
    noise: { badDayPrefs: 1, runWithoutMiles: 0.6, dropLongRun: 0.3, extraSession: 0.5, stretchMidLift: 1 },
    decide: () => ({ kind: "planned" }),
  },
];

// ── The database the route reads ─────────────────────────────────────

const PACE: Record<string, number> = { Easy: 600, Long: 560, Tempo: 460, "Marathon Pace": 490, Interval: 470, Race: 540, Other: 560 };

async function main() {
  const args = process.argv.slice(2);
  const from = args.find((a) => a.startsWith("--from="))?.slice(7) ?? "2026-10-04";
  const toArg = args.find((a) => a.startsWith("--to="))?.slice(5);
  const only = args.filter((a) => !a.startsWith("--"));
  // The year-long progress personas run only when named.
  const personas = only.length ? PERSONAS.filter((p) => only.includes(p.name)) : PERSONAS.filter((p) => !p.body);
  mkdirSync("sim/out", { recursive: true });

  const route = await import("@/app/api/plan/route");
  const { exerciseKey } = await import("@/lib/exerciseNames");
  const { isHard, isLong, hasLegWork, isLight, upperGroupsOf, groupsOfNames } = await import("@/lib/planner/validate");
  const { blockOf, hasRun } = await import("@/lib/planner/blocks");
  const { firstNumber, holdSeconds, isTimed, targetReps } = await import("@/lib/workoutSession");
  const { liftTrends } = await import("@/lib/planner/progression");
  const { blockForWeek, DEFAULT_GOALS } = await import("@/lib/goals");
  const { recoveryCapsFor } = await import("@/lib/planner/raceDays");
  const { unusualRun } = await import("@/lib/runSanity");

  const summaries: string[] = [];

  for (const persona of personas) {
    const to = toArg ?? persona.until ?? "2027-03-13";
    const body = persona.body ? new Body(persona.body) : null;
    const progress: { date: string; lifts: Record<string, { max: number | null; appBest: number | null; status: string; last: string | null }> }[] = [];
    const db = new FakeDb();
    (globalThis as { __TTH_SIM_DB__?: unknown }).__TTH_SIM_DB__ = db;
    const seed = [...persona.name].reduce((a, c) => a * 31 + c.charCodeAt(0), 7);
    const { planner, calls } = makeFakePlanner(seed, persona.noise);
    (globalThis as { __TTH_SIM_PLANNER__?: unknown }).__TTH_SIM_PLANNER__ = planner;
    const r = rng(seed + 1);

    const violations: { date: string; rule: string; detail: string; warned: boolean }[] = [];
    const errors: { date: string; error: string }[] = [];
    const seen = new Map<string, string[]>(); // date → titles seen each morning before it
    const actions: { date: string; planned: string | null; did: string }[] = [];
    const pendingLogs: { at: string; date: string; workout?: Record<string, unknown>; run?: Record<string, unknown> }[] = [];
    let missedYesterday = false;
    const junkDays = new Set<string>();
    if (persona.rehab)
      db.table("sync_state").push({
        key: "rehab",
        value: { active: true, condition: "achilles", phase: 1, cardio: ["bike", "elliptical"], ...persona.rehab },
      });
    const inRehab = (d: string) => !!persona.rehab && d >= persona.rehab.startedOn && d <= persona.rehab.endedOn;
    const local = (iso: string) => new Date(iso).toLocaleDateString("en-CA");
    let clientSeq = 0;

    const tag = (name: string, regions: string[]) => {
      const key = exerciseKey(name);
      const rows = db.table("exercise_muscles");
      if (!key || rows.some((x) => x.key === key) || !regions.length) return;
      rows.push({ key, display_name: name, primary_muscles: regions, secondary_muscles: [], source: "sim" });
    };
    const loggedAt = (date: string, hour: number) =>
      new Date(`${date}T${String(persona.logHour ?? hour).padStart(2, "0")}:${persona.logHour ? "45" : "00"}:00`).toISOString();
    const workoutRow = (date: string, title: string, exs: Session["exercises"]) => {
      const exercises = exs.map((e) => {
        tag(e.name, e.regions);
        const timed = isTimed(e.reps, e.name);
        const n = Math.max(1, Number(e.sets) || 3);
        const w = Number(firstNumber(e.target)) || null;
        // A body that lifts what it can (long-term personas); otherwise the target, top of the range, as logging defaults.
        if (body && w && !timed)
          return { name: e.name, sets: body.perform(date, e.name, n, e.reps, w).map((x) => ({ ...x, weight_unit: "lb" })) };
        return {
          name: e.name,
          sets: Array.from({ length: n }, () =>
            timed ? { reps: null, weight: null, weight_unit: null, seconds: Number(holdSeconds(e.reps)) || 30 } : { reps: Number(targetReps(e.reps)) || 10, weight: w, weight_unit: w ? "lb" : null }
          ),
        };
      });
      return { logged_at: loggedAt(date, 18), raw_text: title, summary: title, exercises, muscle_groups: [], client_id: `c${++clientSeq}` };
    };
    const runRow = (date: string, type: string, miles: number) => ({
      logged_at: loggedAt(date, 7),
      run_type: type,
      distance_miles: miles,
      duration_seconds: Math.round(miles * (PACE[type] ?? 560)),
      pace_seconds_per_mile: PACE[type] ?? 560,
      avg_hr: type === "Easy" ? 145 : 160,
      max_hr: 178,
      summary: `${miles} mi ${type}`,
      feel: "Good",
      client_id: `c${++clientSeq}`,
    });
    const liftPart = (s: Session) => s.exercises.filter((e) => blockOf(e, hasRun(s as never)) === "main" || s.kind !== "run");

    const getPlan = async (): Promise<Plan | null> => {
      const t0 = Date.now(), m0 = process.memoryUsage().rss;
      const res = await route.GET({ nextUrl: new URL("http://sim/api/plan") } as never);
      if (process.env.SIM_MEM && (Date.now() - t0 > 2000 || process.memoryUsage().rss - m0 > 300e6)) console.error("SLOW GET", new Date().toISOString(), Date.now() - t0, "ms", Math.round((process.memoryUsage().rss - m0) / 1e6), "MB");
      const j = (await res.json()) as { plan?: Plan; error?: string };
      if (!j.plan) throw new Error(j.error ?? "no plan");
      return j.plan;
    };
    const post = async (q: string) => {
      const t0 = Date.now(), m0 = process.memoryUsage().rss;
      const res = await route.POST({ nextUrl: new URL(`http://sim/api/plan?${q}`) } as never);
      if (process.env.SIM_MEM && (Date.now() - t0 > 2000 || process.memoryUsage().rss - m0 > 300e6)) console.error("SLOW POST", q, new Date().toISOString(), Date.now() - t0, "ms", Math.round((process.memoryUsage().rss - m0) / 1e6), "MB");
      const j = (await res.json()) as { error?: string };
      if (j.error) throw new Error(j.error);
    };

    for (let date = from; date <= to; date = addDays(date, 1)) {
      // Late logs land the morning they're entered, dated when they happened.
      setClock(date, 6);
      for (const l of pendingLogs.filter((x) => x.at <= date)) {
        if (l.workout) db.table("workouts").push({ id: `w${clientSeq}`, ...l.workout });
        if (l.run) db.table("runs").push({ id: `r${clientSeq}`, ...l.run });
      }
      pendingLogs.splice(0, pendingLogs.length, ...pendingLogs.filter((x) => x.at > date));

      if (persona.appOff?.(date)) {
        // Training without the app: an easy run, logged by the watch.
        db.table("runs").push({ id: `r${++clientSeq}`, ...runRow(date, "Easy", 4) });
        actions.push({ date, planned: null, did: "app not opened: easy 4" });
        continue;
      }
      setClock(date, persona.open?.[0] ?? 7, persona.open?.[1] ?? 0);
      let fetched: Plan | null = null;
      try {
        if (persona.replanAfterMiss && missedYesterday) await post("week=current");
        fetched = await getPlan();
        const first: Plan = fetched!;
        for (const w of first.weeks.filter((x) => x.pending)) await post(`week=${w.weekStart}&ensure=1`);
        if (first.weeks.some((x) => x.pending)) fetched = await getPlan();
      } catch (e) {
        errors.push({ date, error: e instanceof Error ? `${e.message}\n${e.stack?.split("\n").slice(1, 4).join("\n")}` : String(e) });
        continue;
      }
      const plan: Plan = fetched!;
      if (process.env.SIM_MEM) {
        const sizes = ["week_plans", "workouts", "runs", "sync_state"].map((t) => `${t}=${db.table(t).length}/${Math.round(JSON.stringify(db.table(t)).length / 1024)}k`);
        console.error(date, Math.round(process.memoryUsage().heapUsed / 1e6) + "MB rss " + Math.round(process.memoryUsage().rss / 1e6) + " ext " + Math.round(process.memoryUsage().external / 1e6) + " total " + Math.round(process.memoryUsage().heapTotal / 1e6), sizes.join(" "));
      }
      const sById = new Map(plan.sessions.map((s) => [s.id, s]));
      const sOn = (d: string) => {
        const day = plan.days.find((x) => x.date === d);
        return day?.sessionId ? sById.get(day.sessionId) ?? null : null;
      };
      for (const d of plan.days) if (d.date >= date) seen.set(d.date, [...(seen.get(d.date) ?? []), sOn(d.date)?.title ?? "—"]);

      // ── Checks on what the athlete is shown this morning ──
      const upcoming = plan.days.filter((d) => d.date >= date);
      const flag = (d: string, rule: string, detail: string) =>
        violations.push({ date, rule, detail: `${d}: ${detail}`, warned: !!plan.days.find((x) => x.date === d)?.warning });
      for (const d of plan.days)
        if (junkDays.has(d.date) && d.date < date && (d.status === "done" || d.loggedLift))
          flag(d.date, "a non-training log counted as training", `${sOn(d.date)?.title} shown ${d.status}`);
      const ids = new Map<string, string>();
      for (const d of upcoming) {
        const s = sOn(d.date);
        if (inRehab(d.date) && (s?.miles || s?.run?.type)) flag(d.date, "running planned during rehab", s!.title);
        if (inRehab(d.date) && s && !d.sessionId!.includes("rehab-") && !(d.date === date && d.status === "done"))
          flag(d.date, "rehab day without its rehab session", s.title);
        if (persona.rehab && d.date > persona.rehab.endedOn && d.sessionId?.includes("rehab-")) flag(d.date, "rehab session after rehab ended", s?.title ?? "");
        if (!s) flag(d.date, "blank day", "no session");
        if (d.sessionId) {
          if (ids.has(d.sessionId)) flag(d.date, "same session on two days", `${s?.title} also on ${ids.get(d.sessionId)}`);
          ids.set(d.sessionId, d.date);
        }
        const prev = addDays(d.date, -1);
        const ps = sOn(prev);
        const prevUpcoming = prev >= date;
        if (prevUpcoming && isHard(ps as never) && isHard(s as never)) flag(d.date, "hard days back to back", `${ps?.title} then ${s?.title}`);
        if (prevUpcoming && isLong(s as never) && hasLegWork(ps as never) && !isHard(ps as never)) flag(d.date, "legs the day before the long run", `${ps?.title}`);
        // A long run already past counts only if it was run.
        const prevLongMiles = prevUpcoming && isLong(ps as never) ? ps?.miles ?? 0 : 0;
        const loggedLong = (db.table("runs") as { logged_at: string; distance_miles: number }[]).some(
          (x) => new Date(x.logged_at).toLocaleDateString("en-CA") === prev && x.distance_miles >= 16
        );
        if ((prevLongMiles >= 16 || loggedLong) && !isLight(s as never) && s?.run?.type !== "Race") flag(d.date, "not light the day after a 16+ long run", `${s?.title}`);
        if (s?.run?.type === "Race" && d.date !== "2026-12-13" && d.date !== "2027-02-28") flag(d.date, "race on the wrong day", s.title);
        if (["2026-12-14", "2026-12-15", "2026-12-16"].includes(d.date) && s?.miles) flag(d.date, "running in the no-run days after the race", s.title);
        if (d.date >= "2026-12-06" && d.date <= "2026-12-12" && s?.run?.type === "Long") flag(d.date, "long run in race week", s.title);
        if (d.date >= "2026-12-13" && d.date <= "2026-12-26" && s?.run?.type !== "Race" && s?.miles) {
          const caps = recoveryCapsFor("2026-12-13", 26.2, d.date < "2026-12-20" ? "2026-12-13" : "2026-12-20");
          if (s.miles > caps.maxRunMiles) flag(d.date, "recovery run over its cap", `${s.title} ${s.miles} mi > ${caps.maxRunMiles}`);
        }
        if (s && hasLift(s)) {
          const blocks = s.exercises.map((e) => blockOf(e, hasRun(s as never)));
          const firstMain = blocks.indexOf("main");
          const lastMain = blocks.lastIndexOf("main");
          if (blocks.slice(firstMain, lastMain).some((b) => b !== "main")) flag(d.date, "stretch in the middle of a lift (order)", s.title);
        }
        // Today's lift repeats yesterday's logged lift (the Nov 12 bug).
        if (d.date === date && hasLift(s)) {
          const ylog = (db.table("workouts") as { logged_at: string; exercises: { name: string }[] }[]).filter(
            (x) => new Date(x.logged_at).toLocaleDateString("en-CA") === prev
          );
          const yNames = new Set(ylog.flatMap((x) => x.exercises.map((e) => exerciseKey(e.name))));
          const main = s!.exercises.filter((e) => blockOf(e, hasRun(s as never)) === "main").map((e) => exerciseKey(e.name));
          const overlap = main.filter((n) => yNames.has(n)).length;
          if (main.length >= 3 && overlap / main.length >= 0.6) flag(d.date, "repeats yesterday's workout", `${s!.title} (${overlap}/${main.length} same lifts)`);
        }
      }

      // The current week's miles (logged + still planned) against its target.
      {
        const wk = plan.weeks.find((w) => w.weekStart <= date && addDays(w.weekStart, 6) >= date);
        const target = wk?.weeklyMileage ?? null;
        // Tuesday: the strip (today ± 5) then holds the whole week.
        if (target && dowOf(date) === 2) {
          const logged = (db.table("runs") as { logged_at: string; distance_miles: number; run_type: string }[])
            .filter((x) => {
              const d = new Date(x.logged_at).toLocaleDateString("en-CA");
              return d >= wk!.weekStart && d < date && x.run_type !== "Race";
            })
            .reduce((a, x) => a + Number(x.distance_miles), 0);
          const planned =
            logged +
            plan.days
              .filter((d) => d.date >= date && d.date <= addDays(wk!.weekStart, 6))
              .reduce((a, d) => {
                const s = sOn(d.date);
                return a + (s?.run?.type !== "Race" && s?.miles ? s.miles : 0);
              }, 0);
          if (planned > target * 1.3) flag(date, "week planned well over its mileage target", `${Math.round(planned)} mi (done + planned) vs ${target}`);
          if (planned < target * 0.7) flag(date, "week planned well under its mileage target", `${Math.round(planned)} mi (done + planned) vs ${target}`);
        }
      }

      // ── The athlete's day ──
      const today = sOn(date);
      const tomorrow = sOn(addDays(date, 1));
      const forced = today?.run?.type === "Race" && !persona.dns;
      const act = forced ? ({ kind: "planned" } as Action) : persona.decide({ date, today, tomorrow, r });
      const late = persona.lateDays ? persona.lateDays(date, r) : 0;
      const logs: { workout?: Record<string, unknown>; run?: Record<string, unknown> }[] = [];
      const doSession = (s: Session | null, parts: { lift: boolean; run: boolean } = { lift: true, run: true }) => {
        if (!s) return "nothing planned";
        const out: string[] = [];
        if (parts.lift && (hasLift(s) || s.kind === "active_recovery" || (s.kind === "run" && s.exercises.length))) {
          logs.push({ workout: workoutRow(date, s.title, s.exercises) });
          out.push("lift");
        }
        if (parts.run && s.miles && s.run?.type) {
          logs.push({ run: runRow(date, s.run.type, s.miles) });
          out.push(`${s.miles} mi ${s.run.type}`);
        }
        return out.join(" + ") || "nothing";
      };
      let did = "";
      if (act.kind === "skip") did = `skipped (${act.why})`;
      else if (act.kind === "planned") did = doSession(today);
      else if (act.kind === "session") did = `${act.why}: ${doSession(act.session)}`;
      else if (act.kind === "liftOnly") did = `lift only: ${doSession(today, { lift: true, run: false })}`;
      else if (act.kind === "runOnly") did = `run only: ${doSession(today, { lift: false, run: true })}`;
      else if (act.kind === "wrongLift") {
        const push = [
          { name: "Barbell Bench Press", sets: 4, reps: "6", target: "155 lb", regions: ["chest", "triceps"] },
          { name: "Cable Fly", sets: 3, reps: "12", target: "50 lb", regions: ["chest"] },
          { name: "Tricep Pushdown", sets: 3, reps: "12", target: "45 lb", regions: ["triceps"] },
        ];
        logs.push({ workout: workoutRow(date, "Chest (instead of legs)", push) });
        if (today?.miles && today.run?.type) logs.push({ run: runRow(date, today.run.type, today.miles) });
        did = `${act.why}`;
      } else if (act.kind === "easyInstead") {
        if (today?.miles) logs.push({ run: runRow(date, "Easy", Math.min(today.miles, 6)) });
        if (today && hasLift(today)) logs.push({ workout: workoutRow(date, today.title, liftPart(today)) });
        did = `${act.why}`;
      }
      if (persona.extraLift && today?.kind === "run" && act.kind !== "skip" && persona.extraLift(date, r)) {
        logs.push({
          workout: workoutRow(date, "Extra pull", [
            { name: "Lat Pulldown", sets: 3, reps: "10", target: "120 lb", regions: ["lats", "biceps"] },
            { name: "Barbell Curl", sets: 3, reps: "10", target: "65 lb", regions: ["biceps"] },
          ]),
        });
        did += " + extra pull";
      }
      else if (act.kind === "junk") {
        // What the parser stores for a non-training entry: no exercises, flagged.
        logs.push({ workout: { logged_at: loggedAt(date, 18), raw_text: act.text, summary: act.text, exercises: [], muscle_groups: [], type: "other", calories_burned_est: null, total_duration_min: 15, counts_as_training: false, not_training_reason: "Not exercise", client_id: `c${++clientSeq}` } });
        junkDays.add(date);
        did = `junk log: ${act.text}`;
      }
      else if (act.kind === "fault") {
        const f = act.fault;
        did = `${doSession(today)} — fault: ${f}`;
        if (f === "typo") {
          const run = logs.find((l) => l.run)?.run;
          if (run) {
            run.distance_miles = Number(run.distance_miles) * 10;
            // The Runs form catches it (lib/runSanity) and the athlete fixes the distance.
            if (unusualRun(run as never)) run.distance_miles = Number(run.distance_miles) / 10;
            else did += " (not caught)";
          }
        } else if (f === "tomorrow") {
          for (const l of logs) {
            const row = l.workout ?? l.run!;
            row.logged_at = new Date(Date.parse(String(row.logged_at)) + 86400000).toISOString();
          }
        } else if (f === "double") {
          const run = logs.find((l) => l.run)?.run;
          // The second entry is dropped by POST /api/runs (same day, distance and time).
          if (run) did += " (second entry dropped)";
        } else if (f === "blankSets") {
          const w = logs.find((l) => l.workout)?.workout as { exercises: { name: string; sets: unknown[] }[] } | undefined;
          if (w) w.exercises = [...w.exercises.map((e, i) => (i === 0 ? { ...e, sets: [{ reps: null, weight: null }] } : e)), { name: "", sets: [] }];
        } else if (f === "deleteYesterday") {
          const y = addDays(date, -1);
          for (const t of ["workouts", "runs"]) {
            const rows = db.table(t);
            const i = rows.findIndex((x) => local(String(x.logged_at)) === y);
            if (i >= 0) rows.splice(i, 1);
          }
        }
      }
      missedYesterday = act.kind === "skip" || act.kind === "junk";
      // Saturday nights: what the Progress tab would show for every lift, against the true max.
      if (body && dowOf(date) === 6) {
        const logged = [...(db.table("workouts") as { logged_at: string; counts_as_training?: boolean; exercises: never[] }[]), ...logs.filter((l) => l.workout).map((l) => l.workout as never)];
        const trends = liftTrends(logged.filter((w: { counts_as_training?: boolean }) => w.counts_as_training !== false), new Date(`${date}T23:00:00`));
        const snap: (typeof progress)[number]["lifts"] = {};
        for (const [key, t] of trends) {
          if (!body.lifts.has(key)) continue;
          snap[key] = { max: body.maxOn(key, date), appBest: t.best?.e1rm ?? null, status: t.status, last: t.last ? `${t.last.topWeight}x${t.last.repsAtTop}` : null };
        }
        progress.push({ date, lifts: snap });
      }
      actions.push({ date, planned: today?.title ?? null, did });
      if (late > 0) for (const l of logs) pendingLogs.push({ at: addDays(date, late), date, ...l });
      else
        for (const l of logs) {
          if (l.workout) db.table("workouts").push({ id: `w${clientSeq}`, ...l.workout });
          if (l.run) db.table("runs").push({ id: `r${clientSeq}`, ...l.run });
        }
    }

    // ── Scoring the weeks: what was asked against what was logged ──
    const weeks: Record<string, unknown>[] = [];
    const plans = db.table("week_plans") as { week_start: string; context?: { marathon?: { weeklyMileage: number; longRunMiles: number; isRaceWeek: boolean } | null; program?: { run: { weeklyMiles: number; longRunMiles: number | null }; label: string } | null; recovery?: { maxWeekMiles: number } | null; rehab?: unknown; strengthDose?: { liftSessions: number } } }[];
    const runs = db.table("runs") as { logged_at: string; distance_miles: number; run_type: string }[];
    const workouts = db.table("workouts") as { logged_at: string; exercises: { name: string }[] }[];
    for (let ws = from; ws <= to; ws = addDays(ws, 7)) {
      if (dowOf(ws) !== 0) {
        ws = addDays(ws, -dowOf(ws));
        if (ws < from) continue;
      }
      const we = addDays(ws, 6);
      const p = plans.find((x) => x.week_start === ws);
      const block = blockForWeek(DEFAULT_GOALS, ws, ws);
      const rehabWeek = !!p?.context?.rehab;
      const target = rehabWeek ? null : p?.context?.marathon?.weeklyMileage ?? p?.context?.program?.run.weeklyMiles ?? p?.context?.recovery?.maxWeekMiles ?? null;
      const longAsk = rehabWeek || p?.context?.marathon?.isRaceWeek ? null : p?.context?.marathon?.longRunMiles ?? p?.context?.program?.run.longRunMiles ?? null;
      const wRuns = runs.filter((x) => local(x.logged_at) >= ws && local(x.logged_at) <= we && x.run_type !== "Race");
      const miles = Math.round(wRuns.reduce((a, x) => a + Number(x.distance_miles), 0) * 10) / 10;
      const longest = Math.max(0, ...wRuns.map((x) => Number(x.distance_miles)));
      const liftDays = new Set(workouts.filter((x) => local(x.logged_at) >= ws && local(x.logged_at) <= we && x.exercises.some((e) => !/walk|stretch|swing|skip/i.test(e.name))).map((x) => local(x.logged_at))).size;
      weeks.push({
        week: ws,
        block: block.summary,
        target,
        miles,
        pctOfTarget: target ? Math.round((miles / target) * 100) : null,
        longAsk,
        longest,
        longDone: longAsk ? longest >= longAsk * 0.8 : null,
        liftsAsked: p?.context?.strengthDose?.liftSessions ?? null,
        liftDays,
      });
    }
    // Longest gap per upper-body group in what was actually lifted.
    const gaps: Record<string, number> = {};
    for (const g of ["chest", "back", "shoulders"]) {
      const dates = [...new Set(workouts.filter((w) => groupsOfNames(w.exercises.map((e) => e.name)).includes(g as never)).map((w) => local(w.logged_at)))].sort();
      let max = 0;
      for (let i = 1; i < dates.length; i++) max = Math.max(max, Math.round((Date.parse(dates[i]) - Date.parse(dates[i - 1])) / 86400000));
      gaps[g] = max;
    }
    // Churn: how often a day's session changed between the mornings it was seen.
    const churn = [...seen.entries()]
      .map(([d, titles]) => ({ date: d, changes: titles.filter((t, i) => i > 0 && t !== titles[i - 1]).length, titles }))
      .filter((x) => x.changes >= 3)
      .sort((a, b) => b.changes - a.changes);
    const byRule = new Map<string, { count: number; warned: number; examples: string[] }>();
    for (const v of violations) {
      const e = byRule.get(v.rule) ?? { count: 0, warned: 0, examples: [] };
      e.count++;
      if (v.warned) e.warned++;
      if (e.examples.length < 4) e.examples.push(`(seen ${v.date}) ${v.detail}`);
      byRule.set(v.rule, e);
    }
    const report = {
      persona: persona.name,
      about: persona.about,
      days: actions.length,
      plannerCalls: calls.length,
      errors,
      violations: Object.fromEntries(byRule),
      weeks,
      maxGapDays: gaps,
      churn: churn.slice(0, 15),
      actions,
    };
    writeFileSync(`sim/out/${persona.name}.json`, JSON.stringify(report, null, 2));
    if (body) {
      const md = progressReport(persona, body, progress);
      writeFileSync(`sim/out/progress-${persona.name}.md`, md);
      summaries.push(md);
    }

    const raceWeeks = weeks.filter((w) => typeof w.target === "number");
    const under = raceWeeks.filter((w) => (w.pctOfTarget as number) < 75).map((w) => `${w.week} ${w.miles}/${w.target}`);
    const over = raceWeeks.filter((w) => (w.pctOfTarget as number) > 125).map((w) => `${w.week} ${w.miles}/${w.target}`);
    const longMissed = weeks.filter((w) => w.longDone === false).map((w) => `${w.week} (asked ${w.longAsk}, longest ${w.longest})`);
    summaries.push(
      [
        `### ${persona.name}`,
        persona.about,
        `- days simulated: ${actions.length}, planner calls: ${calls.length}, errors: ${errors.length}${errors.length ? ` — first: ${errors[0].date} ${errors[0].error.split("\n")[0]}` : ""}`,
        `- rule violations shown to the athlete (warned / total):`,
        ...[...byRule.entries()].map(([k, v]) => `  - ${k}: ${v.warned}/${v.count} — e.g. ${v.examples[0]}`),
        `- weeks under 75% of mileage target: ${under.length}${under.length ? ` (${under.slice(0, 6).join(", ")})` : ""}`,
        `- weeks over 125%: ${over.length}${over.length ? ` (${over.slice(0, 6).join(", ")})` : ""}`,
        `- long run not done: ${longMissed.length}${longMissed.length ? ` (${longMissed.slice(0, 6).join(", ")})` : ""}`,
        `- longest gap lifted (days): chest ${gaps.chest}, back ${gaps.back}, shoulders ${gaps.shoulders}`,
        `- days whose plan changed 3+ times before they arrived: ${churn.length}${churn.length ? ` (worst ${churn[0].date}: ${churn[0].changes} changes)` : ""}`,
        "",
      ].join("\n")
    );
    console.log(`done ${persona.name}: ${violations.length} violations, ${errors.length} errors`);
  }
  writeFileSync("sim/out/summary.md", summaries.join("\n"));
  console.log("\n" + summaries.join("\n"));
}

/**
 * The long-term report: for the most-trained lifts, what the body really did
 * against what the app showed, month by month, and where the two disagree —
 * a stall the app called progress, or progress it called a stall.
 */
function progressReport(
  persona: Persona,
  body: Body,
  progress: { date: string; lifts: Record<string, { max: number | null; appBest: number | null; status: string; last: string | null }> }[]
): string {
  const counts = [...body.lifts.entries()].map(([k, l]) => [k, l.history.length - 1] as const).filter(([, n]) => n >= 10);
  const tracked = counts.sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => k);
  const pct = (a: number, b: number) => `${b >= a ? "+" : ""}${Math.round(((b - a) / a) * 1000) / 10}%`;
  const lines = [`### progress · ${persona.name}`, persona.about, ""];

  const falseStall: string[] = [];
  const missedStall: string[] = [];
  const firstFlat = new Map<string, string>();
  const firstStalled = new Map<string, string>();
  for (const key of tracked) {
    const series = progress.map((p) => ({ date: p.date, ...p.lifts[key] })).filter((x) => x.max != null);
    for (let i = 0; i < series.length; i++) {
      const x = series[i];
      const back4 = series[i - 4];
      const back6 = series[i - 6];
      if (x.status === "stalled" && back4 && x.max! >= back4.max! * 1.02) falseStall.push(`${x.date} ${body.lifts.get(key)!.name}: called stalled, true max ${back4.max}→${x.max}`);
      const flat = back6 && x.max! < back6.max! * 1.005;
      if (flat && !firstFlat.has(key)) firstFlat.set(key, x.date);
      // A real new best is followed by a few weeks of "progressing"; only a best that hasn't moved in 6 weeks either is a miss.
      const appFlat = back6 && x.appBest != null && back6.appBest != null && x.appBest <= back6.appBest;
      if (flat && appFlat && x.status === "progressing" && firstFlat.has(key) && Date.parse(x.date) - Date.parse(firstFlat.get(key)!) > 28 * 86400000)
        missedStall.push(`${x.date} ${body.lifts.get(key)!.name}: true max flat ${back6.max}→${x.max} for 6+ weeks, shown progressing`);
      if (x.status === "stalled" && !firstStalled.has(key) && firstFlat.has(key)) firstStalled.set(key, x.date);
    }
  }

  lines.push("| lift | true max: start → end | app's best: start → end | status at end |", "|---|---|---|---|");
  for (const key of tracked) {
    const series = progress.map((p) => p.lifts[key]).filter((x) => x?.max != null);
    const withApp = series.filter((x) => x.appBest != null);
    if (!series.length || !withApp.length) continue;
    const l = body.lifts.get(key)!;
    const a0 = withApp[0].appBest!, a1 = withApp[withApp.length - 1].appBest!;
    lines.push(`| ${l.name} | ${l.start} → ${Math.round(l.max)} (${pct(l.start, l.max)}) | ${a0} → ${a1} (${pct(a0, a1)}) | ${series[series.length - 1].status} |`);
  }
  lines.push("", "Month by month (true max / app's best · status):", "");
  const months = progress.filter((p, i) => i === 0 || p.date.slice(0, 7) !== progress[i - 1].date.slice(0, 7));
  lines.push(`| month | ${tracked.map((k) => body.lifts.get(k)!.name).join(" | ")} |`, `|---|${tracked.map(() => "---").join("|")}|`);
  for (const m of months)
    lines.push(`| ${m.date.slice(0, 7)} | ${tracked.map((k) => (m.lifts[k] ? `${m.lifts[k].max} / ${m.lifts[k].appBest ?? "—"} · ${m.lifts[k].status}` : "—")).join(" | ")} |`);
  lines.push(
    "",
    `- called stalled while really improving (2%+ in 4 weeks): ${falseStall.length}${falseStall.length ? ` — e.g. ${falseStall.slice(0, 3).join("; ")}` : ""}`,
    `- shown progressing while really flat for 6+ weeks: ${missedStall.length}${missedStall.length ? ` — e.g. ${missedStall.slice(0, 3).join("; ")}` : ""}`,
    `- plateaus noticed: ${[...firstFlat.keys()].filter((k) => tracked.includes(k)).map((k) => `${body.lifts.get(k)!.name} flat from ${firstFlat.get(k)}, flagged ${firstStalled.get(k) ?? "never"}`).join("; ") || "none"}`,
    ""
  );
  return lines.join("\n");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
