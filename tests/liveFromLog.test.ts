import { test } from "node:test";
import assert from "node:assert/strict";
import { draftExercise, workoutFromDraft } from "@/lib/workoutTemplates";

// Tom, Dec 2026: an unplanned workout from the Log page had the exercises but
// no ticks or timers. "Start it now" turns the draft into a live workout.

test("the Log page's exercises become a live workout with sets to tick, rests and holds", () => {
  const draft = [
    { ...draftExercise("Incline Barbell Bench Press", 4, "6-8"), sets: Array.from({ length: 4 }, () => ({ weight: "135", reps: "10" })) },
    draftExercise("Side Plank", 2, "30s per side"),
    draftExercise("", 3),
  ];
  const w = workoutFromDraft("Chest day", "2026-12-16", draft);
  assert.equal(w.title, "Chest day");
  assert.equal(w.date, "2026-12-16");
  assert.equal(w.exercises.length, 2, "a nameless row is dropped");
  const bench = w.exercises[0];
  assert.equal(bench.sets.length, 4);
  assert.ok(bench.sets.every((s) => s.weight === "135" && s.reps === "10" && !s.done));
  assert.equal(bench.restSec, 90);
  assert.equal(bench.block, "main");
  const plank = w.exercises[1];
  assert.equal(plank.timed, true);
  assert.equal(plank.sides, 2);
  assert.equal(plank.restSec, 45);
  assert.equal(plank.sets[0].reps, "30");
});
