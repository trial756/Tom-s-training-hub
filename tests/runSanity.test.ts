import { test } from "node:test";
import assert from "node:assert/strict";
import { unusualRun } from "@/lib/runSanity";
import { FakeDb } from "../sim/fakeDb";

// Dec 2026 simulation (faultyLogs persona): a 4-mile run typed as 40 became a
// "40-mile long run" — the week's mileage read 62 against 26, the rest of the
// week's running was cut and the next day forced light. The same run entered
// twice counted twice.

test("typos that can't be a real run are caught", () => {
  assert.match(unusualRun({ distance_miles: 40, duration_seconds: 36 * 60 })!, /faster than any human/);
  assert.match(unusualRun({ distance_miles: 60 })!, /check the distance/);
  assert.match(unusualRun({ distance_miles: 0.4, duration_seconds: 36 * 60 })!, /slower than a walk/);
  assert.match(unusualRun({ duration_seconds: 11 * 3600 })!, /check the time/);
  // A typed pace doesn't hide a wrong distance.
  assert.ok(unusualRun({ distance_miles: 40, duration_seconds: 36 * 60, pace_seconds_per_mile: 540 }));
});

test("real runs pass, the marathon and a slow walk-run included", () => {
  assert.equal(unusualRun({ distance_miles: 4, duration_seconds: 36 * 60 }), null);
  assert.equal(unusualRun({ distance_miles: 26.2, duration_seconds: 3.5 * 3600 }), null);
  assert.equal(unusualRun({ distance_miles: 1, duration_seconds: 6 * 60 }), null); // a fast mile
  assert.equal(unusualRun({ distance_miles: 2, duration_seconds: 50 * 60 }), null); // 25:00/mi walk
  assert.equal(unusualRun({ pace_seconds_per_mile: 540 }), null);
  assert.equal(unusualRun({}), null);
});

async function post(body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/runs/route");
  const res = await POST(new Request("http://x/api/runs", { method: "POST", body: JSON.stringify(body) }) as never);
  return { status: res.status, json: (await res.json()) as { run?: { id: string }; duplicate?: boolean; unusual?: boolean } };
}

test("the API refuses an impossible run unless the athlete said it's right", async () => {
  const db = new FakeDb();
  (globalThis as { __TTH_SIM_DB__?: unknown }).__TTH_SIM_DB__ = db;
  try {
    const { status, json } = await post({ distance_miles: 40, duration_seconds: 2160, run_type: "Easy", client_id: "t1" });
    assert.equal(status, 422);
    assert.equal(json.unusual, true);
    assert.equal(db.table("runs").length, 0);
  } finally {
    delete (globalThis as { __TTH_SIM_DB__?: unknown }).__TTH_SIM_DB__;
  }
});

test("the same run entered twice on a day is saved once", async () => {
  const db = new FakeDb();
  (globalThis as { __TTH_SIM_DB__?: unknown }).__TTH_SIM_DB__ = db;
  try {
    db.table("runs").push({ id: "r1", logged_at: "2026-12-10T13:00:00.000Z", distance_miles: 4, duration_seconds: 2160, client_id: "a" });
    const { status, json } = await post({ distance_miles: 4, duration_seconds: 2160, run_type: "Easy", client_id: "b", logged_at: "2026-12-10T23:00:00.000Z" });
    assert.equal(status, 200);
    assert.equal(json.duplicate, true);
    assert.equal(json.run?.id, "r1");
    assert.equal(db.table("runs").length, 1);
  } finally {
    delete (globalThis as { __TTH_SIM_DB__?: unknown }).__TTH_SIM_DB__;
  }
});
