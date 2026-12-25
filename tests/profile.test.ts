import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { currentProfile, profileFromCookies, runAs, withProfile } from "../lib/profile";

// The demo profile (lib/profile.ts) only stays apart from the real log if every
// API route runs inside withProfile: an unwrapped route would answer the demo
// with real data and write its taps into the real tables.

function routes(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return routes(p);
    return name === "route.ts" ? [p] : [];
  });
}

test("every API route handler is wrapped in withProfile", () => {
  const files = routes("app/api");
  assert.ok(files.length > 30);
  for (const f of files) {
    const s = readFileSync(f, "utf8");
    assert.doesNotMatch(s, /^export (async )?function (GET|POST|PUT|PATCH|DELETE)\b/m, `${f}: export the handler through withProfile`);
    for (const m of s.matchAll(/^export const (GET|POST|PUT|PATCH|DELETE) = (.*)$/gm)) {
      assert.match(m[2], /^withProfile\(/, `${f}: ${m[1]} isn't wrapped in withProfile`);
    }
  }
});

test("the profile cookie picks the demo; anything else is the real data", () => {
  assert.equal(profileFromCookies(null), "real");
  assert.equal(profileFromCookies("a=1; tth_profile=demo"), "demo");
  assert.equal(profileFromCookies("tth_profile=real"), "real");
  assert.equal(profileFromCookies("tth_profile=demox"), "real");
});

test("withProfile carries the request's profile through async work, and nothing leaks after", async () => {
  const handler = withProfile(async (_req: Request) => {
    await new Promise((r) => setTimeout(r, 5));
    return currentProfile();
  });
  const [demo, real] = await Promise.all([
    handler(new Request("http://x/", { headers: { cookie: "tth_profile=demo" } })),
    handler(new Request("http://x/")),
  ]);
  assert.equal(demo, "demo");
  assert.equal(real, "real");
  assert.equal(currentProfile(), "real");
  assert.equal(runAs("demo", () => currentProfile()), "demo");
});

test("the demo client sends tables to their demo copies, except devices and widget keys", async () => {
  process.env.SUPABASE_URL ??= "http://localhost:54321";
  process.env.SUPABASE_SERVICE_ROLE_KEY ??= "test-key";
  const { supabaseAdmin } = await import("../lib/supabase-admin");
  const urlOf = (q: unknown) => String((q as { url: URL }).url);
  assert.match(urlOf(supabaseAdmin().from("workouts").select("id")), /\/rest\/v1\/workouts\?/);
  runAs("demo", () => {
    assert.match(urlOf(supabaseAdmin().from("workouts").select("id")), /\/rest\/v1\/demo_workouts\?/);
    assert.match(urlOf(supabaseAdmin().from("trusted_devices").select("id")), /\/rest\/v1\/trusted_devices\?/);
    assert.match(urlOf(supabaseAdmin().from("widget_tokens").select("id")), /\/rest\/v1\/widget_tokens\?/);
  });
});
