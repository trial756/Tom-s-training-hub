"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { loadActiveWorkout } from "@/lib/workoutSession";
import type { WeekPlan } from "@/lib/planner/types";
import { formatPaceRange, plannedRunFor, runPrefillQuery } from "@/lib/planner/runPlan";
import type { Band } from "@/lib/dailyReadiness";
import type { ReadinessResponse } from "@/components/ReadinessCard";
import { StartWorkoutButton } from "@/components/TodayPlan";

// Each band's ring runs between two colours; ready-to-push is the green into its cyan neighbour.
const RING: Record<Band, [string, string]> = {
  push: ["#00e676", "#4cc9f0"],
  normal: ["#a78bfa", "#4cc9f0"],
  easy: ["#ffb703", "#ff8a3d"],
  rest: ["#ff5277", "#a78bfa"],
};

/** The readiness score as a ring: the arc is the score out of 100. */
function ReadinessRing({ score, band }: { score: number; band: Band }) {
  const r = 30;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative h-[76px] w-[76px] shrink-0">
      <svg viewBox="0 0 76 76" className="h-full w-full -rotate-90" aria-hidden="true">
        <defs>
          <linearGradient id={`ring-${band}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={RING[band][0]} />
            <stop offset="100%" stopColor={RING[band][1]} />
          </linearGradient>
        </defs>
        <circle cx="38" cy="38" r={r} fill="none" stroke="#242424" strokeWidth="7" />
        <circle
          cx="38"
          cy="38"
          r={r}
          fill="none"
          stroke={`url(#ring-${band})`}
          strokeWidth="7"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - Math.max(0, Math.min(100, score)) / 100)}
          style={{ filter: `drop-shadow(0 0 6px ${RING[band][0]}66)`, transition: "stroke-dashoffset 600ms ease" }}
        />
      </svg>
      <span className="absolute inset-0 flex items-center justify-center font-display text-[28px] font-extrabold tabular-nums text-ink">
        {score}
      </span>
    </div>
  );
}

/**
 * Today at a glance, at the top of the page: how ready you are, what the
 * day is, how the week is going, and the one button to start. Details stay
 * in the day card below.
 */
export default function TodayHero({ plan, readiness }: { plan: WeekPlan | null; readiness: ReadinessResponse | null }) {
  // A workout under way stays one tap away, even once the lift is logged.
  const [active, setActive] = useState(false);
  useEffect(() => setActive(!!loadActiveWorkout()), []);
  const now = new Date();
  const dateLabel = now.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  const todayKey = plan?.today ?? null;
  const day = plan?.days.find((d) => d.date === todayKey);
  const session = day?.sessionId ? plan?.sessions.find((s) => s.id === day.sessionId) : undefined;
  const run = session ? plannedRunFor(session, plan?.zones) : null;
  const week = plan ? plan.days.filter((d) => d.weekStart === plan.weekStart) : [];
  const done = week.filter((d) => d.status === "done").length;
  const r = readiness?.readiness;
  const liftLeft = !!session && session.exercises.length > 0 && (!day?.loggedLift || active);
  const runLeft = !!run && !day?.loggedRun;
  const allDone = !!session && !liftLeft && !runLeft;

  return (
    <div className="card-hero">
      <div className="flex items-center gap-4">
        {r ? <ReadinessRing score={r.score} band={r.band} /> : <div className="h-[76px] w-[76px] shrink-0 animate-pulse rounded-full bg-base-800" />}
        <div className="min-w-0 flex-1">
          <p className="eyebrow text-muted">{dateLabel}</p>
          <p className="mt-0.5 font-display text-2xl font-bold uppercase italic leading-none text-ink">{r?.label ?? "Readiness"}</p>
          <p className="mt-1 text-xs text-faint">
            {r ? (readiness?.checkin ? "From this morning's check-in" : "Estimate — check in below") : "Loading…"}
          </p>
        </div>
      </div>

      <div className="mt-5">
        <p className="eyebrow text-accent">{plan?.phase ?? "Today"}</p>
        <h2 className="display mt-1.5 text-[34px] text-white">
          {session?.title ?? (plan ? "Nothing planned" : "Building your plan…")}
        </h2>
        {run && (
          <p className="mt-2 text-sm font-semibold text-run">
            {run.miles ? `${run.miles} mi · ` : ""}
            {run.type}
            {run.pace ? ` · ${formatPaceRange(run.pace)}/mi` : ""}
          </p>
        )}
        {session && session.exercises.length > 0 && (
          <p className="mt-1 text-sm text-muted">
            {session.exercises.length} exercise{session.exercises.length === 1 ? "" : "s"}
          </p>
        )}
      </div>

      {week.length > 0 && (
        <div className="mt-4">
          <div className="flex gap-1">
            {week.map((d) => (
              <span
                key={d.date}
                className={`h-1.5 flex-1 rounded-full ${
                  d.status === "done" ? "bg-accent" : d.date === todayKey ? "bg-accent/40" : d.status === "missed" ? "bg-danger/40" : "bg-base-700"
                }`}
              />
            ))}
          </div>
          <p className="mt-1.5 text-xs text-muted">
            <span className="font-semibold text-ink">{done}/{week.length}</span> days done this week
          </p>
        </div>
      )}

      <div className="mt-4 space-y-2">
        {allDone ? (
          <p className="flex min-h-[48px] items-center justify-center rounded-xl border border-accent/40 bg-accent/10 font-display text-lg font-bold uppercase italic text-accent">
            ✓ Done for today
          </p>
        ) : liftLeft && session && day ? (
          <StartWorkoutButton session={session} date={day.date} />
        ) : runLeft && session && day ? (
          <Link
            href={`/runs?${runPrefillQuery(session, day.date, plan?.zones)}`}
            className="btn-primary flex min-h-[48px] w-full items-center justify-center text-sm"
          >
            Log run
          </Link>
        ) : null}
        {session && (
          <button
            type="button"
            className="min-h-[44px] w-full text-sm font-semibold text-muted"
            onClick={() => document.getElementById("day-card")?.scrollIntoView({ behavior: "smooth" })}
          >
            See the full session ↓
          </button>
        )}
      </div>
    </div>
  );
}
