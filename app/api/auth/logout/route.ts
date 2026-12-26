import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { COOKIE, verifyToken } from "@/lib/deviceAuth";
import { withProfile } from "@/lib/profile";

export const runtime = "nodejs";

/** Signs this device out: its row is revoked and its cookie cleared. */
async function POST_(req: NextRequest) {
  const token = await verifyToken(req.cookies.get(COOKIE)?.value);
  if (token) {
    await supabaseAdmin().from("trusted_devices").update({ revoked_at: new Date().toISOString() }).eq("id", token.deviceId);
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(COOKIE);
  return res;
}

export const POST = withProfile(POST_);
