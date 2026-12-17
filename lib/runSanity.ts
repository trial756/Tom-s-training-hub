import { formatDuration, formatPace } from "@/lib/format";

/**
 * A run whose numbers can't be right — almost always a typo ("40" for 4.0,
 * a time missing its hour). Dec 2026 simulation: a 4-mile run typed as 40 put
 * a "40-mile long run" into the week, so the mileage reconciler cut the rest
 * of the week's running and the next day was forced light.
 *
 * Returns a plain sentence saying what looks wrong, or null. The form shows
 * it with "Save anyway"; the API refuses it unless that was pressed.
 */
export function unusualRun(r: { distance_miles?: number | null; duration_seconds?: number | null; pace_seconds_per_mile?: number | null }): string | null {
  const miles = r.distance_miles ?? null;
  const secs = r.duration_seconds ?? null;
  // Distance and time decide the pace when both are there: a typed pace can hide a wrong distance.
  const pace = miles && secs ? secs / miles : r.pace_seconds_per_mile ?? null;
  const dist = miles != null ? `${Math.round(miles * 100) / 100} mi` : null;
  if (miles != null && miles > 50) return `${dist} in one run — check the distance.`;
  if (secs != null && secs > 10 * 3600) return `${formatDuration(secs)} in one run — check the time.`;
  if (pace != null && pace > 0 && pace < 240)
    return `${dist ?? "That"}${secs ? ` in ${formatDuration(secs)}` : ""} is ${formatPace(pace)} — faster than any human. Check the distance and time.`;
  if (pace != null && pace > 40 * 60)
    return `${dist ?? "That"}${secs ? ` in ${formatDuration(secs)}` : ""} is ${formatPace(pace)} — slower than a walk. Check the distance and time.`;
  return null;
}
