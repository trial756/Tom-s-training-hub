// The browser's side of the demo profile (lib/profile.ts). What the phone keeps
// in localStorage (the outbox, a workout in progress) is kept apart per profile,
// so a drink queued in your data never lands in the demo, or the other way round.

export const PROFILE_COOKIE = "tth_profile";

export function isDemo(): boolean {
  if (typeof document === "undefined") return false;
  return document.cookie.split(";").some((c) => c.trim() === `${PROFILE_COOKIE}=demo`);
}

/** A localStorage key for the current profile: the key as it was for your data, ":demo" added for the demo. */
export function profileKey(base: string): string {
  return isDemo() ? `${base}:demo` : base;
}

/** Switches this device and reloads, dropping cached pages so neither profile's data shows in the other. */
export async function switchProfile(profile: "demo" | "real", reset?: "copy" | "empty"): Promise<string | null> {
  const res = await fetch("/api/profile", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profile, reset }),
  }).catch(() => null);
  if (!res?.ok) return (await res?.json().catch(() => null))?.error ?? "Couldn't switch: check your signal.";
  if ("caches" in window) for (const k of await caches.keys()) await caches.delete(k);
  window.location.replace("/");
  return null;
}
