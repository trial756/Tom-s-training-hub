import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { daysBetweenKeys, localDateKey, shiftDays } from "@/lib/format";
import {
  HEEL_LIFT_NOTE,
  PHASE1_AVOID,
  isometric,
  phase2Criteria,
  physioFlag,
  rehabBaseline,
  rehabOn,
  rehabWeekOf,
  volumeCut,
  workFlag,
  type RehabCheckin,
} from "@/lib/rehab";
import { loadRehab, loadRehabCheckins, saveRehab } from "@/lib/rehabStore";
import { loadGoals } from "@/lib/goalsStore";
import { nextRace } from "@/lib/goals";
import { withProfile } from "@/lib/profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The rehab programme today: ratings, baseline, today's volume cut, Phase 2 criteria and the physio flag. */
async function GET_() {
  const state = await loadRehab();
  const today = localDateKey(new Date());
  if (!state || !rehabOn(state, today)) return NextResponse.json({ active: false });

  const [checkins, goals] = await Promise.all([loadRehabCheckins(state.startedOn), loadGoals()]);
  const todayCheckin = checkins.find((c) => c.day === today) ?? null;
  const baseline = rehabBaseline(checkins);
  const criteria = phase2Criteria(state, checkins, today);
  const week = rehabWeekOf(state, today);
  // The morning after a Mon / Wed / Fri strength day asks how it feels.
  const yesterday = localDateKey(shiftDays(new Date(), -1));
  const afterStrength = rehabOn(state, yesterday) && [1, 3, 5].includes(new Date(`${yesterday}T12:00:00`).getDay());
  const race = nextRace(goals, today);
  const iso = isometric(week);

  return NextResponse.json({
    active: true,
    state,
    today,
    week,
    day: daysBetweenKeys(state.startedOn, today) + 1,
    checkin: todayCheckin,
    recent: checkins.filter((c) => daysBetweenKeys(c.day, today) < 14),
    baseline,
    cut: volumeCut(todayCheckin, baseline),
    afterStrength,
    // Single-leg work starts in week 2; so does the calf-raise test.
    testDue: week >= 2,
    criteria,
    ready: criteria.every((c) => c.met),
    physio: physioFlag(state, checkins, today, criteria),
    work: workFlag(checkins, today),
    isometric: `${iso.sets} × ${iso.reps} — ${iso.name.toLowerCase()}`,
    avoid: PHASE1_AVOID,
    heelLift: HEEL_LIFT_NOTE,
    race:
      race && race.kind === "race"
        ? `${race.title} (${race.date}): its build is paused while you rehab. Decide whether to run it once Phase 2 starts.`
        : null,
  });
}

const rating = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 10 ? v : undefined);

/** Saves today's ratings (or a given day's), merging with what's there. */
async function POST_(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const today = localDateKey(new Date());
  const day = typeof body?.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.day) ? body.day : today;
  if (day > today) return NextResponse.json({ error: "That date is in the future." }, { status: 422 });

  const update: Partial<RehabCheckin> & { day: string; updated_at: string } = { day, updated_at: new Date().toISOString() };
  for (const k of ["stiffness", "iso_pain", "next_morning_pain", "calf_raise_test", "shift_pain"] as const) {
    if (body && k in body) {
      if (body[k] === null) update[k] = null;
      else {
        const v = rating(body[k]);
        if (v === undefined) return NextResponse.json({ error: `${k} must be a whole number 0–10` }, { status: 400 });
        update[k] = v;
      }
    }
  }
  if (body && "walking_pain_free" in body) {
    if (body.walking_pain_free !== null && typeof body.walking_pain_free !== "boolean")
      return NextResponse.json({ error: "walking_pain_free must be true or false" }, { status: 400 });
    update.walking_pain_free = body.walking_pain_free as boolean | null;
  }
  const { error } = await supabaseAdmin().from("rehab_checkins").upsert(update, { onConflict: "day" });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

/**
 * Ends the programme (`{ active: false }`): from today the normal plan
 * returns. Never done by the app on its own — Phase 2 comes in between.
 */
async function PATCH_(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const state = await loadRehab();
  if (!state) return NextResponse.json({ error: "No rehab programme." }, { status: 404 });
  if (body?.active === false) {
    await saveRehab({ ...state, active: false, endedOn: localDateKey(shiftDays(new Date(), -1)) });
  } else if (body?.active === true) {
    await saveRehab({ ...state, active: true, endedOn: null });
  } else {
    return NextResponse.json({ error: "Send { active: true | false }." }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}

export const GET = withProfile(GET_);
export const POST = withProfile(POST_);
export const PATCH = withProfile(PATCH_);
