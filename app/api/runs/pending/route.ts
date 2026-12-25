import { NextResponse } from "next/server";
import { pendingRuns } from "@/lib/runReview";
import { withProfile } from "@/lib/profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Garmin runs awaiting confirmation, newest first, with what the plan had that day. */
async function GET_() {
  try {
    return NextResponse.json({ pending: await pendingRuns() });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Unknown error", pending: [] }, { status: 500 });
  }
}

export const GET = withProfile(GET_);
