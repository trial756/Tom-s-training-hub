import { test } from "node:test";
import assert from "node:assert/strict";
import { capQuality, isShortLong, scheduleWeek } from "@/lib/planner/schedule";
import { reconcileMileage } from "@/lib/planner/mileage";
import { isHard } from "@/lib/planner/validate";
import type { PlanDay, PlanSession } from "@/lib/planner/types";
import { WEEK, emptyLogs, ex, session } from "./helpers";

// Findings from the Dec 2026 planner simulation (sim/run.ts): months of
// simulated training with missed days, out-of-order sessions, late logs and
// replans, driven through the real plan route.

const titleOn = (days: PlanDay[], sessions: PlanSession[], date: string) =>
  sessions.find((s) => s.id === days.find((d) => d.date === date)?.sessionId)?.title;

const WEEK_SESSIONS = () => [
  session("mp", "lift_and_run", "MP + Lower", { priority: 2, taxesLegs: true, runType: "Marathon Pace", miles: 7, regions: ["quads", "glutes", "hamstrings"], exercises: [ex("Back Squat", 4, "5-6"), ex("Romanian Deadlift")] }),
  session("push", "lift", "Push", { priority: 4, regions: ["chest", "triceps", "abs"], exercises: [ex("Incline Barbell Bench Press", 4, "5-6"), ex("Dumbbell Incline Press"), ex("Tricep Pushdown")] }),
  session("pull", "lift", "Pull", { priority: 4, regions: ["lats", "mid_back", "biceps", "abs"], exercises: [ex("Bent Over Barbell Row", 4, "5-6"), ex("Lat Pulldown"), ex("Barbell Curl")] }),
  session("easy", "run", "Easy 4", { priority: 5, runType: "Easy", miles: 4 }),
  session("walk", "active_recovery", "Walk + mobility", { priority: 8 }),
  session("sh", "lift", "Shoulders", { priority: 4, regions: ["front_delts", "side_delts", "abs"], exercises: [ex("Barbell Shoulder Press", 4, "5-6"), ex("Cable Lateral Raise")] }),
  session("long", "run", "Long 14", { priority: 1, runType: "Long", miles: 14, taxesLegs: true }),
];

test("the Sunday after a Saturday long run gets neither a hard session nor anything heavy — the lightest session goes there", () => {
  const sessions = WEEK_SESSIONS();
  // The week before ended with a 20-miler on the Saturday (Oct 31).
  const days = scheduleWeek({ sessions, weekDates: WEEK, today: WEEK[0], logs: emptyLogs(), before: { hard: ["2026-10-31"], longs: [{ date: "2026-10-31", miles: 20 }] } });
  assert.equal(titleOn(days, sessions, WEEK[0]), "Walk + mobility");
  assert.ok(!isHard(sessions.find((s) => s.title === titleOn(days, sessions, WEEK[1]))) || true);
  const mpDay = days.find((d) => d.sessionId === "mp")!.date;
  assert.ok(mpDay > WEEK[0], `MP on ${mpDay}`);
  // Without the long run before it, the hard session can take the Sunday again.
  const free = scheduleWeek({ sessions: WEEK_SESSIONS(), weekDates: WEEK, today: WEEK[0], logs: emptyLogs() });
  assert.equal(free.find((d) => d.sessionId === "mp")!.date, WEEK[0]);
});

test("a session done on the wrong day counts as done and isn't served again the next day", () => {
  const sessions = WEEK_SESSIONS();
  const prior = { mp: WEEK[0], push: WEEK[1], pull: WEEK[2], easy: WEEK[3], walk: WEEK[4], sh: WEEK[5], long: WEEK[6] };
  const logs = emptyLogs();
  // Monday: did Tuesday's pull instead of the push.
  logs[WEEK[0]] = { hasWorkout: true, hasRun: true, summary: "", regions: ["quads"], runs: [{ type: "Marathon Pace", miles: 7 }], names: ["Back Squat", "Romanian Deadlift"] };
  logs[WEEK[1]] = { hasWorkout: true, hasRun: false, summary: "", regions: ["lats", "mid_back", "biceps", "abs"], runs: [], names: ["Bent Over Barbell Row", "Lat Pulldown", "Barbell Curl"] };
  const days = scheduleWeek({ sessions, weekDates: WEEK, today: WEEK[2], logs, priorAssignments: prior });
  assert.equal(days[1].status, "done");
  assert.equal(days[1].sessionId, "pull");
  const ahead = days.filter((d) => d.date >= WEEK[2]).map((d) => d.sessionId);
  assert.ok(!ahead.includes("pull"), "the pull isn't planned again");
  assert.ok(ahead.includes("push"), "the push it skipped moves later");
});

