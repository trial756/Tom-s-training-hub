/**
 * Screen and flow tests (Tom, Dec 2026: "an automatic tester… UI, functions,
 * and flow"). Starts the app against an in-memory database with canned AI
 * (e2e/server.ts), then drives it in a phone-sized browser the way Tom uses
 * it: every tab, the rehab card, a workout from start to Finish (the rest
 * timer must stop), a run, a set-by-set lift, a free-text log that isn't
 * training, a meal, water and a weigh-in.
 *
 *   npm run e2e            (TZ=America/Chicago is set by the script)
 *
 * Writes e2e/out/report.md and a screenshot per step; exits 1 if anything
 * failed. On demand only — not part of the Vercel build.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium, type Page } from "playwright";

const PORT = Number(process.env.E2E_PORT ?? 3100);
const BASE = `http://localhost:${PORT}`;
const OUT = "e2e/out";

type Result = { name: string; ok: boolean; detail: string; shot: string };
const results: Result[] = [];
const problems: string[] = []; // console errors and failed requests, per step
let step = "start";

async function waitForServer(ms: number) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(`${BASE}/api/rehab`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("server didn't start");
}

async function check(page: Page, name: string, fn: () => Promise<string | void>) {
  step = name;
  const shot = `${OUT}/${String(results.length + 1).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.png`;
  try {
    const detail = (await fn()) ?? "";
    await page.screenshot({ path: shot, fullPage: true });
    results.push({ name, ok: true, detail, shot });
    console.log(`✓ ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (e) {
    await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
    const detail = e instanceof Error ? e.message.split("\n")[0] : String(e);
    results.push({ name, ok: false, detail, shot });
    console.log(`✗ ${name} — ${detail}`);
  }
}

const must = (cond: unknown, msg: string) => {
  if (!cond) throw new Error(msg);
};

async function open(page: Page, path: string) {
  await page.goto(`${BASE}${path}`, { waitUntil: "networkidle", timeout: 120_000 });
  // No page may show the app's error screen or a crash.
  const body = await page.textContent("body");
  must(!/Application error|Unhandled Runtime Error|Internal Server Error/i.test(body ?? ""), `${path} shows an error`);
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  let server: ChildProcess | null = null;
  if (!process.env.E2E_EXTERNAL) {
    server = spawn("npx", ["tsx", "e2e/server.ts"], { env: { ...process.env, TZ: "America/Chicago" }, stdio: ["ignore", "pipe", "pipe"] });
    server.stdout?.on("data", (d) => process.env.E2E_VERBOSE && process.stdout.write(d));
    server.stderr?.on("data", (d) => process.env.E2E_VERBOSE && process.stderr.write(d));
  }
  try {
    await waitForServer(180_000);
    const browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, timezoneId: "America/Chicago" });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on("console", (m) => m.type() === "error" && !/favicon|Download the React DevTools|webpack-hmr/i.test(m.text()) && problems.push(`[${step}] console: ${m.text().slice(0, 200)}`));
    page.on("pageerror", (e) => problems.push(`[${step}] page error: ${e.message.slice(0, 200)}`));
    page.on("response", (r) => r.status() >= 500 && problems.push(`[${step}] ${r.status()} ${r.request().method()} ${r.url().replace(BASE, "")}`));

    // ── Every tab opens ──
    for (const [path, expect] of [
      ["/", /Achilles rehab/],
      ["/progress", /Lifts|Stats/],
      ["/history", /History|Search/i],
      ["/goals", /Goals|Race|Focus/],
      ["/runs", /Distance/],
      ["/log", /Chest Day/],
      ["/fuel", /Protein|Calories|cal/i],
      ["/marathon", /Dallas|Marathon/i],
    ] as const)
      await check(page, `tab ${path}`, async () => {
        await open(page, path);
        must(expect.test((await page.textContent("body")) ?? ""), `${path}: expected ${expect}`);
      });

    // ── Today: the rehab card takes a rating, and the plan has today's session ──
    await check(page, "rehab rating saves", async () => {
      await open(page, "/");
      const card = page.locator(".card", { hasText: "Achilles rehab" }).first();
      await card.getByRole("button", { name: "2", exact: true }).first().click();
      await page.waitForResponse((r) => r.url().includes("/api/rehab") && r.request().method() === "POST");
      const saved = await (await fetch(`${BASE}/api/rehab`)).json();
      must(saved.checkin?.stiffness === 2, `stiffness saved as ${saved.checkin?.stiffness}`);
      must(/no running/i.test((await page.textContent("body")) ?? ""), "plan doesn't say no running");
      return "stiffness 2 saved";
    });

    // ── Workout mode: start, tick a set (rest starts), Finish (rest stops) ──
    await check(page, "workout: start, tick, finish stops the rest timer", async () => {
      await open(page, "/workout");
      await page.getByPlaceholder("Add an exercise").fill("Chest-Supported Row");
      await page.keyboard.press("Enter");
      await page.getByLabel("Chest-Supported Row set 1 weight").fill("70");
      await page.getByLabel("Chest-Supported Row set 1 reps").fill("8");
      await page.getByRole("button", { name: "+ Set" }).first().click();
      // Ticking a set that isn't the last starts the rest.
      await page.getByLabel("Tick set 1").first().click();
      await page.getByText(/Rest/).first().waitFor();
      await page.getByRole("button", { name: /Finish & log/ }).click();
      await page.getByText("Logged ✓").waitFor({ timeout: 60_000 });
      const stored = await page.evaluate(() => Object.keys(localStorage).filter((k) => /workout/i.test(k)).map((k) => [k, localStorage.getItem(k)]));
      const active = stored.find(([k, v]) => /active/i.test(k) && v && v !== "null");
      must(!active, `finished workout still on the phone: ${active?.[0]}`);
      // Past the rest time nothing comes back (the old bug re-saved the workout when the rest ran out).
      await page.waitForTimeout(2000);
      must(!(await page.getByText(/Skip/).count()), "rest bar still showing after Finish");
      return "logged, rest stopped";
    });

    // ── A run through the form: digits become h:mm:ss ──
    await check(page, "run: digits auto-format and save", async () => {
      await open(page, "/runs");
      await page.getByRole("button", { name: /^Easy$/ }).first().click();
      await page.getByPlaceholder("6.2").fill("4");
      await page.getByPlaceholder("0:54:10").pressSequentially("4000");
      const dur = await page.getByPlaceholder("0:54:10").inputValue();
      must(dur === "40:00", `duration showed ${dur}`);
      await page.locator("form button[type=submit]").first().click();
      await page.waitForResponse((r) => r.url().endsWith("/api/runs") && r.request().method() === "POST", { timeout: 60_000 });
      await page.waitForTimeout(1500);
      const runs = (await (await fetch(`${BASE}/api/runs`)).json()) as { runs?: { distance_miles: number }[] } | { distance_miles: number }[];
      const list = Array.isArray(runs) ? runs : runs.runs ?? [];
      must(list.some((r) => Number(r.distance_miles) === 4), "4 mi run not saved");
      return "4 mi in 40:00";
    });

    // ── Set by set from a day chip, logged ──
    await check(page, "lift: day chip fills the logger and logs", async () => {
      await open(page, "/log");
      await page.getByRole("button", { name: "Leg Day" }).click();
      const reps = await page.getByPlaceholder("reps").first().inputValue();
      must(reps !== "", "no reps prefilled");
      await page.getByRole("button", { name: "Log Workout" }).click();
      await page.waitForResponse((r) => r.url().endsWith("/api/workouts") && r.request().method() === "POST", { timeout: 60_000 });
      return `first set prefilled at ${reps} reps`;
    });

    // ── Free text that isn't training is saved and not counted ──
    await check(page, "not-training log is flagged", async () => {
      await open(page, "/log");
      await page.getByText(/describe it in words/i).click();
      await page.locator("textarea").first().fill("15 min couch sitting");
      await page.getByRole("button", { name: "Log Workout" }).click();
      await page.getByText(/Count it anyway/i).waitFor({ timeout: 60_000 });
      return "shows Count it anyway";
    });

    // ── A meal ──
    await check(page, "meal logs with macros", async () => {
      await open(page, "/fuel");
      await page.locator("textarea").first().fill("chicken, rice and broccoli");
      await page.locator("form button[type=submit]").first().click();
      await page.waitForResponse((r) => r.url().endsWith("/api/meals") && r.request().method() === "POST", { timeout: 60_000 });
      await page.getByText(/chicken/i).first().waitFor();
      return "meal saved";
    });

    // ── Water: one tap ──
    await check(page, "water 30 oz", async () => {
      await open(page, "/");
      const before = (await (await fetch(`${BASE}/api/water`)).json()) as { totalOz?: number };
      await page.getByRole("button", { name: /^30 oz$/ }).click();
      await page.waitForResponse((r) => r.url().endsWith("/api/water") && r.request().method() === "POST");
      const after = (await (await fetch(`${BASE}/api/water`)).json()) as { totalOz?: number };
      must((after.totalOz ?? 0) - (before.totalOz ?? 0) === 30, `water went ${before.totalOz} → ${after.totalOz}`);
      return `${after.totalOz} oz today`;
    });

    // ── Home-screen shortcuts (public/manifest.json) ──
    await check(page, "shortcut: +30 oz logs once, even after a reload", async () => {
      const before = ((await (await fetch(`${BASE}/api/water`)).json()) as { totalOz?: number }).totalOz ?? 0;
      const posted = page.waitForResponse((r) => r.url().endsWith("/api/water") && r.request().method() === "POST", { timeout: 60_000 });
      await open(page, "/?water=30");
      await posted;
      must(!page.url().includes("water="), `address not cleaned: ${page.url()}`);
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForTimeout(1000);
      const after = ((await (await fetch(`${BASE}/api/water`)).json()) as { totalOz?: number }).totalOz ?? 0;
      must(after - before === 30, `water went ${before} → ${after}`);
      return `${before} → ${after} oz`;
    });

    await check(page, "shortcut: Workout opens today's planned session", async () => {
      await page.evaluate(() => Object.keys(localStorage).filter((k) => /workout/i.test(k)).forEach((k) => localStorage.removeItem(k)));
      await open(page, "/workout?plan=today");
      await page.getByText("Calf Raise Isometric Hold").first().waitFor({ timeout: 30_000 });
      must(!page.url().includes("plan="), `address not cleaned: ${page.url()}`);
      await page.getByRole("button", { name: /Discard/ }).first().click();
      return "today's rehab session loaded";
    });

    await check(page, "manifest has icons and shortcuts", async () => {
      const m = (await (await fetch(`${BASE}/manifest.json`)).json()) as { icons: { src: string }[]; shortcuts: { url: string; icons: { src: string }[] }[] };
      must(m.icons.length >= 3 && m.shortcuts.length === 4, "icons or shortcuts missing");
      for (const src of [...m.icons.map((i) => i.src), ...m.shortcuts.flatMap((x) => x.icons.map((i) => i.src))]) {
        const r = await fetch(`${BASE}${src}`);
        must(r.ok && (r.headers.get("content-type") ?? "").includes("png"), `${src} not served`);
      }
      return `${m.shortcuts.length} shortcuts`;
    });

    // ── Home-screen widget: connect, read, log water once, disconnect ──
    await check(page, "widget API: key, summary, water once, disconnect", async () => {
      await open(page, "/widget-pair");
      await page.getByRole("button", { name: "Connect widget" }).waitFor();
      const made = (await (await fetch(`${BASE}/api/widget/keys`, { method: "POST" })).json()) as { id: string; link: string };
      const key = /S\.key=([^;]+);/.exec(made.link)?.[1];
      must(!!key && made.link.includes("package=com.tomstraininghub.app"), "no key in the pairing link");
      const auth = { Authorization: `Bearer ${decodeURIComponent(key!)}` };
      must((await fetch(`${BASE}/api/widget/v1`)).status === 401, "the summary answered without a key");
      const before = (await (await fetch(`${BASE}/api/widget/v1`, { headers: auth })).json()) as { v: number; water: { oz: number }; session: { title: string } | null; rehab: unknown };
      must(before.v === 1 && !!before.session && !!before.rehab, `summary incomplete: ${JSON.stringify(before).slice(0, 200)}`);
      const drink = JSON.stringify({ oz: 20, client_id: "widgete2e0001" });
      for (let i = 0; i < 2; i++) {
        const r = await fetch(`${BASE}/api/widget/v1/water`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: drink });
        must(r.ok, `water POST ${r.status}`);
      }
      const after = (await (await fetch(`${BASE}/api/widget/v1`, { headers: auth })).json()) as { water: { oz: number } };
      must(after.water.oz === before.water.oz + 20, `water ${before.water.oz} → ${after.water.oz}, expected +20 once`);
      await open(page, "/devices");
      await page.getByText("Home-screen widget").first().waitFor();
      must((await fetch(`${BASE}/api/widget/keys?id=${made.id}`, { method: "DELETE" })).ok, "couldn't disconnect");
      must((await fetch(`${BASE}/api/widget/v1`, { headers: auth })).status === 401, "a disconnected key still reads");
      const links = (await (await fetch(`${BASE}/.well-known/assetlinks.json`)).json()) as { target: { package_name: string } }[];
      must(links[0]?.target.package_name === "com.tomstraininghub.app", "assetlinks missing");
      return `"${before.session!.title}", water ${before.water.oz} → ${after.water.oz} oz`;
    });

    // ── Weigh-in from the + sheet ──
    await check(page, "weigh-in from the log sheet", async () => {
      await open(page, "/");
      await page.getByRole("button", { name: "Log something" }).click();
      await page.getByText("Weigh-in").first().click();
      await page.getByPlaceholder("Weight (lb)").fill("157.4");
      await page.getByRole("button", { name: "Save" }).click();
      await page.waitForResponse((r) => r.url().endsWith("/api/weight") && r.request().method() === "POST");
      return "157.4 lb";
    });

    // ── What was logged shows up in History ──
    await check(page, "history shows the day's logs", async () => {
      await open(page, "/history");
      const body = (await page.textContent("body")) ?? "";
      must(/couch/i.test(body), "the couch log isn't in History");
      return "logs listed";
    });

    await browser.close();
  } finally {
    server?.kill("SIGTERM");
  }

  const failed = results.filter((r) => !r.ok);
  const report = [
    `# Screen & flow tests — ${new Date().toLocaleString("en-US", { timeZone: "America/Chicago" })}`,
    "",
    `${results.length - failed.length}/${results.length} passed.`,
    "",
    ...results.map((r) => `- ${r.ok ? "✓" : "✗"} ${r.name}${r.detail ? ` — ${r.detail}` : ""} (${r.shot.replace(`${OUT}/`, "")})`),
    "",
    `## Errors seen on the way (${problems.length})`,
    ...(problems.length ? problems.slice(0, 40).map((p) => `- ${p}`) : ["- none"]),
    "",
  ].join("\n");
  writeFileSync(`${OUT}/report.md`, report);
  console.log(`\n${report}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
