// ── Home-screen widget ───────────────────────────────────────────────
//
// The Android app's widget (android/) reads one small, versioned summary
// from /api/widget/v1 and can log water through /api/widget/v1/water. It
// signs in with its own key, not the phone's cookie: a widget refreshes in
// the background, where the browser's cookie isn't available, and a key can
// only read the summary and log water (Tom's choice, Dec 2026), so losing
// one costs nothing worth having. Keys are listed and cancelled on /devices.
//
// The summary's shape is a contract with an app installed on a phone that
// updates on its own schedule: add fields, never rename or remove one. A
// change that can't be additive goes to /api/widget/v2, with v1 kept.

import type { Band } from "@/lib/dailyReadiness";
import type { WeekPlan } from "@/lib/planner/types";
import { formatPaceRange, liftTitleFor, plannedRunFor } from "@/lib/planner/runPlan";
import { daysBetweenKeys } from "@/lib/format";

export const WIDGET_API_VERSION = 1;
/** The Android app's package name, also used by /.well-known/assetlinks.json. */
export const ANDROID_PACKAGE = "com.tomstraininghub.app";
/** Water buttons on the widget, same as the Water card. */
export const WIDGET_WATER_OZ = [12, 20, 30] as const;

export interface WidgetSummary {
  v: 1;
  generatedAt: string;
  today: string;
  readiness: { score: number; band: Band; label: string; estimate: boolean; checkedIn: boolean } | null;
  session: {
    title: string;
    /** "6 mi Easy · 9:30–10:30/mi", "7 exercises", or both. */
    detail: string | null;
    /** Everything planned today is logged. */
    done: boolean;
    /** What the widget's tap should open: the workout, the run form, or Today. */
    next: "workout" | "run" | "today";
  } | null;
  week: { done: number; days: number };
  water: { oz: number; target: number };
  rehab: { line: string; todo: string | null } | null;
  goal: { title: string; days: number } | null;
}

export interface WidgetInputs {
  now: Date;
  today: string;
  plan: WeekPlan | null;
  readiness: { readiness: { score: number; band: Band; label: string; estimate: boolean }; checkin: unknown } | null;
  water: { totalOz: number; target: { oz: number } } | null;
  rehab:
    | {
        active: true;
        day: number;
        week: number;
        checkin: Record<string, unknown> | null;
      }
    | { active: false }
    | null;
  goal: { title: string; date: string } | null;
}

/** The widget's view of today, from what the app's own routes return. Pure, so it's tested. */
export function widgetSummary(i: WidgetInputs): WidgetSummary {
  const plan = i.plan;
  const day = plan?.days.find((d) => d.date === i.today);
  const session = day?.sessionId ? plan?.sessions.find((s) => s.id === day.sessionId) : undefined;
  let summarySession: WidgetSummary["session"] = null;
  if (session && day) {
    const run = plannedRunFor(session, plan?.zones);
    const lifts = session.exercises.length;
    const runLeft = !!run && !day.loggedRun;
    const liftLeft = lifts > 0 && !day.loggedLift;
    const bits: string[] = [];
    if (run) bits.push(`${run.miles ? `${run.miles} mi ` : ""}${run.type}${run.pace ? ` · ${formatPaceRange(run.pace)}/mi` : ""}`);
    if (lifts) bits.push(`${lifts} exercise${lifts === 1 ? "" : "s"}`);
    summarySession = {
      title: lifts && !run ? liftTitleFor(session) : session.title,
      detail: bits.length ? bits.join(" · ") : null,
      done: run || lifts ? !runLeft && !liftLeft : day.status === "done",
      next: liftLeft ? "workout" : runLeft ? "run" : "today",
    };
  }
  const week = plan ? plan.days.filter((d) => d.weekStart === plan.weekStart) : [];

  let rehab: WidgetSummary["rehab"] = null;
  if (i.rehab && i.rehab.active) {
    const c = i.rehab.checkin ?? {};
    rehab = {
      line: `Achilles rehab · day ${i.rehab.day}, week ${i.rehab.week}`,
      todo: c.stiffness == null ? "Rate morning stiffness" : c.iso_pain == null ? "Rate the isometrics" : null,
    };
  }

  const r = i.readiness?.readiness;
  return {
    v: 1,
    generatedAt: i.now.toISOString(),
    today: i.today,
    readiness: r ? { score: r.score, band: r.band, label: r.label, estimate: r.estimate, checkedIn: !!i.readiness?.checkin } : null,
    session: summarySession,
    week: { done: week.filter((d) => d.status === "done").length, days: week.length },
    water: { oz: Math.round(i.water?.totalOz ?? 0), target: i.water?.target.oz ?? 0 },
    rehab,
    goal: i.goal ? { title: i.goal.title, days: Math.max(0, daysBetweenKeys(i.today, i.goal.date)) } : null,
  };
}

// ── Keys ─────────────────────────────────────────────────────────────

export type WidgetScope = "read" | "water";
export const WIDGET_SCOPES: WidgetScope[] = ["read", "water"];
const PREFIX = "tthw_";

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A new key: 32 random bytes. Only its hash is stored; the key itself is shown once, to the app. */
export function newWidgetKey(): string {
  return PREFIX + b64url(crypto.getRandomValues(new Uint8Array(32)));
}

export function looksLikeWidgetKey(s: string | null | undefined): s is string {
  return !!s && s.startsWith(PREFIX) && /^[A-Za-z0-9_-]{43}$/.test(s.slice(PREFIX.length));
}

export async function hashWidgetKey(key: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`tth-widget-v1:${key}`));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The bearer key from a request, if it's shaped like one. */
export function bearerKey(header: string | null): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  return m && looksLikeWidgetKey(m[1]) ? m[1] : null;
}

/**
 * The link that hands a new key to the installed app. An intent: URL names
 * the package, so Chrome gives it only to this app (a bare custom scheme
 * could be claimed by any app); the fallback opens a page that says the app
 * isn't installed. The app talks only to the site it was built for, so the
 * link carries no address.
 */
export function pairingLink(key: string, fallback: string): string {
  return (
    `intent://pair#Intent;scheme=tthub;package=${ANDROID_PACKAGE};` +
    `S.key=${encodeURIComponent(key)};S.browser_fallback_url=${encodeURIComponent(fallback)};end`
  );
}
