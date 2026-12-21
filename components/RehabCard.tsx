"use client";

import { useCallback, useEffect, useState } from "react";
import { notifyDataChanged, useRefreshOn } from "@/lib/refresh";
import type { Phase2Criterion, RehabCheckin } from "@/lib/rehab";

interface RehabResponse {
  active: boolean;
  today: string;
  week: number;
  day: number;
  checkin: RehabCheckin | null;
  recent: RehabCheckin[];
  baseline: number | null;
  cut: string | null;
  afterStrength: boolean;
  testDue: boolean;
  criteria: Phase2Criterion[];
  ready: boolean;
  physio: string | null;
  work: string | null;
  isometric: string;
  avoid: string[];
  heelLift: string;
  race: string | null;
}

type RatingKey =
  | "stiffness"
  | "iso_pain"
  | "next_morning_pain"
  | "calf_raise_test"
  | "shift_pain";

/**
 * Achilles rehab (lib/rehab.ts): the day's 0–10 ratings — each tap saves —
 * and what they decide: a cut in today's volume, the Phase 2 criteria, and
 * when to see a sports physio.
 */
export default function RehabCard() {
  const [data, setData] = useState<RehabResponse | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showRules, setShowRules] = useState(false);
  const [showTest, setShowTest] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editShift, setEditShift] = useState(false);

  const load = useCallback(() => {
    fetch("/api/rehab", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => setData(j?.active ? j : null))
      .catch(() => {});
  }, []);
  useEffect(load, [load]);
  useRefreshOn(load, { kinds: ["rehab"] });

  if (!data) return null;
  const c = data.checkin;

  // Saved one at a time and awaited: two quick taps never race each other.
  async function save(patch: Partial<RehabCheckin>) {
    if (!data) return;
    const key = Object.keys(patch)[0];
    setSaving(key);
    setError(null);
    setData({
      ...data,
      checkin: { ...(data.checkin ?? emptyCheckin(data.today)), ...patch },
    });
    try {
      const res = await fetch("/api/rehab", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok)
        throw new Error(
          (await res.json().catch(() => null))?.error ?? "Couldn't save.",
        );
      notifyDataChanged("rehab");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save.");
      load();
    } finally {
      setSaving(null);
    }
  }

  const rating = (key: RatingKey, label: string, hint: string) => (
    <div className="mt-3">
      <p className="text-sm text-ink">
        {label} <span className="text-xs text-faint">{hint}</span>
      </p>
      <div className="mt-1.5 grid grid-cols-6 gap-1.5">
        {Array.from({ length: 11 }, (_, n) => {
          const on = c?.[key] === n;
          return (
            <button
              key={n}
              type="button"
              disabled={saving === key}
              onClick={() => save({ [key]: on ? null : n })}
              className={`min-h-[44px] rounded-lg border text-sm font-semibold ${
                on
                  ? "border-accent bg-accent text-base-950"
                  : n >= 4
                    ? "border-base-700 bg-base-800 text-muted"
                    : "border-base-700 bg-base-800 text-ink"
              }`}
              aria-pressed={on}
            >
              {n}
            </button>
          );
        })}
      </div>
    </div>
  );

  const stiffDays = data.recent.filter((x) => x.stiffness != null).slice(-7);
  // Once the day's ratings are in, they fold to one line so the plan isn't pushed down all day.
  const rated =
    c?.stiffness != null &&
    c.iso_pain != null &&
    c.walking_pain_free != null &&
    (!data.afterStrength || c.next_morning_pain != null);
  const folded = rated && !editing;

  return (
    <div className="card">
      <div className="flex items-baseline justify-between">
        <h2 className="text-base font-semibold text-ink">Achilles rehab</h2>
        <span className="text-xs text-muted">
          Phase 1 · week {data.week} · day {data.day}
        </span>
      </div>
      <p className="mt-1 text-xs text-muted">
        No running. Today: isometrics, {data.isometric}. Pain at 3/10 or below.
      </p>

      {data.physio && (
        <p className="mt-3 rounded-lg bg-danger/10 p-2 text-sm text-danger">
          {data.physio}
        </p>
      )}
      {data.work && (
        <p className="mt-3 rounded-lg bg-fuel/10 p-2 text-sm text-fuel">
          {data.work}
        </p>
      )}
      {data.cut && (
        <p className="mt-3 rounded-lg bg-fuel/10 p-2 text-sm text-fuel">
          {data.cut}
        </p>
      )}
      {data.ready && (
        <p className="mt-3 rounded-lg bg-accent/10 p-2 text-sm text-accent">
          All four Phase 2 criteria are met — you&apos;re ready to move on to
          Phase 2.
        </p>
      )}

      {folded ? (
        <div className="mt-3 flex items-center justify-between gap-2">
          <p className="text-sm text-muted">
            Today: stiffness {c!.stiffness} · isometrics {c!.iso_pain}
            {data.afterStrength
              ? ` · after strength ${c!.next_morning_pain}`
              : ""}{" "}
            · walking {c!.walking_pain_free ? "pain-free" : "not yet"}
          </p>
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="min-h-[44px] shrink-0 px-2 text-sm font-semibold text-accent"
          >
            Edit
          </button>
        </div>
      ) : (
        <>
          {rating("stiffness", "Morning stiffness", "first steps, 0–10")}
          {rating("iso_pain", "Pain during the isometrics", "0–10")}
          {data.afterStrength &&
            rating(
              "next_morning_pain",
              "Pain this morning",
              "after yesterday's strength, 0–10",
            )}

          <div className="mt-3">
            <p className="text-sm text-ink">Everyday walking pain-free?</p>
            <div className="mt-1.5 grid grid-cols-2 gap-1.5">
              {([true, false] as const).map((v) => {
                const on = c?.walking_pain_free === v;
                return (
                  <button
                    key={String(v)}
                    type="button"
                    disabled={saving === "walking_pain_free"}
                    onClick={() => save({ walking_pain_free: on ? null : v })}
                    className={`min-h-[44px] rounded-lg border text-sm font-semibold ${on ? "border-accent bg-accent text-base-950" : "border-base-700 bg-base-800 text-ink"}`}
                    aria-pressed={on}
                  >
                    {v ? "Yes" : "Not yet"}
                  </button>
                );
              })}
            </div>
          </div>
          {editing && rated && (
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="mt-2 min-h-[44px] text-sm font-semibold text-accent"
            >
              Done
            </button>
          )}
        </>
      )}

      {data.testDue && (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => setShowTest((v) => !v)}
            className="min-h-[44px] text-sm font-semibold text-accent"
          >
            {showTest
              ? "Hide"
              : c?.calf_raise_test != null
                ? `Calf-raise test: ${c.calf_raise_test}/10 — redo`
                : "Do the calf-raise test"}
          </button>
          {showTest &&
            rating(
              "calf_raise_test",
              "10 single-leg calf raises, flat ground — pain",
              "0–10",
            )}
        </div>
      )}

      {/* Asked later in the day, so it sits outside the morning ratings that fold. */}
      {c?.shift_pain != null && !editShift ? (
        <div className="mt-3 flex items-center justify-between gap-2">
          <p
            className={`text-sm ${c.shift_pain >= 4 ? "text-fuel" : "text-muted"}`}
          >
            Heel after your shift: {c.shift_pain}/10
          </p>
          <button
            type="button"
            onClick={() => setEditShift(true)}
            className="min-h-[44px] shrink-0 px-2 text-sm font-semibold text-accent"
          >
            Edit
          </button>
        </div>
      ) : (
        <>
          {rating(
            "shift_pain",
            "Heel pain at the end of your shift",
            "0–10, skip on days off",
          )}
          {editShift && (
            <button
              type="button"
              onClick={() => setEditShift(false)}
              className="mt-2 min-h-[44px] text-sm font-semibold text-accent"
            >
              Done
            </button>
          )}
        </>
      )}

      {error && <p className="mt-2 text-sm text-danger">{error}</p>}

      {stiffDays.length > 0 && (
        <div className="mt-4">
          <p className="text-xs text-faint">
            Morning stiffness, last {stiffDays.length}{" "}
            {stiffDays.length === 1 ? "day" : "days"}
            {data.baseline != null
              ? ` · baseline ${data.baseline}`
              : " · baseline after 3 mornings"}
          </p>
          <div className="mt-1 flex gap-1.5">
            {stiffDays.map((x) => (
              <span
                key={x.day}
                className={`flex h-8 w-8 items-center justify-center rounded-md text-xs font-semibold ${
                  data.baseline != null && x.stiffness! >= data.baseline + 2
                    ? "bg-danger/20 text-danger"
                    : "bg-base-800 text-ink"
                }`}
              >
                {x.stiffness}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="mt-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-faint">
          Ready for Phase 2 when
        </p>
        <ul className="mt-1 space-y-1">
          {data.criteria.map((k) => (
            <li key={k.label} className="flex gap-2 text-sm">
              <span className={k.met ? "text-accent" : "text-faint"}>
                {k.met ? "✓" : "○"}
              </span>
              <span className={k.met ? "text-ink" : "text-muted"}>
                {k.label}{" "}
                <span className="text-xs text-faint">· {k.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>

      {data.race && <p className="mt-3 text-xs text-muted">{data.race}</p>}

      <button
        type="button"
        onClick={() => setShowRules((v) => !v)}
        className="mt-2 min-h-[44px] text-sm text-muted underline"
      >
        {showRules ? "Hide Phase 1 rules" : "Phase 1 rules"}
      </button>
      {showRules && (
        <div className="text-sm text-muted">
          <p>Avoid:</p>
          <ul className="ml-4 list-disc">
            {data.avoid.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
          <p className="mt-2">{data.heelLift}</p>
          <p className="mt-2">
            A morning 2+ points worse than your baseline cuts that day&apos;s
            rehab volume by about a third (3 sets → 2, 45 s holds → 30); the
            plan does it for you.
          </p>
          <p className="mt-2">
            Heel pain at the end of your shift at 4/10 or more, twice running,
            means the workday is too much for the tendon: change footwear and
            work setup first, not the rehab.
          </p>
        </div>
      )}
    </div>
  );
}

const emptyCheckin = (day: string): RehabCheckin => ({
  day,
  stiffness: null,
  iso_pain: null,
  next_morning_pain: null,
  walking_pain_free: null,
  calf_raise_test: null,
  shift_pain: null,
});