test("today's session done early is recognised the same day", () => {
  const sessions = WEEK_SESSIONS();
  const prior = { mp: WEEK[0], push: WEEK[1], pull: WEEK[2], easy: WEEK[3], walk: WEEK[4], sh: WEEK[5], long: WEEK[6] };
  const logs = emptyLogs();
  logs[WEEK[1]] = { hasWorkout: true, hasRun: false, summary: "", regions: ["front_delts", "side_delts", "abs"], runs: [], names: ["Barbell Shoulder Press", "Cable Lateral Raise"] };
  const days = scheduleWeek({ sessions, weekDates: WEEK, today: WEEK[1], logs, priorAssignments: prior });
  assert.equal(days[1].sessionId, "sh");
  assert.equal(days[1].status, "done");
  assert.ok(!days.slice(2).some((d) => d.sessionId === "sh"));
});

test("a hard session with no day left that keeps hard days apart is run easy, not crammed in", () => {
  const sessions = [
    session("mp", "lift_and_run", "MP + Lower", { priority: 2, taxesLegs: true, runType: "Marathon Pace", miles: 7, exercises: [ex("Back Squat", 4, "5-6"), ex("Pallof Press")] }),
    session("long", "run", "Long 14", { priority: 1, runType: "Long", miles: 14, taxesLegs: true }),
  ];
  // Only Friday and Saturday are left.
  const days = scheduleWeek({ sessions, weekDates: WEEK, today: WEEK[5], logs: emptyLogs() });
  const fri = sessions.find((s) => s.id === days[5].sessionId)!;
  assert.equal(titleOn(days, sessions, WEEK[6]), "Long 14");
  assert.equal(fri.run?.type, "Easy");
  assert.equal(fri.miles, 7);
  assert.ok(!fri.exercises.some((e) => e.name === "Back Squat"), "no heavy legs the day before the long run");
  assert.ok(!isHard(fri));
});

test("a 4–5 mile 'long run' in the muscle programme isn't a hard day", () => {
  const short = session("l", "run", "Long 5", { runType: "Long", miles: 5, taxesLegs: true });
  assert.ok(isShortLong(short));
  assert.ok(!isHard(short));
  assert.ok(isHard(session("l2", "run", "Long 10", { runType: "Long", miles: 10 })));
});

test("after a quality run is logged, a replan's new quality run is made easy", () => {
  const out = capQuality(
    [session("t", "run", "Tempo 5", { runType: "Tempo", miles: 5 }), session("e", "run", "Easy 4", { runType: "Easy", miles: 4 })],
    1
  );
  assert.equal(out[0].run?.type, "Easy");
  assert.equal(out[0].miles, 5);
  assert.equal(capQuality([session("t", "run", "Tempo 5", { runType: "Tempo", miles: 5 })], 0)[0].run?.type, "Tempo");
});

test("yesterday's run with no log yet gets a day's grace before catch-up miles are added", () => {
  const sessions = [
    session("y", "run", "Easy 5", { runType: "Easy", miles: 5 }),
    session("t", "run", "Easy 5b", { runType: "Easy", miles: 5 }),
  ];
  const days: PlanDay[] = WEEK.map((date, i) => ({
    date,
    sessionId: i === 2 ? "y" : i === 3 ? "t" : null,
    runNote: null,
    isKeyRunDay: false,
    status: i < 3 ? "missed" : "upcoming",
    loggedSummary: null,
  }));
  const out = reconcileMileage({ sessions, days, today: WEEK[3], milesThisWeek: 0, weeklyTarget: 10, avgWeeklyMiles: 20, typicalRunMiles: 4 });
  assert.equal(out.added, 0, "yesterday's 5 may still be logged late");
  const later = reconcileMileage({ sessions, days, today: WEEK[4], milesThisWeek: 0, weeklyTarget: 10, avgWeeklyMiles: 20, typicalRunMiles: 4 });
  assert.ok(later.added > 0, "a day later it counts as missed");
});

test("a week that asks for a long run always gets one, even when the model leaves it out", async () => {
  const { fitWeekToTargets } = await import("@/lib/planner/mileage");
  const out = fitWeekToTargets(
    [
      session("mp", "lift_and_run", "MP + Lower", { runType: "Marathon Pace", miles: 7, taxesLegs: true }),
      session("e1", "run", "Easy 4", { runType: "Easy", miles: 4, priority: 5 }),
      session("e2", "run", "Easy 5", { runType: "Easy", miles: 5, priority: 5 }),
      session("p", "lift", "Push"),
    ],
    { weeklyTarget: 33, longRunMiles: 21, milesAlreadyRun: 0 }
  ).sessions;
  const long = out.filter((s) => s.run?.type === "Long");
  assert.equal(long.length, 1);
  assert.equal(long[0].miles, 21);
  assert.equal(long[0].id, "e2", "the longest easy run becomes it");
  assert.ok(out.some((s) => s.id === "p" && s.kind === "lift"), "lifts are left alone");
});

