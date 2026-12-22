import { coachingFrameFor } from "@/lib/coachingFrame";
import { EXERCISE_ALIASES, canonicalExerciseName } from "@/lib/exerciseNames";
import { loadGoals } from "@/lib/goalsStore";
import { loadRehab } from "@/lib/rehabStore";
import { rehabCoachingNote } from "@/lib/rehab";
import Anthropic from "@anthropic-ai/sdk";
import { APP_TIMEZONE, formatDuration, formatPace, localDateKey } from "@/lib/format";

const localDateKeyNow = () => localDateKey(new Date());
import { describeIntervals } from "@/lib/intervals";
import { MUSCLE_REGIONS } from "@/lib/muscles";
import { STRENGTH_PRINCIPLES } from "@/lib/planner/strength";
import type { PlannerContext } from "@/lib/planner/types";
import type { RunIntervals } from "@/lib/types";

const MODEL = "claude-sonnet-4-6";

let cachedClient: Anthropic | null = null;

function client() {
  if (cachedClient) return cachedClient;
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error("Missing ANTHROPIC_API_KEY environment variable.");
  }
  cachedClient = new Anthropic({ apiKey });
  return cachedClient;
}

/**
 * Runs a natural-language entry through Claude, forcing a single tool call
 * so the response is always valid JSON matching `inputSchema` — this is more
 * broadly compatible across model versions than output_config.format.
 */
async function parseWithTool<T>(opts: {
  system: string;
  userText: string;
  toolName: string;
  toolDescription: string;
  inputSchema: Record<string, unknown>;
  /** A photo to read alongside the text (meal photos). */
  image?: { mediaType: "image/jpeg" | "image/png" | "image/webp"; data: string };
}): Promise<T> {
  // The screen tests (e2e/) stand in for the model with canned answers.
  const fake = (globalThis as { __TTH_SIM_AI__?: (tool: string, text: string) => unknown }).__TTH_SIM_AI__;
  if (fake) return fake(opts.toolName, opts.userText) as T;
  const response = await client().messages.create({
    model: MODEL,
    // Generous on purpose: a week plan with exercises, loads and rationale
    // outgrew the old 2000 and came back cut off. Only tokens produced are billed.
    max_tokens: 16000,
    system: opts.system,
    tools: [
      {
        name: opts.toolName,
        description: opts.toolDescription,
        input_schema: opts.inputSchema as Anthropic.Tool.InputSchema,
      },
    ],
    tool_choice: { type: "tool", name: opts.toolName },
    messages: [
      {
        role: "user",
        content: opts.image
          ? [
              { type: "image", source: { type: "base64", media_type: opts.image.mediaType, data: opts.image.data } },
              { type: "text", text: opts.userText },
            ]
          : opts.userText,
      },
    ],
  });

  const toolUse = response.content.find(
    (block): block is Anthropic.ToolUseBlock => block.type === "tool_use"
  );

  // A response cut off at the token limit can still carry a tool call whose
  // input is only partly there — week 19 saved its headline and lost every
  // session that way. Never treat a truncated call as an answer.
  if (response.stop_reason === "max_tokens") {
    throw new Error("Claude's response was cut off before it finished. Try again.");
  }

  if (!toolUse) {
    throw new Error("Claude did not return a structured tool call.");
  }

  return toolUse.input as T;
}

// ── Shared context ──────────────────────────────────────────────────────

/**
 * Included in every coaching prompt so Claude knows where "today" falls in
 * the Sunday–Saturday training week — without this, late-week logs (Fri/Sat)
 * generated advice implying days that don't exist (e.g. "add 2 more runs
 * this week"). Resolved in APP_TIMEZONE, not the server's own zone: on
 * Vercel (UTC) the machine's local getters report tomorrow from 7pm Central,
 * so a Saturday-evening log was told it was Sunday. Explicitly framed as
 * background context rather than something to restate, so responses don't
 * open with "Since it's Tuesday..." every time.
 */
function todayContext(): string {
  const now = new Date();
  const weekday = now.toLocaleDateString("en-US", { timeZone: APP_TIMEZONE, weekday: "long" });
  const dateStr = now.toLocaleDateString("en-US", { timeZone: APP_TIMEZONE, month: "long", day: "numeric", year: "numeric" });
  return (
    `Background context for your own reasoning only, not something to state back: today is ${weekday}, ${dateStr}. ` +
    `Training weeks run Sunday through Saturday. Use this to reason correctly about "this week" vs "next week" — ` +
    `e.g. if today is Friday or Saturday, don't suggest adding more sessions "this week" when only a day or two ` +
    `remain; frame forward-looking suggestions as next week instead. You don't need to mention today's date or the ` +
    `day of the week in your response unless it's actually relevant to the feedback — stay naturally conversational.`
  );
}

// ── Workouts ────────────────────────────────────────────────────────────

export const MUSCLE_GROUPS = [
  "Chest",
  "Back",
  "Legs",
  "Shoulders",
  "Arms",
  "Core",
  "Full Body",
  "Cardio",
  "Mobility",
  "Other",
] as const;

export interface ParsedWorkout {
  exercises: {
    name: string;
    sets: { reps: number | null; weight: number | null; weight_unit: string | null }[];
    primary_muscles: string[];
    secondary_muscles: string[];
  }[];
  duration_minutes: number | null;
  notes: string;
  coaching_feedback: string;
  vs_last_time: string | null;
  adjustments: string[];
  type: string;
  muscle_groups: string[];
  intensity: string;
  calories_burned_est: number | null;
  summary: string;
  weekly_note: string | null;
  /** False for an entry that isn't training (Tom, Dec 2026: "15 min of couch sitting"). Saved, never counted. */
  counts_as_training?: boolean;
  not_training_reason?: string | null;
}

