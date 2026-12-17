/**
 * A log dated ahead of now — the wrong day picked in the date picker. Logged
 * for next Tuesday, a lift marks that day done before it happens and the plan
 * re-flows around it. The pickers stop at today; this is the API's backstop.
 * Twelve hours of slack covers clock drift between the phone and the server
 * (a past or today's date is never more than that ahead).
 */
export function futureDated(loggedAt: unknown, now = Date.now()): boolean {
  if (typeof loggedAt !== "string") return false;
  const t = Date.parse(loggedAt);
  return Number.isFinite(t) && t > now + 12 * 3600 * 1000;
}

export const FUTURE_DATE_ERROR = "That date is in the future — pick today or an earlier day.";