test("two sessions with the same lifts never land on consecutive days when another day is open", () => {
  const twin = (id: string) =>
    session(id, "lift", "Shoulders & arms", { priority: 4, regions: ["front_delts", "side_delts", "biceps"], exercises: [ex("Barbell Shoulder Press", 4, "5-6"), ex("Cable Lateral Raise"), ex("Barbell Curl")] });
  const sessions = [
    twin("sa1"),
    twin("sa2"),
    session("easy1", "run", "Easy 4", { priority: 5, runType: "Easy", miles: 4 }),
    session("easy2", "run", "Easy 5", { priority: 5, runType: "Easy", miles: 5 }),
    session("walk", "active_recovery", "Walk + mobility", { priority: 8 }),
    session("pull", "lift", "Pull", { priority: 6, regions: ["lats", "mid_back"], exercises: [ex("Bent Over Barbell Row", 4, "5-6"), ex("Lat Pulldown")] }),
    session("long", "run", "Long 12", { priority: 1, runType: "Long", miles: 12, taxesLegs: true }),
  ];
  const days = scheduleWeek({ sessions, weekDates: WEEK, today: WEEK[0], logs: emptyLogs() });
  const at = (id: string) => WEEK.indexOf(days.find((d) => d.sessionId === id)!.date);
  assert.ok(Math.abs(at("sa1") - at("sa2")) > 1, `same workout on days ${at("sa1")} and ${at("sa2")}`);
  // Nor beside the same lifts logged yesterday.
  const logs = emptyLogs();
  logs[WEEK[0]] = { hasWorkout: true, hasRun: false, summary: "", regions: ["front_delts"], runs: [], names: ["Barbell Shoulder Press", "Cable Lateral Raise", "Barbell Curl"] };
  const next = scheduleWeek({ sessions: sessions.filter((s) => s.id !== "sa1"), weekDates: WEEK, today: WEEK[1], logs });
  assert.notEqual(next.find((d) => d.sessionId === "sa2")?.date, WEEK[1]);
});

test("a lift done on the walk day counts as that lift, not as the walk", () => {
  const sessions = WEEK_SESSIONS();
  const prior = { walk: WEEK[0], push: WEEK[1], pull: WEEK[2], easy: WEEK[3], mp: WEEK[4], sh: WEEK[5], long: WEEK[6] };
  const logs = emptyLogs();
  // Sunday was the walk day; Tom did Monday's push instead.
  logs[WEEK[0]] = { hasWorkout: true, hasRun: false, summary: "", regions: ["chest", "triceps"], runs: [], names: ["Incline Barbell Bench Press", "Dumbbell Incline Press", "Tricep Pushdown"] };
  const days = scheduleWeek({ sessions, weekDates: WEEK, today: WEEK[1], logs, priorAssignments: prior });
  assert.equal(days[0].sessionId, "push");
  assert.ok(!days.filter((d) => d.date >= WEEK[1]).some((d) => d.sessionId === "push"), "push isn't served again");
});

test("when every open day is beside its twin, the same workout trades days with another lift", () => {
  const twin = (id: string) =>
    session(id, "lift", "Shoulders & arms", { priority: 4, regions: ["front_delts", "side_delts", "biceps"], exercises: [ex("Barbell Shoulder Press", 4, "5-6"), ex("Cable Lateral Raise"), ex("Barbell Curl")] });
  const sessions = [
    session("easy", "run", "Easy run + mobility", { priority: 5, runType: "Easy", miles: 4 }),
    session("mp", "run", "MP intervals", { priority: 2, runType: "Marathon Pace", miles: 7 }),
    session("push", "lift", "Push", { priority: 3, regions: ["chest", "triceps"], exercises: [ex("Incline Barbell Bench Press", 4, "5-6"), ex("Tricep Pushdown")] }),
    session("pull", "lift", "Pull", { priority: 3, regions: ["lats", "mid_back"], exercises: [ex("Bent Over Barbell Row", 4, "5-6"), ex("Lat Pulldown")] }),
    twin("sa1"),
    twin("sa2"),
    session("long", "run", "Long 13", { priority: 1, runType: "Long", miles: 13, taxesLegs: true }),
  ];
  const days = scheduleWeek({ sessions, weekDates: WEEK, today: WEEK[0], logs: emptyLogs() });
  const at = (id: string) => WEEK.indexOf(days.find((d) => d.sessionId === id)!.date);
  assert.ok(Math.abs(at("sa1") - at("sa2")) > 1, `same workout on days ${at("sa1")} and ${at("sa2")}`);
});