// Shared by the workout and run coaching schemas — the "Vs Last Time" and
// "Adjustments" sections of the 3-part coaching format.
const vsLastTimeProperty = {
  type: ["string", "null"],
  description:
    "A comparison to the most relevant prior entry from the history provided, citing specific numbers from both " +
    "(e.g. weight/reps, or pace/distance) and a concrete conclusion — improved, consistent, or regressed, and why. " +
    "Null if nothing comparable exists in the provided history (e.g. this is the first entry of its kind).",
};

const adjustmentsProperty = {
  type: "array",
  items: { type: "string" },
  description:
    "2-4 concrete, specific, actionable suggestions for next time — target weights/reps/pace, rest periods, " +
    "substitutions. Each one a single self-contained sentence. Empty array if there's nothing specific to adjust.",
};

const workoutSchema = {
  type: "object",
  properties: {
    exercises: {
      type: "array",
      description: "Every exercise mentioned, in the order performed.",
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description:
              "Exercise name in canonical Title Case, singular (e.g. 'Incline Barbell Bench Press', " +
              "'EZ-Bar Skull Crusher'). If the same movement appears in the workout history provided, reuse that " +
              "exact spelling — consistent names are what let progress on a lift be tracked over time.",
          },
          sets: {
            type: "array",
            items: {
              type: "object",
              properties: {
                reps: { type: ["integer", "null"] },
                weight: { type: ["number", "null"] },
                weight_unit: { type: ["string", "null"], description: "'lb' or 'kg', null if bodyweight." },
              },
              required: ["reps", "weight", "weight_unit"],
              additionalProperties: false,
            },
          },
          primary_muscles: {
            type: "array",
            items: { type: "string", enum: [...MUSCLE_REGIONS] },
            description:
              "The muscle regions this movement directly targets — usually 1-2. A barbell bench press is " +
              "['chest']; a bent over row is ['lats','mid_back'].",
          },
          secondary_muscles: {
            type: "array",
            items: { type: "string", enum: [...MUSCLE_REGIONS] },
            description:
              "Regions meaningfully assisting but not the target — e.g. ['front_delts','triceps'] on a bench " +
              "press. Empty array for isolation movements that have none.",
          },
        },
        required: ["name", "sets", "primary_muscles", "secondary_muscles"],
        additionalProperties: false,
      },
    },
    duration_minutes: { type: ["integer", "null"], description: "Total workout duration if mentioned or inferable." },
    notes: { type: "string", description: "Anything noteworthy that isn't a coaching comment: soreness, PRs, how it felt." },
    type: {
      type: "string",
      enum: ["strength", "cardio", "flexibility", "hiit", "run", "other"],
      description: "The overall category of the workout.",
    },
    muscle_groups: {
      type: "array",
      items: { type: "string", enum: [...MUSCLE_GROUPS] },
      description: "Every muscle group meaningfully worked, e.g. ['Chest', 'Arms']. Use ['Cardio'] for pure cardio, ['Mobility'] for yoga/stretching.",
    },
    intensity: {
      type: "string",
      enum: ["low", "moderate", "high"],
      description: "Overall session intensity based on volume, weight, and effort described.",
    },
    calories_burned_est: { type: ["integer", "null"], description: "Estimated calories burned, based on type/duration/intensity." },
    summary: { type: "string", description: "A short one-line summary for list views, e.g. 'Chest & Triceps — 5 exercises, 42 min'." },
    counts_as_training: {
      type: "boolean",
      description:
        "False when the entry isn't training at all — sitting, lying down, driving, sleeping, eating, screen time, a " +
        "joke or nonsense. True for any real exercise, sport, mobility, stretching, yoga, a deliberate walk, hike or " +
        "physical labour (yard work, moving furniture). When unsure, true.",
    },
    not_training_reason: {
      type: ["string", "null"],
      description: "When counts_as_training is false: one short, light sentence saying why it won't count. Else null.",
    },
    coaching_feedback: {
      type: "string",
      description:
        "2-4 sentences of specific, encouraging coaching feedback on THIS workout in isolation: volume, intensity, " +
        "technique/weight-progression signals, and one concrete observation. Do not compare to prior workouts here " +
        "— that belongs in vs_last_time.",
    },
    vs_last_time: vsLastTimeProperty,
    adjustments: adjustmentsProperty,
    weekly_note: {
      type: ["string", "null"],
      description:
        "One sentence noting a pattern for the current training week (Sunday–Saturday) if the dated history " +
        "supports one — consistency, frequency, or a muscle group being under/over-trained. Null if there's not " +
        "enough history yet to say anything meaningful.",
    },
  },
  required: [
    "exercises",
    "duration_minutes",
    "notes",
    "type",
    "muscle_groups",
    "intensity",
    "calories_burned_est",
    "summary",
    "counts_as_training",
    "not_training_reason",
    "coaching_feedback",
    "vs_last_time",
    "adjustments",
    "weekly_note",
  ],
  additionalProperties: false,
};

