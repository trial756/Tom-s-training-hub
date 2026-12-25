import { NextRequest, NextResponse } from "next/server";
import { widgetAuthError } from "@/lib/widgetStore";
import { POST as waterPOST } from "@/app/api/water/route";
import { withProfile } from "@/lib/profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * One drink from the widget: `{ oz, client_id }`, as the Water card sends it,
 * so a retried tap with the same client_id is counted once.
 */
async function POST_(req: NextRequest) {
  const denied = await widgetAuthError(req, "water");
  if (denied) return denied;
  const body = await req.text();
  return waterPOST(new NextRequest(new URL("/api/water", req.url), { method: "POST", body, headers: { "Content-Type": "application/json" } }));
}

export const POST = withProfile(POST_);