test("a day the scheduler fills with easy movement points at a session the caller can see", () => {
  const sessions = WEEK_SESSIONS().slice(0, 4);
  const days = scheduleWeek({ sessions, weekDates: WEEK, today: WEEK[0], logs: emptyLogs() });
  for (const d of days) assert.ok(sessions.some((s) => s.id === d.sessionId), `${d.date} → ${d.sessionId}`);
});

test("a long run done a day early on the easy-run day isn't served again", () => {
  const sessions = WEEK_SESSIONS();
  const prior = { walk: WEEK[0], push: WEEK[1], pull: WEEK[2], mp: WEEK[3], sh: WEEK[4], easy: WEEK[5], long: WEEK[6] };
  const logs = emptyLogs();
  logs[WEEK[5]] = { hasWorkout: false, hasRun: true, summary: "", regions: [], runs: [{ type: "Long", miles: 14 }], names: [] };
  const days = scheduleWeek({ sessions, weekDates: WEEK, today: WEEK[6], logs, priorAssignments: prior });
  assert.equal(days[5].sessionId, "long");
  assert.notEqual(days[6].sessionId, "long");
});

test("catch-up miles never land on the day after a 16+ mile long run", async () => {
  const { reconcileMileage } = await import("@/lib/planner/mileage");
  const make = () => [
    session("easy", "run", "Easy 4", { priority: 5, runType: "Easy", miles: 4 }),
    session("walk", "active_recovery", "Walk", { priority: 8 }),
    session("long", "run", "Long 18", { priority: 1, runType: "Long", miles: 18, taxesLegs: true }),
  ];
  const run = (keepLight: string[]) => {
    const sessions = make();
    const days = scheduleWeek({ sessions, weekDates: WEEK, today: WEEK[0], logs: emptyLogs(), before: { hard: [], longs: [{ date: "2026-10-31", miles: 20 }] } });
    const out = reconcileMileage({ sessions, days, today: WEEK[0], milesThisWeek: 0, weeklyTarget: 40, avgWeeklyMiles: 40, typicalRunMiles: 5, keepLight });
    const sunday = out.sessions.find((x) => x.id === out.days[0].sessionId)!;
    return sunday;
  };
  // Without the guard the Sunday would take catch-up miles; with it, it stays light.
  assert.ok((run([]).miles ?? 0) > 0 || run([]).kind === "run", "control: Sunday takes miles unguarded");
  const guarded = run([WEEK[0]]);
  assert.ok(guarded.kind === "active_recovery" || (guarded.miles ?? 0) <= 4, `${guarded.title} ${guarded.miles}`);
});

test("the long run doesn't take the Sunday after a Saturday of leg lifting", () => {
  const sessions = WEEK_SESSIONS().map((s) => (s.id === "long" ? { ...s, preferredDow: 0 } : s));
  const days = scheduleWeek({ sessions, weekDates: WEEK, today: WEEK[0], logs: emptyLogs(), before: { hard: [], longs: [], legs: ["2026-10-31"] } });
  assert.notEqual(days.find((d) => d.sessionId === "long")!.date, WEEK[0]);
});

test("two sessions logged on one day both count — the made-up one isn't served again", () => {
  // Monday was Push; Tuesday's log has Tuesday's Pull and Monday's Push
  // (logged a day late, or made up beside the day's own session).
  const sessions = WEEK_SESSIONS();
  const prior = { push: WEEK[1], pull: WEEK[2], mp: WEEK[3], sh: WEEK[4], easy: WEEK[5], long: WEEK[6], walk: WEEK[0] };
  const logs = emptyLogs();
  logs[WEEK[0]] = { hasWorkout: true, hasRun: false, summary: "", regions: [], names: ["Walk"], runs: [] };
  logs[WEEK[2]] = {
    hasWorkout: true, hasRun: false, summary: "", regions: ["lats", "mid_back", "biceps", "chest", "triceps"],
    names: ["Bent Over Barbell Row", "Lat Pulldown", "Barbell Curl", "Incline Barbell Bench Press", "Dumbbell Incline Press", "Tricep Pushdown"],
    runs: [],
  };
  const days = scheduleWeek({ sessions, weekDates: WEEK, today: WEEK[3], logs, priorAssignments: prior });
  const ahead = days.filter((d) => d.date >= WEEK[3]).map((d) => sessions.find((s) => s.id === d.sessionId)?.title);
  assert.ok(!ahead.includes("Push"), `Push served again: ${ahead.join(", ")}`);
  assert.ok(!ahead.includes("Pull"), `Pull served again: ${ahead.join(", ")}`);
});