export async function parseWorkoutEntry(text: string, historyContext: string, planContext = ""): Promise<ParsedWorkout> {
  const rehab = rehabCoachingNote(await loadRehab().catch(() => null), localDateKeyNow());
  const parsed = await parseWithTool<ParsedWorkout>({
    system:
      "You are a strength-training coach parsing a natural-language workout log into structured data. " +
      (rehab ? `${rehab}\n\n` : "") +
      "Extract every exercise, set, rep count, and weight mentioned. If units are ambiguous, assume lb. " +
      "If a value isn't mentioned, use null rather than guessing. Classify the workout's type, the muscle groups " +
      "it hits, its overall intensity, and estimate calories burned. Then give brief, specific coaching feedback.\n\n" +
      "You'll also be given up to the athlete's last 10 workouts (most recent first, each tagged with muscle " +
      "groups). To build the 'vs last time' comparison, find the most recent one that shares at least one muscle " +
      "group with today's workout — prefer a match on the same specific exercise if one exists among those, " +
      "otherwise use the best muscle-group match. Name the specific exercise you're comparing, cite specific " +
      "numbers (weight/reps/volume) from both sessions, state how many days ago that prior session was, and give a " +
      "clear conclusion (improved, consistent, or regressed). If nothing in the history shares a muscle group, " +
      "vs_last_time is null.\n\n" +
      "Name each exercise the way the athlete has logged it before, so its history stays in one place. These are " +
      `the standard names for lifts that have been logged under several: ${Object.keys(EXERCISE_ALIASES).join("; ")}. ` +
      "Use one of them when it's the same movement and equipment; keep a different grip, implement or one-arm " +
      "version as its own name. A pec dec used for the shoulders (\"pec dec deltoid/delt flys\", reverse pec dec) is " +
      "Rear Delt Fly, never Pec Dec Fly (that's the chest version); cable flys are their own lift, not Pec Dec Fly.\n\n" +
      "Some entries aren't training at all (\"15 min of couch sitting\", \"drove to work\", a joke). Set counts_as_training " +
      "false for those: no exercises, no muscle groups, type other, intensity low, calories null, and keep the coaching to " +
      "one friendly line. It's saved but never counts toward the plan, stats or targets.\n\n" +
      todayContext(),
    userText:
      `New workout entry to parse:\n"${text}"\n\n` +
      `Recent workout history for comparison (most recent first):\n${historyContext || "No prior workouts logged yet."}` +
      (planContext
        ? `\n\n${planContext}\n\nJudge the session against this prescription. An exercise prescribed with no load was ` +
          `done as intended at bodyweight: don't flag the missing weight or ask for load next time unless you say the plan ` +
          `should add it and why. Times like "30s" are seconds held, not reps.`
        : ""),
    toolName: "record_workout",
    toolDescription: "Records a structured, parsed weightlifting/strength workout with 3-part coaching feedback.",
    inputSchema: workoutSchema,
  });
  // Known aliases are saved under the lift's standard name, whatever the model wrote.
  return { ...parsed, exercises: (parsed.exercises ?? []).map((ex) => ({ ...ex, name: canonicalExerciseName(ex.name) })) };
}

// ── Runs ────────────────────────────────────────────────────────────────
// Runs are logged through a structured form (run type + explicit fields), not
// free text, so there's nothing to extract — Claude's only job here is to
// generate coaching feedback (and, optionally, estimate calories when the
// athlete didn't provide any) grounded in the exact numbers submitted.

export interface StructuredRunInput {
  run_type: string;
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
  notes: string | null;
  feel: string | null;
  intervals: RunIntervals | null;
}

export interface RunCoachingResult {
  coaching_feedback: string;
  calories: number | null;
  vs_last_time: string | null;
  adjustments: string[];
  pace_note: string | null;
  summary: string;
  weekly_note: string | null;
}

const runCoachingSchema = {
  type: "object",
  properties: {
    coaching_feedback: {
      type: "string",
      description:
        "2-4 sentences of specific, encouraging coaching feedback on THIS run in isolation, relative to what the " +
        "athlete is training for (stated in the system prompt) — pace discipline and effort relative to " +
        "conditions/terrain/elevation. Do not compare to prior runs here — that belongs in vs_last_time.",
    },
    estimated_calories: {
      type: ["integer", "null"],
      description:
        "Only populate if the athlete did not already provide a calorie count — estimate from distance, pace, " +
        "and typical running energy expenditure. If a calorie count was already provided, return null here.",
    },
    pace_note: {
      type: ["string", "null"],
      description:
        "One sentence assessing today's average pace the way the system prompt says to judge pace this week, " +
        "appropriate to the run type — e.g. easy/long runs are slower than any goal pace by design, that's correct " +
        "pacing, not a problem; tempo/marathon-pace/interval runs are judged against their own target zones. If an " +
        "interval breakdown is provided, judge the work/rep paces rather than the session average (which is " +
        "blended with recovery and warmup and means little on its own). Null if no pace was recorded.",
    },
    summary: { type: "string", description: "A short one-line summary for list views, e.g. '5mi Tempo, 7:00/mi avg'." },
    vs_last_time: vsLastTimeProperty,
    adjustments: adjustmentsProperty,
    weekly_note: {
      type: ["string", "null"],
      description:
        "One sentence noting a pattern for the current training week (Sunday–Saturday) if the dated history " +
        "supports one — mileage pace, run-type mix, or consistency. Null if there's not enough history yet.",
    },
  },
  required: ["coaching_feedback", "estimated_calories", "pace_note", "summary", "vs_last_time", "adjustments", "weekly_note"],
  additionalProperties: false,
};

