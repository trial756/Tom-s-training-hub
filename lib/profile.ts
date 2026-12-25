import { AsyncLocalStorage } from "node:async_hooks";

// ── Profiles: your data, or the demo ────────────────────────────────
//
// Tom asked for a test profile (Dec 2026): somewhere to try things without
// touching his real log or plan. The demo lives in its own tables (`demo_`
// + the table name, made by the demo_profile migration), filled from a copy of
// the real data or left empty. A device switches with the `tth_profile`
// cookie (/api/profile). Every API route is wrapped in `withProfile`, which
// reads that cookie for the request, and supabaseAdmin() sends each query to
// the demo tables while it's set. tests/profile.test.ts fails if a route isn't
// wrapped, so a new route can't write the demo's taps into the real log.

export type Profile = "real" | "demo";
export const PROFILE_COOKIE = "tth_profile";

const store = new AsyncLocalStorage<Profile>();

export function profileFromCookies(cookieHeader: string | null | undefined): Profile {
  if (!cookieHeader) return "real";
  for (const part of cookieHeader.split(";")) {
    const [k, v] = part.trim().split("=");
    if (k === PROFILE_COOKIE && v === "demo") return "demo";
  }
  return "real";
}

/** The profile of the request being handled; "real" outside a request (crons, scripts). */
export function currentProfile(): Profile {
  return store.getStore() ?? "real";
}

export function runAs<T>(profile: Profile, fn: () => T): T {
  return store.run(profile, fn);
}

/** Wraps a route handler so everything it does reads and writes the requesting device's profile. */
export function withProfile<F extends (...args: any[]) => any>(handler: F): F {
  return ((...args: unknown[]) => {
    const req = args[0] as Request | undefined;
    const profile = profileFromCookies(req?.headers?.get?.("cookie"));
    return store.run(profile, () => handler(...args));
  }) as F;
}
