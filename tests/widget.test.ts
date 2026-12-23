import { test } from "node:test";
import assert from "node:assert/strict";

import { bearerKey, hashWidgetKey, looksLikeWidgetKey, newWidgetKey, pairingLink, widgetSummary, ANDROID_PACKAGE } from "@/lib/widget";
import type { PlanDay, WeekPlan } from "@/lib/planner/types";
import { ex, session } from "./helpers";

const day = (date: string, o: Partial<PlanDay> = {}): PlanDay => ({
  date,
  weekStart: "2026-12-20",
  sessionId: null,
  runNote: null,
  isKeyRunDay: false,
  status: "upcoming",
  loggedSummary: null,
  ...o,
});

function plan(days: PlanDay[], sessions = [session("s1", "lift", "Pull · seated", { exercises: [ex("Seated Cable Row"), ex("Lat Pulldown")] })]): WeekPlan {
  return {
    today: "2026-12-22",
    weekStart: "2026-12-20",
    weekEnd: "2026-12-26",
    planWeek: null,
    phase: "Rehab",
    headline: "",
    sessions,
    days,
    weeks: [],
    generatedAt: "2026-12-22T12:00:00Z",
  };
}

const base = {
  now: new Date("2026-12-22T14:00:00Z"),
  today: "2026-12-22",
  readiness: { readiness: { score: 71, band: "normal" as const, label: "Train as planned", estimate: false }, checkin: { sleep: 4 } },
  water: { totalOz: 41.6, target: { oz: 96 } },
  rehab: { active: true as const, day: 3, week: 1, checkin: { stiffness: 2 } },
  goal: { title: "Half marathon", date: "2027-02-28" },
};

test("the widget summary carries today's numbers", () => {
  const s = widgetSummary({
    ...base,
    plan: plan([day("2026-12-20", { status: "done" }), day("2026-12-21", { status: "done" }), day("2026-12-22", { sessionId: "s1", status: "today" })]),
  });
  assert.equal(s.v, 1);
  assert.deepEqual(s.readiness, { score: 71, band: "normal", label: "Train as planned", estimate: false, checkedIn: true });
  assert.equal(s.session?.title, "Pull · seated");
  assert.equal(s.session?.detail, "2 exercises");
  assert.equal(s.session?.done, false);
  assert.equal(s.session?.next, "workout");
  assert.deepEqual(s.week, { done: 2, days: 3 });
  assert.deepEqual(s.water, { oz: 42, target: 96 });
  assert.deepEqual(s.rehab, { line: "Achilles rehab · day 3, week 1", todo: "Rate the isometrics" });
  assert.deepEqual(s.goal, { title: "Half marathon", days: 68 });
});

test("a logged lift day reads done; a run day points at the run form", () => {
  const done = widgetSummary({ ...base, plan: plan([day("2026-12-22", { sessionId: "s1", status: "done", loggedLift: true })]) });
  assert.equal(done.session?.done, true);
  assert.equal(done.session?.next, "today");

  const run = session("r1", "run", "Easy run", { miles: 5, runType: "Easy" });
  const r = widgetSummary({ ...base, plan: plan([day("2026-12-22", { sessionId: "r1", status: "today" })], [run]) });
  assert.equal(r.session?.next, "run");
  assert.match(r.session?.detail ?? "", /5 mi Easy/);
});

test("missing parts don't break the summary", () => {
  const s = widgetSummary({ now: base.now, today: base.today, plan: null, readiness: null, water: null, rehab: { active: false }, goal: null });
  assert.equal(s.session, null);
  assert.equal(s.readiness, null);
  assert.equal(s.rehab, null);
  assert.deepEqual(s.water, { oz: 0, target: 0 });
  assert.deepEqual(s.week, { done: 0, days: 0 });
});

test("widget keys are random, recognisable, and stored only as a hash", async () => {
  const a = newWidgetKey();
  const b = newWidgetKey();
  assert.notEqual(a, b);
  assert.ok(looksLikeWidgetKey(a));
  assert.ok(!looksLikeWidgetKey("tthw_short"));
  assert.ok(!looksLikeWidgetKey("Bearer x"));
  const h = await hashWidgetKey(a);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.ok(!h.includes(a.slice(5, 15)));
  assert.equal(await hashWidgetKey(a), h);
  assert.equal(bearerKey(`Bearer ${a}`), a);
  assert.equal(bearerKey(a), null);
  assert.equal(bearerKey("Bearer nope"), null);
  assert.equal(bearerKey(null), null);
});

test("the pairing link can only open this app", () => {
  const key = newWidgetKey();
  const link = pairingLink(key, "https://hub.example/widget-pair?missing=1");
  assert.ok(link.startsWith("intent://pair#Intent;scheme=tthub;"));
  assert.ok(link.includes(`package=${ANDROID_PACKAGE};`));
  assert.ok(link.includes(`S.key=${key};`));
  assert.ok(link.includes("S.browser_fallback_url=https%3A%2F%2Fhub.example%2Fwidget-pair%3Fmissing%3D1;"));
  assert.ok(link.endsWith(";end"));
});
