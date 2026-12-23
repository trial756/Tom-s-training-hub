"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import PageHeader from "@/components/PageHeader";
import UndoToast from "@/components/UndoToast";

interface Device {
  id: string;
  name: string;
  trusted: boolean;
  created_at: string;
  last_seen_at: string;
  current: boolean;
}

interface WidgetKey {
  id: string;
  name: string;
  created_at: string;
  last_used_at: string | null;
}

const when = (iso: string | null | undefined) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "recently";
};

export default function DevicesPage() {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [widgets, setWidgets] = useState<WidgetKey[] | null>(null);
  const [pending, setPending] = useState<WidgetKey | null>(null);

  const loadWidgets = useCallback(async () => {
    const res = await fetch("/api/widget/keys", { cache: "no-store" }).catch(() => null);
    if (res?.ok) setWidgets((await res.json()).keys);
  }, []);

  async function disconnect(w: WidgetKey) {
    const res = await fetch(`/api/widget/keys?id=${w.id}`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) setError("Couldn't disconnect the widget.");
    setPending(null);
    await loadWidgets();
  }

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/devices", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Couldn't load devices.");
      setDevices(json.devices);
      setEnabled(json.enabled);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load devices.");
    }
  }, []);

  useEffect(() => {
    load();
    loadWidgets();
  }, [load, loadWidgets]);

  async function remove(device: Device) {
    setBusy(device.id);
    setError(null);
    try {
      if (device.current) {
        await fetch("/api/auth/logout", { method: "POST" });
        window.location.replace("/login");
        return;
      }
      const res = await fetch(`/api/auth/devices?id=${device.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error((await res.json()).error ?? "Couldn't sign that device out.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <PageHeader title="Devices" subtitle="Where the app is signed in." />
      <div className="space-y-2 px-4">
        {!enabled && (
          <p className="rounded-lg bg-fuel/10 p-3 text-xs text-fuel">
            Sign-in is off: no passcode is set, so anyone with the link can open the app. Add APP_PASSCODE in the Vercel
            project&apos;s environment variables to turn it on.
          </p>
        )}
        {devices?.length === 0 && enabled && <p className="text-sm text-muted">No devices signed in.</p>}
        {devices?.map((d) => (
          <div key={d.id} className="card flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-ink">
                {d.name}
                {d.current && <span className="ml-2 text-xs font-medium text-accent">this device</span>}
              </p>
              <p className="text-xs text-muted">
                Signed in {when(d.created_at)} · last used {when(d.last_seen_at)}
                {!d.trusted && " · this session only"}
              </p>
            </div>
            <button
              type="button"
              onClick={() => remove(d)}
              disabled={busy === d.id}
              className="min-h-[44px] shrink-0 rounded-lg px-3 text-sm text-muted active:text-danger"
            >
              {d.current ? "Sign out" : "Remove"}
            </button>
          </div>
        ))}
        {error && <p className="text-sm text-danger">{error}</p>}

        <h2 className="section-title pt-4">Home-screen widget</h2>
        {widgets
          ?.filter((w) => w.id !== pending?.id)
          .map((w) => (
            <div key={w.id} className="card flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-ink">{w.name}</p>
                <p className="text-xs text-muted">
                  Connected {when(w.created_at)} · {w.last_used_at ? `last refreshed ${when(w.last_used_at)}` : "not used yet"}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPending(w)}
                className="min-h-[44px] shrink-0 rounded-lg px-3 text-sm text-muted active:text-danger"
              >
                Disconnect
              </button>
            </div>
          ))}
        <Link href="/widget-pair" className="card flex min-h-[44px] items-center text-sm text-accent">
          Connect a widget →
        </Link>
      </div>
      {pending && <UndoToast key={pending.id} label="Widget disconnected" onUndo={() => setPending(null)} onExpire={() => disconnect(pending)} />}
    </div>
  );
}
