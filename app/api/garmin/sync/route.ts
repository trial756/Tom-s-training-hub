import { NextRequest, NextResponse } from "next/server";
import { GarminError } from "@/lib/garmin";
import { syncGarmin } from "@/lib/garminSync";
import { currentProfile, withProfile } from "@/lib/profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A backfill chunk plus coaching for a fresh run can take a while.
export const maxDuration = 60;

async function handle(force: boolean) {
  // The demo never pulls in the watch: real runs belong to the real log.
  if (currentProfile() === "demo") return NextResponse.json({ ok: true, demo: true, imported: 0, merged: 0, linked: 0, backfillDone: true });
  try {
    return NextResponse.json(await syncGarmin({ force }));
  } catch (err) {
    const e = err instanceof GarminError ? err : null;
    return NextResponse.json({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      code: e?.code ?? "unexpected",
      status: e?.status ?? null,
      imported: 0,
      merged: 0,
      linked: 0,
      backfillDone: true,
    });
  }
}

/** The app calls this when it opens; throttled server-side to every 10 minutes. */
async function POST_(req: NextRequest) {
  return handle(req.nextUrl.searchParams.get("force") === "1");
}

/** Vercel's daily cron, as a backstop for days the app isn't opened. */
async function GET_() {
  return handle(false);
}

export const POST = withProfile(POST_);
export const GET = withProfile(GET_);