function describeRun(run: StructuredRunInput): string {
  const parts: string[] = [`Run type: ${run.run_type}`];
  if (run.distance_miles != null) parts.push(`Distance: ${run.distance_miles} mi`);
  if (run.duration_seconds != null) parts.push(`Duration: ${formatDuration(run.duration_seconds)}`);
  if (run.pace_seconds_per_mile != null) parts.push(`Avg pace: ${formatPace(run.pace_seconds_per_mile)}`);
  if (run.avg_hr != null) parts.push(`Avg HR: ${run.avg_hr} bpm`);
  if (run.max_hr != null) parts.push(`Max HR: ${run.max_hr} bpm`);
  if (run.cadence_spm != null) parts.push(`Cadence: ${run.cadence_spm} spm`);
  if (run.elev_gain_ft != null) parts.push(`Elevation gain: ${run.elev_gain_ft} ft`);
  if (run.elev_loss_ft != null) parts.push(`Elevation loss: ${run.elev_loss_ft} ft`);
  if (run.calories != null) parts.push(`Calories: ${run.calories}`);
  if (run.temp_f != null) parts.push(`Temp: ${run.temp_f}°F`);
  if (run.humidity_pct != null) parts.push(`Humidity: ${run.humidity_pct}%`);
  if (run.surface) parts.push(`Surface: ${run.surface}`);
  if (run.feel) parts.push(`Feel: ${run.feel}`);
  const intervalDetail = describeIntervals(run.intervals);
  if (intervalDetail) parts.push(`Interval breakdown: ${intervalDetail}`);
  if (run.notes) parts.push(`Notes: ${run.notes}`);
  return parts.join("\n");
}

/**
 * `planNote` describes what the plan had for that day. When the athlete logged
 * a different run type, the coaching follows what they chose.
 */
export async function generateRunCoaching(
  run: StructuredRunInput,
  historyContext: string,
  planNote?: string | null
): Promise<RunCoachingResult> {
  const frame = coachingFrameFor(await loadGoals(), new Date(), await loadRehab().catch(() => null));
  const result = await parseWithTool<{
    coaching_feedback: string;
    estimated_calories: number | null;
    pace_note: string | null;
    summary: string;
    vs_last_time: string | null;
    adjustments: string[];
    weekly_note: string | null;
  }>({
    system:
      `${frame.intro} ${frame.pace}\n\n` +
      "The athlete logged a run using precise structured fields from their watch/app — everything below is already " +
      "extracted, there is nothing left to parse. Give brief, specific coaching feedback grounded in the exact " +
      "numbers provided, and a note on pace as described above. You'll also be given a list of the " +
      "athlete's recent past runs (most recent first) — use it to find the most relevant prior run (same run type " +
      "is the strongest match) and write a 'vs last time' comparison grounded in specific numbers from both, plus " +
      "concrete adjustments for next time.\n\n" +
      "If an interval breakdown is present, coach the session on its own terms: comment on rep pace consistency " +
      "across the sets, whether the recovery was proportionate to the work, and how the work pace sits relative " +
      "to the athlete's threshold (and goal pace, when there is one). Not every field is filled in on every run — work with " +
      "what's provided and never ask for or complain about missing data.\n\n" +
      "You may be told what the training plan had for that day. The run type the athlete logged is what they " +
      "actually did: coach that run on its own terms — an easy run judged as an easy run, not as a failed tempo. " +
      "If it differs from the plan, say so in one plain sentence (no scolding) and what it means for the rest of " +
      "the week — a skipped key session moves to a later day. If it matches the plan, judge it against the " +
      "plan's target.\n\n" + todayContext(),
    userText:
      `Today's run:\n${describeRun(run)}\n\n` +
      (planNote ? `Training plan for this day: ${planNote}\n\n` : "") +
      `Recent run history for comparison (most recent first):\n${historyContext || "No prior runs logged yet."}`,
    toolName: "record_run_coaching",
    toolDescription: "Records 3-part coaching feedback (and an optional calorie estimate) for an already-structured run.",
    inputSchema: runCoachingSchema,
  });
  return {
    coaching_feedback: result.coaching_feedback,
    calories: run.calories ?? result.estimated_calories ?? null,
    pace_note: result.pace_note,
    summary: result.summary,
    vs_last_time: result.vs_last_time,
    adjustments: result.adjustments,
    weekly_note: result.weekly_note,
  };
}

// ── Meals ───────────────────────────────────────────────────────────────

export interface ParsedMealItem {
  name: string;
  calories_est: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
}

export interface ParsedMeal {
  meal_type: string;
  calories: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  items: ParsedMealItem[];
  notes: string;
  coaching_feedback: string;
  summary: string;
}

