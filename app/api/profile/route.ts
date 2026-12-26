import { NextRequest, NextResponse } from "next/server";
import { realClient } from "@/lib/supabase-admin";
import { PROFILE_COOKIE, withProfile } from "@/lib/profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Switches this device between Tom's data and the demo profile (lib/profile.ts).
 * { profile: "demo", reset?: "copy" | "empty" } opens the demo, first rebuilt as
 * a copy of the real data or empty; { profile: "real" } goes back. The cookie
 * isn't secret: it only picks which tables a signed-in device sees.
 */
async function POST_(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { profile?: string; reset?: string } | null;
  const profile = body?.profile;
  if (profile !== "demo" && profile !== "real") return NextResponse.json({ error: "profile must be demo or real" }, { status: 400 });
  if (profile === "demo" && body?.reset != null) {
    if (body.reset !== "copy" && body.reset !== "empty") return NextResponse.json({ error: "reset must be copy or empty" }, { status: 400 });
    const { error } = await realClient().rpc("demo_reset", { mode: body.reset });
    if (error) return NextResponse.json({ error: `Couldn't reset the demo: ${error.message}` }, { status: 500 });
  }
  const res = NextResponse.json({ profile });
  if (profile === "demo") res.cookies.set(PROFILE_COOKIE, "demo", { secure: true, sameSite: "lax", path: "/", maxAge: 400 * 86400 });
  else res.cookies.delete(PROFILE_COOKIE);
  return res;
}

export const POST = withProfile(POST_);
