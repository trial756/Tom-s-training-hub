import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { FakeDb } from "../sim/fakeDb";

// Dec 2026 (Tom: "save it but don't count it"): a log that isn't training —
// "15 min couch sitting" — is kept in History but left out of the plan, stats,
// water, calories, readiness and coaching. Before this, a couch-sitting log on
// leg day marked the leg session done (a log with no muscle regions got the
// benefit of the doubt) and took a lift off the week's dose. The simulator's
// junkLogs persona showed it on 27 days of six weeks.

/** Reads of `workouts` that are allowed to include non-training entries. */
const SHOWS_EVERYTHING = new Set([
  "app/api/workouts/route.ts", // History list
  "app/api/workouts/[id]/route.ts", // one entry, by id
  "app/api/backup/route.ts", // export
]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return files(p);
    return /\.(ts|tsx)$/.test(p) ? [p] : [];
  });
}

test("every read of workouts that feeds training leaves out non-training entries", () => {
  const missing: string[] = [];
  for (const file of [...files("app"), ...files("lib")]) {
    if (SHOWS_EVERYTHING.has(file)) continue;
    const src = readFileSync(file, "utf8");
    const re = /from\("workouts"\)/g;
    for (let m = re.exec(src); m; m = re.exec(src)) {
      // The query chain: up to the end of the statement.
      const chain = src.slice(m.index, src.indexOf(";", m.index) === -1 ? undefined : src.indexOf(";", m.index));
      const isRead = /\.select\(/.test(chain) && !/\.(insert|update|upsert|delete)\(/.test(chain);
      if (isRead && !/counts_as_training/.test(chain)) missing.push(`${file}: ${chain.slice(0, 80).replace(/\s+/g, " ")}`);
    }
  }
  assert.deepEqual(missing, [], "add .eq(\"counts_as_training\", true) — or list the file in SHOWS_EVERYTHING if it should show everything");
});

test("a workout row with no counts_as_training is training (the column defaults to true)", async () => {
  const db = new FakeDb();
  db.table("workouts").push({ id: "a", logged_at: "2026-12-01T18:00:00Z" });
  db.table("workouts").push({ id: "b", logged_at: "2026-12-01T19:00:00Z", counts_as_training: false });
  const { data } = await db.from("workouts").select("id").eq("counts_as_training", true);
  assert.deepEqual((data as { id: string }[]).map((r) => r.id), ["a"]);
});

test("a re-logged favorite keeps an entry's not-training flag", () => {
  const src = readFileSync("app/api/favorites/[id]/log/route.ts", "utf8");
  assert.match(src, /counts_as_training: d\.counts_as_training !== false/);
});
