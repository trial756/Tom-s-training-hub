"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import PageHeader from "@/components/PageHeader";

/**
 * Connects the home-screen widget: makes a widget key and hands it to the
 * installed Android app (lib/widget.ts). The app opens this page itself when
 * it has no key; it's also linked from Devices.
 */
export default function WidgetPairPage() {
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setMissing(new URLSearchParams(window.location.search).get("missing") === "1");
  }, []);

  async function connect() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/widget/keys", { method: "POST" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Couldn't make a widget key.");
      window.location.href = json.link;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setBusy(false);
    }
  }

  return (
    <div>
      <PageHeader title="Widget" subtitle="Today on your home screen." />
      <div className="space-y-3 px-4">
        {missing ? (
          <p className="card text-sm text-muted">
            The Training Hub app isn&apos;t on this phone. Install it from Google Play, open it, and connect from there.
          </p>
        ) : (
          <>
            <p className="card text-sm text-muted">
              The widget shows readiness, today&apos;s session, water, rehab and your next goal, and logs water with one
              tap. Its key can only do that; you can disconnect it from{" "}
              <Link href="/devices" className="text-accent">
                Devices
              </Link>{" "}
              any time.
            </p>
            <button type="button" onClick={connect} disabled={busy} className="btn-primary min-h-[48px] w-full text-sm">
              {busy ? "Connecting…" : "Connect widget"}
            </button>
          </>
        )}
        {error && <p className="text-sm text-danger">{error}</p>}
      </div>
    </div>
  );
}
