import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cutVolume,
  phase2Criteria,
  physioFlag,
  rehabBaseline,
  rehabDays,
  rehabForWeek,
  rehabSessions,
  volumeCut,
  workFlag,
  type RehabCheckin,
  type RehabState,
} from "@/lib/rehab";
import { blockOf } from "@/lib/planner/blocks";
import { liftTrends } from "@/lib/planner/progression";
import { coachingFrameFor } from "@/lib/coachingFrame";
import { DEFAULT_GOALS } from "@/lib/goals";
import { localDateKey, shiftDays, startOfWeekSunday } from "@/lib/format";
import { FakeDb } from "../sim/fakeDb";

// Achilles rehab, Phase 1 (Tom, Dec 2026): no running for 2–3 weeks; daily
// isometrics, joint strength Mon/Wed/Fri, easy bike/elliptical + balance +
// seated upper body Tue/Thu/Sat, rest or a walk Sunday.

const STATE: RehabState = { active: true, condition: "achilles", phase: 1, startedOn: "2026-12-20", cardio: ["bike", "elliptical"] };
const WEEK1 = ["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26"];
const WEEK2 = ["2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"];

test("every day of a rehab week has its session pinned, and none of them runs", () => {
  const sessions = rehabSessions(STATE, WEEK1);
  assert.equal(sessions.length, 7);
  for (const s of sessions) {
    assert.equal(s.fixedDate, s.id.replace("rehab-", ""));
    assert.equal(s.miles, null);
    assert.equal(s.run, null);
    assert.equal(s.taxesLegs, false);
    assert.match(s.exercises[0].name, /Isometric/, `${s.title} starts with the isometrics`);
  }
  const titles = sessions.map((s) => s.title);
  assert.equal(sessions[0].kind, "active_recovery");
  assert.deepEqual([titles[1], titles[3], titles[5]], Array(3).fill("Ankle, knee & hip strength"));
  assert.match(titles[2], /bike.*seated pull/);
  assert.match(titles[4], /elliptical.*supported push/);
  assert.match(titles[6], /bike.*shoulders & arms/);
});

test("week 1 holds on both legs; from week 2 single leg, and balance gets harder", () => {
  const w1 = rehabSessions(STATE, WEEK1);
  const w2 = rehabSessions(STATE, WEEK2);
  assert.equal(w1[0].exercises[0].name, "Calf Raise Isometric Hold");
  assert.equal(w2[0].exercises[0].name, "Single-Leg Calf Raise Isometric Hold");
  assert.match(w2[0].exercises[0].reps, /per side/);
  const balance = (s: typeof w1) => s[2].exercises.find((e) => e.name === "Single-Leg Balance")!.cue!;
  assert.match(balance(w1), /Eyes open/);
  assert.match(balance(w2), /Eyes closed/);
});

test("the upper body is seated or supported, loaded from the log; nothing standing and heavy", () => {
  const workouts = ["2026-11-20", "2026-11-27", "2026-12-04", "2026-12-11"].map((d, i) => ({
    logged_at: `${d}T18:00:00Z`,
    exercises: [{ name: "Chest-Supported Row", sets: [{ reps: 8, weight: 100 + i * 5 }] }],
  }));
  const s = rehabSessions(STATE, ["2026-12-22"], { trends: liftTrends(workouts, new Date("2026-12-20T12:00:00Z")) })[0];
  const row = s.exercises.find((e) => e.name === "Chest-Supported Row")!;
  assert.ok(row.target && /lb/.test(row.target), `row loaded: ${row.target}`);
  const all = [...WEEK1, ...WEEK2].flatMap((d) => rehabSessions(STATE, [d])[0].exercises.map((e) => e.name));
  for (const banned of [/barbell row/i, /shrug/i, /barbell shoulder press/i, /back squat/i, /calf stretch/i, /jump|pogo|hop/i, /rowing/i])
    assert.ok(!all.some((n) => banned.test(n)), `${banned} is out in Phase 1`);
});

test("no rehab exercise is sorted as a warm-up or stretch in the middle of a session", () => {
  for (const s of rehabSessions(STATE, WEEK1)) {
    const blocks = s.exercises.map((e) => blockOf(e, false));
    assert.ok(blocks.every((b) => b === "main"), `${s.title}: ${s.exercises.map((e, i) => `${e.name}=${blocks[i]}`).join(", ")}`);
  }
});

