import { NextResponse, type NextRequest } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { bearerKey, hashWidgetKey, type WidgetScope } from "@/lib/widget";

/**
 * Checks a widget request's key: known, not cancelled, and allowed `scope`.
 * Returns an error response to send back, or null when the key is good.
 */
export async function widgetAuthError(req: NextRequest, scope: WidgetScope): Promise<NextResponse | null> {
  const key = bearerKey(req.headers.get("authorization"));
  if (!key) return NextResponse.json({ error: "No widget key." }, { status: 401 });
  const db = supabaseAdmin();
  const { data, error } = await db
    .from("widget_tokens")
    .select("id, scopes, revoked_at")
    .eq("token_hash", await hashWidgetKey(key))
    .maybeSingle();
  if (error) return NextResponse.json({ error: "Couldn't check the key." }, { status: 503 });
  if (!data || data.revoked_at) return NextResponse.json({ error: "This widget was disconnected. Connect it again from the app." }, { status: 401 });
  if (!(data.scopes as string[]).includes(scope)) return NextResponse.json({ error: "Not allowed." }, { status: 403 });
  await db.from("widget_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", data.id);
  return null;
}