const mealSchema = {
  type: "object",
  properties: {
    meal_type: {
      type: "string",
      enum: ["breakfast", "lunch", "dinner", "snack"],
    },
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: "Short, normalized name for the food item." },
          calories_est: { type: ["integer", "null"] },
          protein_g: { type: ["number", "null"] },
          carbs_g: { type: ["number", "null"] },
          fat_g: { type: ["number", "null"] },
        },
        required: ["name", "calories_est", "protein_g", "carbs_g", "fat_g"],
        additionalProperties: false,
      },
      description:
        "Each distinct food item mentioned, with its own estimated macros for the WHOLE amount eaten of it — " +
        "'4 cookies' is one item 'Cookies (x4)' carrying all four cookies' macros, 'half a biscuit' is one item " +
        "with half the macros. Use reasonable estimates for typical portions when amounts aren't given.",
    },
    calories: { type: ["integer", "null"], description: "Total calories — should equal roughly the sum of the items' calories_est." },
    protein_g: { type: ["number", "null"], description: "Total protein — should equal roughly the sum of the items' protein_g." },
    carbs_g: { type: ["number", "null"], description: "Total carbs — should equal roughly the sum of the items' carbs_g." },
    fat_g: { type: ["number", "null"], description: "Total fat — should equal roughly the sum of the items' fat_g." },
    summary: { type: "string", description: "A short one-line summary for list views, e.g. '3 eggs, oatmeal, coffee'." },
    notes: { type: "string" },
    coaching_feedback: {
      type: "string",
      description:
        "2-3 sentences on the day's nutrition as a whole, using the day so far and the calorie target. " +
        "If the day is over its calorie target with this meal, or this meal plus what he usually eats later puts it " +
        "over: give a firm, reasoned warning — the numbers (eaten, target, how far over or projected over) and why it " +
        "matters (his goal of about 155 lb while keeping muscle, or fuelling the race in race season) — then ONE " +
        "concrete fix for the rest of the day built from foods in his own log (a named swap or portion, with its " +
        "calories and protein). Never write vague lines like 'you're almost at your limit', 'be mindful' or 'watch " +
        "your intake'. If he's comfortably under, say so in a clause and, if protein is short, name a lean food from " +
        "his log to close it. A little wit is welcome; no shaming and no words about his body. Never suggest adding a " +
        "food already eaten today. Mention training only when it matters for this meal (fuel before a long or hard " +
        "session, recovery after one).",
    },
  },
  required: ["meal_type", "items", "calories", "protein_g", "carbs_g", "fat_g", "summary", "notes", "coaching_feedback"],
  additionalProperties: false,
};

export async function parseMealEntry(
  text: string,
  image?: { mediaType: "image/jpeg" | "image/png" | "image/webp"; data: string },
  dayContext = ""
): Promise<ParsedMeal> {
  const photoRules = image
    ? " A photo of the meal is attached. Identify each food you can see and estimate its portion from the plate, " +
      "utensils and packaging for scale; read any nutrition label or menu that's in frame. The athlete's text, if " +
      "any, wins over the photo (portion sizes, hidden ingredients like oil or dressing, what was actually eaten). " +
      "If part of the plate is ambiguous, pick the most likely food and say so briefly in notes. If the photo shows " +
      "no food at all, return a single item named 'Unrecognized photo' with null macros and say so in notes."
    : "";
  return parseWithTool<ParsedMeal>({
    system:
      "You are a sports nutritionist parsing a meal log into structured data for an athlete who runs and lifts. " +
      "Break the meal into individual food items and estimate calories/macros per item — use reasonable " +
      "nutritional estimates for common foods and typical portion sizes when exact amounts aren't given — then " +
      "roll those up into meal totals. Then give brief feedback on the day's nutrition as a whole: you're given " +
      "what was already eaten today and the day's training, so treat this meal as one part of the day (two small " +
      "items an hour apart are one breakfast), and don't judge it alone or as run fuel by default.\n\n" +
      "You may be given the athlete's food library (foods he has corrected, with his numbers for the amount he " +
      "eats) and past corrections. When an item is the same food as a library entry — same product, or his usual " +
      "way of making it — use the library's numbers, scaled if the portion differs, and use its name. Learn from the " +
      "corrections: don't repeat a mistake listed there (e.g. a sliced bagel's two halves are one bagel). Mention in " +
      "notes when a library entry was used." +
      photoRules +
      "\n\n" +
      todayContext(),
    userText:
      (image ? (text.trim() ? `Athlete's note: ${text}` : "Log the meal in this photo.") : `Meal: ${text}`) +
      (dayContext ? `\n\nThe day around this meal:\n${dayContext}` : ""),
    image,
    toolName: "record_meal",
    toolDescription: "Records a structured, parsed meal with itemized macros and coaching feedback.",
    inputSchema: mealSchema,
  });
}

// ── Periodic summary ───────────────────────────────────────────────────

export interface TrainingSummary {
  headline: string;
  summary: string;
  wins: string[];
  watchouts: string[];
  next_week_focus: string;
}

const summarySchema = {
  type: "object",
  properties: {
    headline: { type: "string", description: "A punchy 4-8 word headline capturing the period's overall theme." },
    summary: { type: "string", description: "3-4 sentence narrative summary of the period's training, running, and fueling." },
    wins: {
      type: "array",
      items: { type: "string" },
      description: "2-4 specific, concrete wins from the period, grounded in the actual data provided.",
    },
    watchouts: {
      type: "array",
      items: { type: "string" },
      description:
        "1-3 specific things to watch out for or improve — supportive, not alarmist. Empty array if genuinely " +
        "nothing stands out.",
    },
    next_week_focus: { type: "string", description: "1-2 sentences on what to prioritize going into the next training week." },
  },
  required: ["headline", "summary", "wins", "watchouts", "next_week_focus"],
  additionalProperties: false,
};

