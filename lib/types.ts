export interface ExerciseSet {
  reps: number | null;
  weight: number | null;
  weight_unit: string | null;
  /** Timed holds (planks, carries): seconds held, per side when the exercise is done each side. */
  seconds?: number | null;
}

export interface Exercise {
  name: string;
  sets: ExerciseSet[];
}

export interface Workout {
  id: string;
  created_at: string;
  logged_at: string;
  raw_text: string;
  exercises: Exercise[];
  duration_minutes: number | null;
  notes: string | null;
  coaching_feedback: string | null;
  vs_last_time: string | null;
  adjustments: string[];
  type: string | null;
  muscle_groups: string[];
  intensity: string | null;
  calories_burned_est: number | null;
  summary: string | null;
  weekly_note: string | null;
  /** False for an entry that isn't training ("15 min of couch sitting"): kept in History, never counted. */
  counts_as_training?: boolean;
  not_training_reason?: string | null;
}

export const RUN_TYPES = ["Easy", "Long", "Tempo", "Marathon Pace", "Interval", "Race", "Other"] as const;
export type RunType = (typeof RUN_TYPES)[number];

export const FEEL_CHIPS = [
  { emoji: "🔥", label: "Great" },
  { emoji: "😊", label: "Good" },
  { emoji: "😐", label: "Okay" },
  { emoji: "😓", label: "Tough" },
  { emoji: "💀", label: "Rough" },
];

// ── Interval sessions ──────────────────────────────────────────────────
// Two ways to log the different paces run in one interval session:
// "quick" captures one pace per effort type; "detailed" captures each
// repeat set, so ladders and mixed sessions (4×800 then 4×400) survive.

export type IntervalMode = "quick" | "detailed";

export interface IntervalSegment {
  distance_miles: number | null;
  pace_seconds_per_mile: number | null;
}

export interface IntervalSet {
  reps: number | null;
  distance_value: number | null; // as entered, in distance_unit
  distance_unit: "m" | "mi";
  rep_seconds: number | null; // time per single rep
  recovery_seconds: number | null; // recovery between reps
}

export interface RunIntervals {
  mode: IntervalMode;
  warmup: IntervalSegment | null;
  cooldown: IntervalSegment | null;
  // quick mode only
  work_pace_seconds_per_mile: number | null;
  recovery_pace_seconds_per_mile: number | null;
  // detailed mode only
  sets: IntervalSet[];
}

export interface Run {
  id: string;
  created_at: string;
  logged_at: string;
  raw_text: string;
  distance_miles: number | null;
  duration_seconds: number | null;
  pace_seconds_per_mile: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  cadence_spm: number | null;
  elev_gain_ft: number | null;
  elev_loss_ft: number | null;
  calories: number | null;
  temp_f: number | null;
  humidity_pct: number | null;
  surface: string | null;
  run_type: string | null;
  notes: string | null;
  coaching_feedback: string | null;
  vs_last_time: string | null;
  adjustments: string[];
  feel: string | null;
  shoes: string | null;
  pace_note: string | null;
  summary: string | null;
  weekly_note: string | null;
  intervals: RunIntervals | null;
  /** Set when the run came from (or was matched to) a Garmin activity. */
  garmin_activity_id?: number | null;
  garmin_data?: Record<string, unknown> | null;
  /** 'pending' while a Garmin run awaits confirmation. */
  review_status?: string | null;
}

export interface MealItem {
  name: string;
  calories_est: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
}

export interface Meal {
  id: string;
  created_at: string;
  logged_at: string;
  raw_text: string;
  meal_type: string | null;
  calories: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  items: MealItem[];
  notes: string | null;
  coaching_feedback: string | null;
  summary: string | null;
}

export type FavoriteType = "workout" | "run" | "meal";

export interface Favorite {
  id: string;
  created_at: string;
  type: FavoriteType;
  name: string;
  raw_text: string;
  data: Record<string, unknown>;
  key: string | null;
  count: number;
  manual: boolean;
  updated_at: string;
}
