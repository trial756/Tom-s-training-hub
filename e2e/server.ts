/**
 * The app as the screen tests see it: the real Next.js app (dev mode) with an
 * in-memory database (sim/fakeDb.ts) and canned AI answers, so a test run
 * never touches Supabase, Anthropic or Garmin. Seeded with a few weeks of
 * history and the Achilles rehab programme started two days ago.
 *
 *   npx tsx e2e/server.ts   (normally started by e2e/run.ts)
 */
import { createServer } from "node:http";
import next from "next";
import { FakeDb } from "../sim/fakeDb";
import { makeFakePlanner } from "../sim/fakePlanner";
import { fakeAi } from "./fakeAi";

const PORT = Number(process.env.E2E_PORT ?? 3100);

const day = (offset: number, hour = 18) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  d.setHours(hour, 0, 0, 0);
  return d;
};
const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function seed(db: FakeDb) {
  let n = 0;
  const lift = (offset: number, title: string, exercises: { name: string; sets: { reps: number; weight: number }[] }[]) =>
    db.table("workouts").push({
      id: `seed-w${++n}`,
      logged_at: day(offset).toISOString(),
      raw_text: title,
      summary: title,
      type: "strength",
      exercises: exercises.map((e) => ({ ...e, sets: e.sets.map((s) => ({ ...s, weight_unit: "lb" })) })),
      muscle_groups: [],
      total_duration_min: 55,
      intensity: "moderate",
      counts_as_training: true,
    });
  const sets = (k: number, reps: number, weight: number) => Array.from({ length: k }, () => ({ reps, weight }));
  for (const w of [-21, -14, -7]) {
    lift(w - 2, "Pull", [
      { name: "Chest-Supported Row", sets: sets(4, 8, 70) },
      { name: "Lat Pulldown", sets: sets(3, 10, 140) },
      { name: "Barbell Curl", sets: sets(3, 10, 65) },
    ]);
    lift(w - 1, "Push", [
      { name: "Incline Barbell Bench Press", sets: sets(4, 6, 135) },
      { name: "Seated Dumbbell Shoulder Press", sets: sets(3, 8, 45) },
      { name: "Tricep Pushdown", sets: sets(3, 12, 45) },
    ]);
    lift(w, "Legs", [
      { name: "Back Squat", sets: sets(4, 5, 185) },
      { name: "Romanian Deadlift", sets: sets(3, 8, 165) },
      { name: "Standing Calf Raise", sets: sets(3, 12, 135) },
    ]);
  }
  db.table("weigh_ins").push({ date: key(day(-10)), weight_lb: 158, note: null });
  db.table("sync_state").push({
    key: "rehab",
    value: { active: true, condition: "achilles", phase: 1, startedOn: key(day(-2)), endedOn: null, cardio: ["bike", "elliptical"] },
  });
}

async function main() {
  const db = new FakeDb();
  seed(db);
  const g = globalThis as Record<string, unknown>;
  g.__TTH_SIM_DB__ = db;
  g.__TTH_SIM_PLANNER__ = makeFakePlanner(7).planner;
  g.__TTH_SIM_AI__ = fakeAi;
  // Signed-out checks and outside services stay off.
  delete process.env.APP_PASSCODE;
  delete process.env.GARMIN_PERSONAL_API_KEY;

  const app = next({ dev: true, dir: process.cwd(), port: PORT });
  await app.prepare();
  const handle = app.getRequestHandler();
  createServer((req, res) => handle(req, res)).listen(PORT, () => console.log(`e2e server ready on http://localhost:${PORT}`));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