export async function summarizeTraining(input: {
  rangeLabel: string;
  workoutsSummary: string;
  runsSummary: string;
  mealsSummary: string;
  totalDaysInRange: number;
  daysWithMealsLogged: number;
}): Promise<TrainingSummary> {
  const coveragePct =
    input.totalDaysInRange > 0 ? Math.round((input.daysWithMealsLogged / input.totalDaysInRange) * 100) : 0;
  const coverageNote =
    coveragePct < 50
      ? `Meal logging coverage this period is low (${input.daysWithMealsLogged}/${input.totalDaysInRange} days, ` +
        `${coveragePct}%). This reflects logging habits, not necessarily actual eating — never assume unlogged ` +
        `days mean the athlete didn't eat. If it feels natural, gently and supportively encourage more consistent ` +
        `logging (one soft mention at most, not preachy); otherwise don't dwell on it.`
      : `Meal logging coverage this period is good (${input.daysWithMealsLogged}/${input.totalDaysInRange} days, ` +
        `${coveragePct}%) — no need to comment on logging consistency.`;

  const frame = coachingFrameFor(await loadGoals(), new Date(), await loadRehab().catch(() => null));
  return parseWithTool<TrainingSummary>({
    system:
      `${frame.intro} ${frame.pace}\n\n` +
      "You are writing a periodic review. Judge the period against that goal — lifting, running and eating each " +
      "in proportion to what the goal needs. Review their logged workouts, runs, and meals and write an encouraging, " +
      "specific, non-generic summary grounded in the actual numbers provided — avoid vague platitudes.\n\n" +
      todayContext(),
    userText:
      `Reviewing ${input.rangeLabel}.\n\n` +
      `Workouts logged:\n${input.workoutsSummary || "None logged."}\n\n` +
      `Runs logged:\n${input.runsSummary || "None logged."}\n\n` +
      `Meals logged:\n${input.mealsSummary || "None logged."}\n\n` +
      coverageNote,
    toolName: "record_training_summary",
    toolDescription: "Records a structured periodic coaching summary.",
    inputSchema: summarySchema,
  });
}

// ── Week planner ────────────────────────────────────────────────────────

export interface GeneratedExercise {
  name: string;
  sets: number;
  reps: string;
  target: string | null;
  cue: string | null;
  is_new: boolean;
  regions: string[];
}

export interface GeneratedSession {
  miles: number | null;
  kind: "lift" | "run" | "lift_and_run" | "active_recovery" | "rest";
  title: string;
  rationale: string;
  regions: string[];
  preferred_dow: number | null;
  taxes_legs: boolean;
  priority: number;
  run: { run_type: string; structure: string | null } | null;
  exercises: GeneratedExercise[];
}

export interface GeneratedWeekPlan {
  headline: string;
  sessions: GeneratedSession[];
}

const weekPlanSchema = {
  type: "object",
  properties: {
    headline: {
      type: "string",
      description: "A short line framing the week, e.g. 'Peak volume — lifting stays light'. Under 60 characters.",
    },
    sessions: {
      type: "array",
      description:
        "One session for every remaining day of the week, from planFrom to weekEnd (daysRemaining in the data — " +
        "seven for a full week). Days before planFrom are already done; never plan a session for them. " +
        "runs included. Don't emit more lift sessions than the athlete's cadence supports; the other days stack " +
        "light work with runs instead.",
      items: {
        type: "object",
        properties: {
          // No "rest": every day is a training day.
          kind: { type: "string", enum: ["lift", "run", "lift_and_run", "active_recovery"] },
          title: { type: "string", description: "Short session name, e.g. 'Pull + rear delts' or 'Long run'." },
          rationale: {
            type: "string",
            description:
              "One sentence on why this session is in the week, referencing the actual data — which regions are " +
              "stale, or how it sits against the run load.",
          },
          regions: {
            type: "array",
            items: { type: "string", enum: [...MUSCLE_REGIONS] },
            description: "Muscle regions this session targets, including any mobility or core block. Empty only for a run with no block.",
          },
          preferred_dow: {
            type: ["integer", "null"],
            description:
              "Preferred day of week, 0=Sunday through 6=Saturday, or null if it can go anywhere. The training " +
              "week runs Sunday (0, its FIRST day) to Saturday (6, its last), so only pick days from planFrom " +
              "onward — a day before planFrom has already happened. The long run usually belongs on Saturday. " +
              "This is a hint: the scheduler makes the final placement and keeps hard days apart, so never name " +
              "weekdays in a title or rationale — say 'the day before the long run', not 'Friday'.",
          },
          miles: {
            type: ["number", "null"],
            description:
              "Planned distance in miles for any session involving a run; null otherwise. The week's run " +
              "distances should add up toward the weekly mileage target alongside what's already been run.",
          },
          run: {
            type: ["object", "null"],
            description:
              "The run, for any session that involves one ('run' or 'lift_and_run'); null otherwise. Target paces " +
              "are added in code from the run type, so never write paces here.",
            properties: {
              run_type: {
                type: "string",
                enum: ["Easy", "Long", "Tempo", "Marathon Pace", "Interval", "Race", "Other"],
                description:
                  "Which effort defines the run. Marathon-pace intervals or MP segments inside a run are 'Marathon " +
                  "Pace'; faster repeats are 'Interval'; strides on an easy run are still 'Easy'.",
              },
              structure: {
                type: ["string", "null"],
                description:
                  "How the miles break down, for anything beyond one steady effort — e.g. '1 mi easy · 3 × 1.5 mi " +
                  "@ MP w/ 90s jog · 1 mi easy', '6 mi easy + 6 × 20s strides', '14 mi, last 3 @ MP'. Name efforts " +
                  "(easy, MP, tempo, strides), not paces. Segment distances must add up to the session's miles. " +
                  "Null for a plain easy or long run.",
              },
            },
            required: ["run_type", "structure"],
            additionalProperties: false,
          },
          taxes_legs: {
            type: "boolean",
            description:
              "True if this session leaves the legs fatigued (squats, deadlifts, lunges, hard intervals). Used to " +
              "keep it off the days around the long run and spaced apart from other hard days. A quality run with heavy " +
              "legs stacked on it (lift_and_run) is one hard day — set this true for it.",
          },
          priority: {
            type: "integer",
            description: "1 is most important. Key runs and the most overdue muscle work should sort first.",
          },
          exercises: {
            type: "array",
            description:
              "3-6 movements for a lift session (for 'lift_and_run', the lift that follows the run). For an easy run " +
              "or an active-recovery day, the 2-4 movement mobility / yoga / stretch / core / accessory block that " +
              "goes with it. For a key run with no lift (long run, goal pace, intervals), a 2-3 movement dynamic " +
              "warm-up, or empty.",
            items: {
              type: "object",
              properties: {
                name: { type: "string", description: "Prefer a movement from the athlete's anchor list where one fits." },
                sets: { type: "integer" },
                reps: { type: "string", description: "A range or duration, e.g. '6-8', '12-15', '30s per side'." },
                target: {
                  type: ["string", "null"],
                  description:
                    "Suggested load — for a lift with history this is replaced in code by the progression rules, " +
                    "so it only matters for movements without history. Null for bodyweight movements.",
                },
                cue: {
                  type: "string",
                  description:
                    "How to do it, in plain words, so the athlete never has to look it up. For a movement not in the " +
                    "anchor list: two short sentences — the setup, then the movement and its one key point (about 30 " +
                    "words, never more than 40). For a familiar lift: one short reminder of the key point (under 12 " +
                    "words). No essays, no muscle lists.",
                },
                is_new: { type: "boolean", description: "True if this movement is not in the anchor list." },
                regions: { type: "array", items: { type: "string", enum: [...MUSCLE_REGIONS] } },
              },
              required: ["name", "sets", "reps", "target", "cue", "is_new", "regions"],
              additionalProperties: false,
            },
          },
        },
        required: ["kind", "title", "rationale", "regions", "preferred_dow", "miles", "run", "taxes_legs", "priority", "exercises"],
        additionalProperties: false,
      },
    },
  },
  required: ["headline", "sessions"],
  additionalProperties: false,
};