test("the programme covers the weeks it touches, and stops when it ends", () => {
  assert.equal(rehabForWeek(STATE, "2026-12-13"), null);
  assert.deepEqual(rehabForWeek(STATE, "2026-12-20"), { week: 1 });
  assert.deepEqual(rehabForWeek(STATE, "2027-01-03"), { week: 3 });
  const ended = { ...STATE, active: false, endedOn: "2026-12-29" };
  assert.deepEqual(rehabDays(ended, WEEK2, "2026-12-27"), ["2026-12-27", "2026-12-28", "2026-12-29"]);
  assert.equal(rehabForWeek(ended, "2027-01-03"), null);
  // Started midweek: nothing before the first day.
  assert.deepEqual(rehabDays({ ...STATE, startedOn: "2026-12-23" }, WEEK1, "2026-12-20"), WEEK1.slice(3));
});

const day = (d: string, o: Partial<RehabCheckin> = {}): RehabCheckin => ({
  day: d,
  stiffness: null,
  iso_pain: null,
  next_morning_pain: null,
  walking_pain_free: null,
  calf_raise_test: null,
  ...o,
});

test("a morning 2+ points worse than baseline cuts that day's rehab volume by a third", () => {
  const first = [day("2026-12-20", { stiffness: 3 }), day("2026-12-21", { stiffness: 4 }), day("2026-12-22", { stiffness: 3 })];
  assert.equal(rehabBaseline(first.slice(0, 2)), null, "no baseline before three mornings");
  assert.equal(rehabBaseline(first), 3);
  assert.equal(volumeCut(day("2026-12-23", { stiffness: 4 }), 3), null);
  assert.match(volumeCut(day("2026-12-23", { stiffness: 5 }), 3)!, /stiffness 5\/10/);
  assert.match(volumeCut(day("2026-12-24", { stiffness: 3, next_morning_pain: 6 }), 3)!, /after yesterday's strength/);

  const strength = rehabSessions(STATE, ["2026-12-21"])[0];
  const cut = cutVolume(strength);
  const by = (n: string) => cut.exercises.find((e) => e.name === n)!;
  assert.equal(by("Calf Raise Isometric Hold").sets, 3); // 5 → 3
  assert.equal(by("Calf Raise Isometric Hold").reps, "30s"); // 45 → 30
  assert.equal(by("Tibialis Raise").sets, 2); // 3 → 2
  assert.equal(by("Spanish Squat Hold").reps, "20-30s");
  assert.equal(by("Short Foot").reps, "10 (5s hold)", "a count with a hold keeps its reps");

  const cardio = cutVolume(rehabSessions(STATE, ["2026-12-22"])[0]);
  assert.equal(cardio.exercises.find((e) => /Bike/.test(e.name))!.reps, "20-30 min");
  assert.equal(cardio.exercises.find((e) => e.name === "Single-Leg Balance")!.reps, "20-30s per side");
  const row = cardio.exercises.find((e) => e.name === "Chest-Supported Row")!;
  assert.equal(row.sets, 4, "the upper body isn't cut");
});

test("Phase 2: all four criteria, judged on the ratings", () => {
  const today = "2027-01-06";
  const met = [
    day("2027-01-05", { stiffness: 2, iso_pain: 2, walking_pain_free: true }),
    day("2027-01-06", { stiffness: 1, calf_raise_test: 3 }),
  ];
  const c = phase2Criteria(STATE, met, today);
  assert.deepEqual(c.map((x) => x.met), [true, true, true, true]);
  // Iso pain from week 1 (both legs) doesn't count for the single-leg criterion.
  const early = phase2Criteria(STATE, [day("2026-12-21", { iso_pain: 0 })], "2026-12-22");
  assert.equal(early[1].met, false);
  // Stiffness above 2 but dropping steadily for a week counts.
  const dropping = ["2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04", "2027-01-05", "2027-01-06"].map((d, i) =>
    day(d, { stiffness: 6 - Math.floor(i / 2) })
  );
  assert.equal(phase2Criteria(STATE, dropping, today)[0].met, true);
});

test("a sports physio: when it's getting worse, or hasn't settled by week 3–4", () => {
  const base = [day("2026-12-20", { stiffness: 3 }), day("2026-12-21", { stiffness: 3 }), day("2026-12-22", { stiffness: 3 })];
  const worse = [...base, day("2026-12-24", { stiffness: 5 }), day("2026-12-25", { stiffness: 6 }), day("2026-12-26", { stiffness: 5 })];
  assert.match(physioFlag(STATE, worse, "2026-12-26", phase2Criteria(STATE, worse, "2026-12-26"))!, /getting worse/);
  assert.equal(physioFlag(STATE, base, "2026-12-26", phase2Criteria(STATE, base, "2026-12-26")), null);
  const stuck = [...base, day("2027-01-17", { stiffness: 3 })];
  assert.match(physioFlag(STATE, stuck, "2027-01-17", phase2Criteria(STATE, stuck, "2027-01-17"))!, /hasn't settled/);
});

test("heel pain after a shift at 4+ twice running says change footwear and work setup, not the rehab", () => {
  const base = [day("2026-12-20", { stiffness: 3 }), day("2026-12-21", { stiffness: 3 }), day("2026-12-22", { stiffness: 3 })];
  // One bad shift isn't a pattern; a day off in between doesn't break it.
  assert.equal(workFlag([...base, day("2026-12-22", { stiffness: 3, shift_pain: 5 })], "2026-12-22"), null);
  const twice = [...base.slice(0, 2), day("2026-12-22", { stiffness: 3, shift_pain: 5 }), day("2026-12-24", { shift_pain: 4 })];
  assert.match(workFlag(twice, "2026-12-24")!, /footwear and work setup before touching the rehab/);
  // A better shift since clears it; so do ratings more than 10 days old.
  assert.equal(workFlag([...twice, day("2026-12-25", { shift_pain: 2 })], "2026-12-25"), null);
  assert.equal(workFlag(twice, "2027-01-05"), null);
  // It never touches the rehab: no volume cut and no physio flag from shift pain alone.
  const today = day("2026-12-24", { stiffness: 3, shift_pain: 8 });
  assert.equal(volumeCut(today, rehabBaseline(base)), null);
  const all = [...base, today];
  assert.equal(physioFlag(STATE, all, "2026-12-24", phase2Criteria(STATE, all, "2026-12-24")), null);
});

test("coaching knows: no running and no pace target during rehab", () => {
  const frame = coachingFrameFor(DEFAULT_GOALS, new Date("2026-12-22T15:00:00Z"), STATE);
  assert.equal(frame.goalPace, null);
  assert.match(frame.intro, /Achilles rehab/);
  assert.match(frame.intro, /no running/);
  const after = coachingFrameFor(DEFAULT_GOALS, new Date("2026-12-22T15:00:00Z"), { ...STATE, active: false, endedOn: "2026-12-21" });
  assert.doesNotMatch(after.intro, /Achilles rehab/);
});

test("the plan route builds rehab days in code: no AI call, no running, a session every day", async () => {
  const db = new FakeDb();
  const g = globalThis as { __TTH_SIM_DB__?: unknown; __TTH_SIM_PLANNER__?: unknown };
  g.__TTH_SIM_DB__ = db;
  // The route plans today's real week; the AI is never asked while rehab is on.
  g.__TTH_SIM_PLANNER__ = async () => {
    throw new Error("the AI planner was called during rehab");
  };
  const today = localDateKey(new Date());
  const weekStart = localDateKey(startOfWeekSunday(new Date()));
  db.table("sync_state").push({ key: "rehab", value: { ...STATE, startedOn: weekStart } });
  try {
    const { GET } = await import("@/app/api/plan/route");
    const res = await GET({ nextUrl: new URL("http://x/api/plan") } as never);
    const json = (await res.json()) as { plan?: { days: { date: string; sessionId: string | null }[]; sessions: { id: string; miles: number | null; run: unknown }[] }; error?: string };
    assert.ok(json.plan, json.error);
    const ahead = json.plan!.days.filter((d) => d.date >= today);
    assert.ok(ahead.length >= 6);
    for (const d of ahead) {
      assert.ok(d.sessionId?.includes("rehab-"), `${d.date}: ${d.sessionId}`);
      const session: { miles: number | null } | undefined = json.plan!.sessions.find((x) => x.id === d.sessionId);
      assert.equal(session?.miles, null);
    }
    // Stored weeks carry no mileage target.
    const stored = db.table("week_plans").find((w) => w.week_start === weekStart) as { context: { rehab?: unknown } };
    assert.ok(stored.context.rehab);
  } finally {
    delete g.__TTH_SIM_DB__;
    delete g.__TTH_SIM_PLANNER__;
  }
});
