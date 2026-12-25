import { NextRequest, NextResponse } from "next/server";
import { localDateKey } from "@/lib/format";
import { widgetSummary, type WidgetInputs } from "@/lib/widget";
import { widgetAuthError } from "@/lib/widgetStore";
import { GET as planGET } from "@/app/api/plan/route";
import { GET as readinessGET } from "@/app/api/readiness/route";
import { GET as waterGET } from "@/app/api/water/route";
import { GET as rehabGET } from "@/app/api/rehab/route";
import { GET as goalsGET } from "@/app/api/goals/route";
import { withProfile } from "@/lib/profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Reads one of the app's own routes; a part that fails is left out rather than failing the widget. */
async function part<T>(res: Promise<Response>): Promise<T | null> {
  try {
    const r = await res;
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return null;
  }
}

/** Today for the home-screen widget (lib/widget.ts). Same numbers as the Today tab. */
async function GET_(req: NextRequest) {
  const denied = await widgetAuthError(req, "read");
  if (denied) return denied;
  const at = (path: string) => new NextRequest(new URL(path, req.url));
  const [plan, readiness, water, rehab, goals] = await Promise.all([
    part<{ plan: WidgetInputs["plan"] }>(planGET(at("/api/plan"))),
    part<WidgetInputs["readiness"]>(readinessGET()),
    part<WidgetInputs["water"]>(waterGET(at("/api/water"))),
    part<WidgetInputs["rehab"]>(rehabGET()),
    part<{ nextRace: { title: string; date: string } | null }>(goalsGET(at("/api/goals"))),
  ]);
  const summary = widgetSummary({
    now: new Date(),
    today: localDateKey(new Date()),
    plan: plan?.plan ?? null,
    readiness,
    water,
    rehab,
    goal: goals?.nextRace ?? null,
  });
  return NextResponse.json(summary, { headers: { "Cache-Control": "no-store" } });
}

export const GET = withProfile(GET_);