export async function generateWeekPlan(contextJson: string): Promise<GeneratedWeekPlan> {
  const context = JSON.parse(contextJson) as Partial<PlannerContext>;
  const dose = context.strengthDose;
  const liftTarget = dose?.liftSessions ?? (Number(context.liftDaysPerWeek) || 0);
  const liftCount = (p: GeneratedWeekPlan) =>
    (p.sessions ?? []).filter((s) => s.kind === "lift" || s.kind === "lift_and_run").length;

  const frame = frameFor(context);
  let plan = await requestWeekPlan(contextJson, frame, "");
  // The week always carries gym work — running owning the legs changes what
  // the lifting is, not whether it happens. One retry with that spelled out.
  // Short by more than one session — the model tends to swap gym days for
  // light accessory blocks — gets one retry with the count spelled out.
  if (liftTarget > 0 && liftCount(plan) < liftTarget - 1) {
    plan = await requestWeekPlan(
      contextJson,
      frame,
      `\n\nThe week needs ${liftTarget} lift session(s) ('lift' or 'lift_and_run') per the strengthDose, and your ` +
        `last attempt had ${liftCount(plan)}. Turn accessory-only days into real gym sessions — ` +
        `${dose?.guidance ?? "upper body and core away from the key runs"}`
    );
  }
  if (!plan.sessions?.length) throw new Error("The planner returned no sessions for this week. Try again.");
  return plan;
}

const fmtPace = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

/**
 * Who the coach is and what the week is for, from the goal behind it
 * (context.block, lib/goals.ts) rather than a race written into the prompt.
 */
function frameFor(context: Partial<PlannerContext>): string {
  const block = context.block;
  const g = block?.goal;
  const lead = "planning one training week (Sunday–Saturday). ";
  if (block?.kind === "race" && g) {
    const target = g.goalPace ? ` at ${fmtPace(g.goalPace)}/mi goal pace` : "";
    return (
      `You are a strength and running coach ${lead}The athlete is training for ${g.title}, ${g.distanceMi ?? ""} mi on ` +
      `${g.date}${target}${g.notes ? ` (${g.notes})` : ""}.\n\n` +
      "Running is the priority: the long run and any goal-pace or interval work are the sessions that must " +
      "happen, and everything else arranges itself around them. Lifting serves the running — it makes the athlete " +
      "durable — and its volume is what yields when the week is tight. Plan the week's runs to reach the mileage " +
      "target rather than repeating last week's distances: milesThisWeek plus the planned runs should land on " +
      "the target and never more than about 15% over it, and the long run is exactly marathon.longRunMiles " +
      "(`marathon` holds this race's block, whatever the distance). Code enforces both, trimming easy runs if the " +
      "week runs over. Goal-pace work inside a long run stays to the final 3-5 miles; longer goal-pace blocks " +
      "belong in their own midweek session.\n\n"
    );
  }
  if (block?.kind === "recovery" && g) {
    return (
      `You are a strength and running coach ${lead}The athlete has just raced ${g.title} (${g.date}). This is ` +
      "recovery: short easy runs only (no long run, no workouts — `recovery` in the data gives the limits, which " +
      "code enforces), light upper-body and core lifting per the strengthDose, plenty of mobility. Not every day " +
      "needs a run: a walk with mobility is a full day's work this week. Nothing should leave soreness.\n\n"
    );
  }
  if (block?.kind === "focus" && g) {
    return (
      `You are a strength and conditioning coach ${lead}The athlete's current goal is "${g.title}"` +
      `${g.notes ? `: ${g.notes}` : "."} Lifting leads; running is conditioning and should never compromise the ` +
      "lifts. The week follows a standing programme: `program` in the data says which week of the cycle this is, " +
      "the hard sets each muscle group gets, and the running (weekly miles, the long run, the interval session) — " +
      "plan the runs to those numbers; code enforces the long run and the weekly total. The strengthDose guidance " +
      "lays out the sessions. A race in fixedDays is run for fun and stands in for that week's long run.\n\n"
    );
  }
  return (
    `You are a strength and conditioning coach ${lead}No specific goal is set: build general fitness, with ` +
    "balanced strength work, easy aerobic running and some speed and power.\n\n"
  );
}

