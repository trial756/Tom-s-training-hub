"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { isDemo, switchProfile } from "@/lib/profileClient";

/** Shown on every page while this device is in the demo profile, so it's never mistaken for the real log. */
export default function DemoBanner() {
  const [demo, setDemo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setDemo(isDemo()), []);
  if (!demo) return null;
  return (
    <div className="sticky top-0 z-40 flex items-center justify-between gap-2 border-b border-fuel/40 bg-fuel/15 px-4 py-1.5 text-xs text-fuel backdrop-blur">
      <Link href="/devices" className="min-h-[44px] flex items-center font-semibold">
        DEMO PROFILE · nothing here touches your real log
      </Link>
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(await switchProfile("real"));
          setBusy(false);
        }}
        className="min-h-[44px] shrink-0 rounded-lg px-2 font-semibold underline"
      >
        {error ?? (busy ? "Switching…" : "Back to my data")}
      </button>
    </div>
  );
}
