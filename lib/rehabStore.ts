import { supabaseAdmin } from "@/lib/supabase-admin";
import { REHAB_KEY, type RehabCheckin, type RehabState } from "@/lib/rehab";

/** The rehab programme, if one has ever been set (sync_state.rehab). */
export async function loadRehab(): Promise<RehabState | null> {
  const { data } = await supabaseAdmin().from("sync_state").select("value").eq("key", REHAB_KEY).maybeSingle();
  const v = (data?.value ?? null) as RehabState | null;
  return v && typeof v.startedOn === "string" ? v : null;
}

export async function saveRehab(state: RehabState): Promise<void> {
  const { error } = await supabaseAdmin()
    .from("sync_state")
    .upsert({ key: REHAB_KEY, value: state, updated_at: new Date().toISOString() }, { onConflict: "key" });
  if (error) throw new Error(error.message);
}

/** Every check-in from the programme's first day on. */
export async function loadRehabCheckins(since: string): Promise<RehabCheckin[]> {
  const { data } = await supabaseAdmin().from("rehab_checkins").select("*").gte("day", since).order("day");
  return ((data ?? []) as RehabCheckin[]).map((c) => ({
    day: String(c.day).slice(0, 10),
    stiffness: c.stiffness ?? null,
    iso_pain: c.iso_pain ?? null,
    next_morning_pain: c.next_morning_pain ?? null,
    walking_pain_free: c.walking_pain_free ?? null,
    calf_raise_test: c.calf_raise_test ?? null,
    shift_pain: c.shift_pain ?? null,
  }));
}
