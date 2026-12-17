"use client";

import { useState } from "react";
import { notifyDataChanged } from "@/lib/refresh";

/**
 * Shown on a workout the parser judged isn't training (Tom, Dec 2026: "15 min
 * of couch sitting"). It's saved but never counts toward the plan, stats or
 * targets; "Count it anyway" overrules the parser when it got it wrong.
 */
export default function NotTrainingNote({
  id,
  countsAsTraining,
  reason,
}: {
  id: string | null | undefined;
  countsAsTraining: boolean | undefined;
  reason: string | null | undefined;
}) {
  const [counted, setCounted] = useState(countsAsTraining !== false);
  const [busy, setBusy] = useState(false);
  if (counted) return null;

  async function countIt() {
    if (!id) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/workouts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ counts_as_training: true }),
      });
      if (res.ok) {
        setCounted(true);
        notifyDataChanged("workout");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg border border-base-600 bg-base-800 p-3">
      <p className="text-sm font-semibold text-ink">Logged, but this doesn&apos;t count as training</p>
      {reason && <p className="mt-0.5 text-xs text-muted">{reason}</p>}
      <p className="mt-0.5 text-xs text-faint">It stays in History and is left out of your plan, stats, water and calorie targets.</p>
      {id && (
        <button type="button" className="mt-2 min-h-[44px] text-sm font-semibold text-accent" disabled={busy} onClick={countIt}>
          {busy ? "Saving…" : "Count it anyway"}
        </button>
      )}
    </div>
  );
}
