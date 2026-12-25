import { NextRequest, NextResponse } from "next/server";
import { FUTURE_DATE_ERROR, futureDated } from "@/lib/logDate";
import { existingByClientId, isDuplicate, readClientId } from "@/lib/clientId";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { generateRunCoaching } from "@/lib/anthropic";
import { buildRunHistoryContext, composeRunSummary, normalizeRunBody } from "@/lib/runInput";
import { unusualRun } from "@/lib/runSanity";
import { shiftDays, startOfLocalDay } from "@/lib/format";
import { withProfile } from "@/lib/profile";

export const runtime = "nodejs";

async function GET_(req: NextRequest) {
  const limit = Number(req.nextUrl.searchParams.get("limit") ?? 50);
  const { data, error } = await supabaseAdmin()
    .from("runs")
    .select("*")
    .order("logged_at", { ascending: false })
    .limit(limit);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json({ runs: data });
}

async function POST_(req: NextRequest) {
  try {
    const body = await req.json();
    const clientId = readClientId(body);
    const already = await existingByClientId("runs", clientId);
    if (already) return NextResponse.json({ run: already }, { status: 200 });

    if (futureDated(body.logged_at)) return NextResponse.json({ error: FUTURE_DATE_ERROR }, { status: 422 });
    const { structured, shoes } = normalizeRunBody(body);
    // A typo ("40" for 4.0) would skew the week's plan; the form asks first.
    const unusual = body.confirm_unusual ? null : unusualRun(structured);
    if (unusual) return NextResponse.json({ error: unusual, unusual: true }, { status: 422 });

    // The same run entered twice (a second tap, or typed in again after
    // Garmin brought it in): same day, same distance, same time to the second.
    // The outbox's client_id only catches a retry of the same submission.
    if (structured.distance_miles && structured.duration_seconds) {
      const at = new Date(typeof body.logged_at === "string" ? body.logged_at : Date.now());
      const { data: same } = await supabaseAdmin()
        .from("runs")
        .select("*")
        .gte("logged_at", startOfLocalDay(at).toISOString())
        .lt("logged_at", shiftDays(at, 1).toISOString())
        .eq("distance_miles", structured.distance_miles)
        .eq("duration_seconds", structured.duration_seconds)
        .limit(1);
      if (same?.length) return NextResponse.json({ run: same[0], duplicate: true }, { status: 200 });
    }

    const historyContext = await buildRunHistoryContext();
    const coaching = await generateRunCoaching(structured, historyContext);

    const { data, error } = await supabaseAdmin()
      .from("runs")
      .insert({
        raw_text: composeRunSummary(structured),
        client_id: clientId,
        distance_miles: structured.distance_miles,
        duration_seconds: structured.duration_seconds,
        pace_seconds_per_mile: structured.pace_seconds_per_mile,
        avg_hr: structured.avg_hr,
        max_hr: structured.max_hr,
        cadence_spm: structured.cadence_spm,
        elev_gain_ft: structured.elev_gain_ft,
        elev_loss_ft: structured.elev_loss_ft,
        calories: coaching.calories,
        temp_f: structured.temp_f,
        humidity_pct: structured.humidity_pct,
        surface: structured.surface,
        run_type: structured.run_type,
        notes: structured.notes,
        feel: structured.feel,
        intervals: structured.intervals,
        shoes,
        coaching_feedback: coaching.coaching_feedback,
        vs_last_time: coaching.vs_last_time,
        adjustments: coaching.adjustments,
        pace_note: coaching.pace_note,
        summary: coaching.summary,
        weekly_note: coaching.weekly_note,
        logged_at: body.logged_at ?? new Date().toISOString(),
      })
      .select()
      .single();

    if (isDuplicate(error)) return NextResponse.json({ run: await existingByClientId("runs", clientId) }, { status: 200 });
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ run: data }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export const GET = withProfile(GET_);
export const POST = withProfile(POST_);