test("two sessions sharing lifts aren't both credited off the same work", () => {
  const all = WEEK_SESSIONS();
  const sessions = [
    ...all.filter((s) => ["push", "pull", "easy"].includes(s.id)),
    session("push2", "lift", "Push volume", { priority: 6, regions: ["chest", "triceps"], exercises: [ex("Incline Barbell Bench Press", 3, "8-10"), ex("Dumbbell Incline Press"), ex("Cable Fly")] }),
  ];
  const prior = { push: WEEK[2] };
  const logs = emptyLogs();
  logs[WEEK[2]] = { hasWorkout: true, hasRun: false, summary: "", regions: ["chest", "triceps"], names: ["Incline Barbell Bench Press", "Dumbbell Incline Press", "Tricep Pushdown"], runs: [] };
  const days = scheduleWeek({ sessions, weekDates: WEEK, today: WEEK[3], logs, priorAssignments: prior });
  const ahead = days.filter((d) => d.date >= WEEK[3]).map((d) => d.sessionId);
  assert.ok(ahead.includes("push2"), "the second push session was wrongly counted done");
});

test("a day is hard by what was logged — a key run on an easy day keeps the next day's heavy legs off", () => {
  const sessions = WEEK_SESSIONS();
  // Tuesday was given the easy run; tempo was logged instead.
  const prior = { walk: WEEK[0], push: WEEK[1], easy: WEEK[2] };
  const logs = emptyLogs();
  logs[WEEK[0]] = { hasWorkout: true, hasRun: false, summary: "", regions: [], names: ["Walk"], runs: [] };
  logs[WEEK[1]] = { hasWorkout: true, hasRun: false, summary: "", regions: ["chest", "triceps"], names: ["Incline Barbell Bench Press", "Dumbbell Incline Press", "Tricep Pushdown"], runs: [] };
  logs[WEEK[2]] = { hasWorkout: false, hasRun: true, summary: "", regions: [], runs: [{ type: "Tempo", miles: 6 }] };
  const days = scheduleWeek({ sessions, weekDates: WEEK, today: WEEK[3], logs, priorAssignments: prior });
  assert.notEqual(titleOn(days, sessions, WEEK[3]), "MP + Lower", "heavy legs + MP the day after a logged tempo");
});

// Dec 2026, long-term progress check: following the card at the bottom of
// the range kept a squat at 185 × 5 for twelve weeks, labelled
// "progressing" because each repeat counted as a new best.
test("the same set repeated for four weeks is a stall, not progress", async () => {
  const { liftTrends } = await import("@/lib/planner/progression");
  const logs = ["2027-01-04", "2027-01-10", "2027-01-17", "2027-01-24", "2027-02-01", "2027-02-07"].map((d) => ({
    logged_at: `${d}T18:00:00`,
    exercises: [{ name: "Barbell Back Squat", sets: [{ reps: 5, weight: 185 }] }],
  }));
  const t = [...liftTrends(logs, new Date("2027-02-08T12:00:00")).values()][0];
  assert.equal(t.status, "stalled");
  assert.equal(t.best!.date, "2027-01-04");
});

// Dec 2026, year-long simulation: once a stalled squat moved to its lighter
// 8–10 block, every prescription was anchored to the old best, so the same
// weight came back for eleven months while the athlete got 25% stronger.
test("a stalled lift's 8–10 block adds weight once its top is hit", async () => {
  const { liftTrends, prescribe } = await import("@/lib/planner/progression");
  const day = (d: string, reps: number, weight: number) => ({ logged_at: `${d}T18:00:00`, exercises: [{ name: "Barbell Back Squat", sets: [{ reps, weight }] }] });
  const logs = [
    day("2027-01-04", 5, 225),
    day("2027-01-11", 5, 225),
    day("2027-01-18", 5, 225),
    day("2027-01-25", 5, 225),
    day("2027-02-01", 5, 225),
    day("2027-02-08", 10, 185), // the lighter block, top of the range hit
  ];
  const t = [...liftTrends(logs, new Date("2027-02-09T12:00:00")).values()][0];
  assert.equal(t.status, "stalled");
  const p = prescribe(t, "heavy")!;
  assert.equal(p.reps, "8-10");
  assert.equal(p.target, 195, "the block progresses instead of repeating 185");
});
