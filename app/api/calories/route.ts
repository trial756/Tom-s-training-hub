import { NextRequest, NextResponse } from "next/server";
import { localDateKey } from "@/lib/format";
import { loadCalorieDay, saveBodyGoal } from "@/lib/caloriesStore";
import { withProfile } from "@/lib/profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Today's calorie target and what's been eaten (or ?day=). */
async function GET_(req: NextRequest) {
  const day = req.nextUrl.searchParams.get("day") ?? localDateKey(new Date());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return NextResponse.json({ error: "bad day" }, { status: 400 });
  return NextResponse.json(await loadCalorieDay(day));
}

/** Sets the goal weight. */
async function PUT_(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { goal_lb?: unknown } | null;
  const goal = Number(body?.goal_lb);
  if (!Number.isFinite(goal) || goal < 80 || goal > 400) return NextResponse.json({ error: "goal_lb must be 80–400" }, { status: 400 });
  await saveBodyGoal(Math.round(goal * 2) / 2);
  return NextResponse.json({ ok: true });
}

export const GET = withProfile(GET_);
export const PUT = withProfile(PUT_);
