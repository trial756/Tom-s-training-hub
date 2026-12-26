import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { WIDGET_SCOPES, hashWidgetKey, newWidgetKey, pairingLink } from "@/lib/widget";
import { withProfile } from "@/lib/profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Signed-in devices only (the middleware): make, list and cancel widget keys.

async function GET_() {
  const { data, error } = await supabaseAdmin()
    .from("widget_tokens")
    .select("id, name, scopes, created_at, last_used_at")
    .is("revoked_at", null)
    .order("created_at", { ascending: false });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ keys: data ?? [] });
}

/** A new key for the app on this phone. The key is in the answer once and never again. */
async function POST_(req: NextRequest) {
  const key = newWidgetKey();
  const { data, error } = await supabaseAdmin()
    .from("widget_tokens")
    .insert({ name: "Android widget", token_hash: await hashWidgetKey(key), scopes: WIDGET_SCOPES, created_at: new Date().toISOString() })
    .select("id")
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const origin = req.nextUrl.origin;
  return NextResponse.json({ id: data.id, link: pairingLink(key, `${origin}/widget-pair?missing=1`) }, { status: 201 });
}

/** Disconnects a widget (`?id=`) at once: its next refresh is refused. */
async function DELETE_(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "Which widget?" }, { status: 400 });
  const { error } = await supabaseAdmin().from("widget_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}

export const GET = withProfile(GET_);
export const POST = withProfile(POST_);
export const DELETE = withProfile(DELETE_);
