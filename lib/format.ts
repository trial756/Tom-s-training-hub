import { exerciseKey } from "@/lib/exerciseNames";
export function formatPace(secondsPerMile: number | null | undefined): string {
  if (!secondsPerMile || secondsPerMile <= 0) return "—";
  const min = Math.floor(secondsPerMile / 60);
  const sec = Math.round(secondsPerMile % 60);
  return `${min}:${sec.toString().padStart(2, "0")}/mi`;
}

export function formatDuration(totalSeconds: number | null | undefined): string {
  if (!totalSeconds || totalSeconds <= 0) return "—";
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = Math.round(totalSeconds % 60);
  if (h > 0) return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * When an entry happened, for list rows. The log forms only know a date, so
 * a backdated entry has no real time — it's stored at noon purely to keep
 * the day stable — and shows the date alone. An entry logged on the day it
 * happened shows the real time, taken from when the row was created (older
 * rows were stamped at noon too, so logged_at can't be trusted for the time).
 */
export function formatLoggedAt(loggedAt: string | null | undefined, createdAt?: string | null): string {
  if (!loggedAt) return "";
  const day = new Date(loggedAt);
  const dateLabel = day.toLocaleDateString("en-US", { timeZone: APP_TIMEZONE, weekday: "short", month: "short", day: "numeric" });
  if (!createdAt || localDateKey(new Date(createdAt)) !== localDateKey(day)) return dateLabel;
  const time = new Date(createdAt).toLocaleTimeString("en-US", { timeZone: APP_TIMEZONE, hour: "numeric", minute: "2-digit" });
  return `${dateLabel}, ${time}`;
}

/**
 * The logged_at to send for a date picked on a log form: the real moment when
 * it's today, noon when backdated (the time is unknown; noon keeps the date
 * from shifting across timezones).
 */
export function loggedAtFor(dateKey: string): string {
  if (dateKey === localDateKey(new Date())) return new Date().toISOString();
  return new Date(`${dateKey}T12:00:00`).toISOString();
}

// Short label for a workout's exercise list when no AI summary is
// available (e.g. entries logged before the summary field existed) — caps
// at `max` names so a long session doesn't turn into an unreadable wall of
// text wherever it's used as a one-line fallback.
export function summarizeExerciseNames(exercises: { name: string }[], max = 3): string {
  const names = exercises.map((e) => e.name);
  if (names.length === 0) return "";
  if (names.length <= max) return names.join(", ");
  return `${names.slice(0, max).join(", ")} +${names.length - max} more`;
}

export function formatShortDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatMinutes(totalMinutes: number | null | undefined): string {
  if (!totalMinutes || totalMinutes <= 0) return "—";
  const h = Math.floor(totalMinutes / 60);
  const m = Math.round(totalMinutes % 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m} min`;
}

// ── Dates ─────────────────────────────────────────────────────────────
//
// Every "what day is it" question resolves in the athlete's own timezone,
// never the machine's. On Vercel the server runs in UTC, so machine-local
// date math rolled the app over to tomorrow at 7pm Central — the plan, body
// map and stats would jump a day mid-evening while the log's date picker
// (running on the phone) still showed today.
//
// Single-tenant app, so the zone is a constant rather than plumbed through
// every request. Change this one line if the athlete relocates.
export const APP_TIMEZONE = "America/Chicago";

/** Minutes the zone is ahead of UTC at that instant (handles DST). */
// Formatters are built once per zone: each new Intl.DateTimeFormat holds
// native memory Node never gives back (Dec 2026 simulation: ~14 KB a call,
// gigabytes over a season of plan loads).
const offsetFormatters = new Map<string, Intl.DateTimeFormat>();
const keyFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: APP_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function tzOffsetMinutes(date: Date, tz: string = APP_TIMEZONE): number {
  let dtf = offsetFormatters.get(tz);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    offsetFormatters.set(tz, dtf);
  }
  const parts = Object.fromEntries(dtf.formatToParts(date).map((p) => [p.type, p.value])) as Record<string, string>;
  const asUTC = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second)
  );
  return (asUTC - date.getTime()) / 60000;
}

/** Midnight of the given calendar day in the app zone, as a UTC instant. */
function midnightOf(year: number, month1: number, day: number): Date {
  const guess = Date.UTC(year, month1 - 1, day, 0, 0, 0);
  return new Date(guess - tzOffsetMinutes(new Date(guess)) * 60000);
}

/** YYYY-MM-DD for the instant, as seen in the app's timezone. */
export function localDateKey(d: Date): string {
  return keyFormatter.format(d);
}

export function startOfLocalDay(d: Date): Date {
  const [y, m, day] = localDateKey(d).split("-").map(Number);
  return midnightOf(y, m, day);
}

/**
 * Shifts by whole calendar days in the app zone. Plain `setDate` arithmetic
 * drifts an hour across a DST boundary — which Nov 1 lands inside this
 * training block — and an hour is enough to report the wrong day.
 */
export function shiftDays(d: Date, days: number): Date {
  const [y, m, day] = localDateKey(d).split("-").map(Number);
  return midnightOf(y, m, day + days);
}

/**
 * Whole calendar days from one YYYY-MM-DD key to another (positive when `to`
 * is later). Pure calendar math, so it is exact in any zone and across DST —
 * parsing keys as local midnights and dividing by 24h gives 23/25-hour days
 * on the clock-change nights, and mixing a machine-local midnight with an
 * app-zone one is off by the zone gap.
 */
export function daysBetweenKeys(from: string, to: string): number {
  const utc = (key: string) => {
    const [y, m, d] = key.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((utc(to) - utc(from)) / 86400000);
}

/** Sunday that starts the training week containing `d` (weeks run Sun–Sat). */
export function startOfWeekSunday(d: Date): Date {
  const [y, m, day] = localDateKey(d).split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, day)).getUTCDay();
  return midnightOf(y, m, day - dow);
}

/**
 * The one grouping key for a lift, however it was logged: tidied, word
 * order ignored, known aliases mapped to the standard name
 * (lib/exerciseNames.ts). Grouping only — display uses the logged words.
 */
export function normalizeExerciseName(name: string): string {
  return exerciseKey(name);
}