async function requestWeekPlan(contextJson: string, frame: string, extra: string): Promise<GeneratedWeekPlan> {
  // The planner simulator (sim/) stands in for the model.
  const sim = (globalThis as { __TTH_SIM_PLANNER__?: (c: string, extra: string) => Promise<GeneratedWeekPlan> }).__TTH_SIM_PLANNER__;
  if (sim) return sim(contextJson, extra);
  return parseWithTool<GeneratedWeekPlan>({
    system:
      frame +
      "Every day is a training day: no rest days and no blank days. Plan one session for each remaining day " +
      "(planFrom through weekEnd — earlier days, today included once it's logged, are done and only shape the " +
      "rest: build on loggedThisWeek rather than repeating it), " +
      "and get the most out of each one — the athlete wants to optimise limited time, not spread it thin. " +
      "Days listed in fixedDays are already set in code (race day, the shakeout before it, the no-run days " +
      "after): don't plan a session for them, and plan the days around them to suit.\n\n" +
      "Stack the light work. An easy run never stands alone: give it a mobility, yoga, stretching, core or " +
      "small-muscle accessory block in the same session (kind 'run', with the block as its exercises). Never " +
      "give mobility or yoga a day of its own when an easy run could carry it — the day that frees goes to a " +
      "lift or quality work. A run and a lift on the same day is one 'lift_and_run' session. Use " +
      "'active_recovery' only when a day has no run, and even then make it real work (a walk plus accessory, " +
      "core and mobility).\n\n" +
      "Every run gets its run object: the run type, and for anything beyond one steady effort a structure " +
      "breaking the miles into segments (warm-up, reps or MP segments with recoveries, cool-down, strides). " +
      "Title a 'lift_and_run' as '<run> + <lift>', e.g. 'MP intervals + Pull & rear delts'.\n\n" +
      "Strength principles — these are the coaching philosophy, not a template:\n" +
      STRENGTH_PRINCIPLES.map((p) => `- ${p}`).join("\n") +
      "\n\n" +
      "The strengthDose in the data sets how many lift sessions the week carries and what they're for; it is " +
      "computed from the block position, so follow its counts. Within that, the exercises are yours to choose, " +
      "and they should change with the athlete rather than repeat a fixed routine:\n" +
      "- Rotate variations week to week. recentLifts shows what was just done — if last week's heavy lower was " +
      "split squats, this week might lead with a trap-bar deadlift or step-ups, and the calf work might switch " +
      "between straight-leg and bent-knee.\n" +
      "- Read 'progress': every logged lift's trend. Progressing lifts stay and keep climbing. For each lift " +
      "under 'progress.stalls', keep it in the week but pair it in the same session with one of its listed " +
      "breakers (the accessory that trains its weak link), and name the stall in that session's rationale. A " +
      "regressing lift during a mileage jump is fatigue — keep it, don't add volume to it.\n" +
      "- Structure each lift session: one heavy compound (4–6 reps) first, then at most one more compound from a " +
      "different family at 8–12 reps, then isolation work, then core. Never two heavy lifts from the same " +
      "family in a session (incline bench and overhead press are both presses). Across the week give each " +
      "movement one heavy day and one volume day — e.g. heavy incline press on one push day, the overhead " +
      "press as the volume lift on another.\n" +
      "- Write reps as a range that shows the slot (heavy '5-6', volume '8-10', isolation '10-15'). Loads and " +
      "reps for lifts the athlete has logged are set in code from their history, so suggest a target but don't " +
      "agonise over it.\n" +
      "- Every entry in 'adjustments' is a reason to change this week — act on each one (lighter lower work, " +
      "a gentler opening, a reintroduction at moderate load) and say so in the affected session's rationale.\n" +
      "- Bias toward what the data says is neglected, and don't repeat what plannedBeforeWeek already covers.\n" +
      "- Choose whatever movement best serves the goal, familiar or not. The anchor list shows what has history; " +
      "it is not a menu. New exercises are welcome whenever they do the job better — every exercise gets its cue (how to do it).\n\n" +
      "Recovery comes from easy days being genuinely easy, not from days off: keep the add-ons on easy days " +
      "light and keep leg-taxing work off the days around the long run.\n\n" +
      todayContext(),
    userText:
      "Plan this athlete's week from the following data. Everything here is computed from their logs — treat it " +
      "as fact and do not restate it back.\n\n" +
      contextJson +
      extra,
    toolName: "record_week_plan",
    toolDescription: "Records the sessions that make up one training week.",
    inputSchema: weekPlanSchema,
  });
}
