/**
 * Canned answers in place of the model for the screen tests: shaped like the
 * real tool calls (lib/anthropic.ts), built from the text so what a test
 * types is what comes back.
 */
const NOT_TRAINING = /couch|sofa|sitting|tv\b|netflix|nap|driv(e|ing)/i;

function workout(text: string) {
  if (NOT_TRAINING.test(text))
    return {
      exercises: [], duration_minutes: 15, notes: "", coaching_feedback: "Logged, not counted as training.", vs_last_time: null,
      adjustments: [], type: "other", muscle_groups: [], intensity: "low", calories_burned_est: null, summary: text.slice(0, 60),
      weekly_note: null, counts_as_training: false, not_training_reason: "Sitting isn't training.",
    };
  // "Name 135x5, 135x5" per line → one exercise each.
  const exercises = text
    .split("\n")
    .map((line) => {
      const sets = [...line.matchAll(/(\d+(?:\.\d+)?)\s*[x×]\s*(\d+)/g)].map((m) => ({ reps: Number(m[2]), weight: Number(m[1]), weight_unit: "lb" }));
      const name = line.replace(/[:—-].*$/, "").replace(/\d.*$/, "").trim();
      return name && sets.length ? { name, sets, primary_muscles: ["chest"], secondary_muscles: [] } : null;
    })
    .filter((x): x is NonNullable<typeof x> => !!x);
  return {
    exercises, duration_minutes: 45, notes: "", coaching_feedback: "Solid session (test coach).", vs_last_time: "Same as last time (test).",
    adjustments: ["Add a rep next time."], type: "strength", muscle_groups: ["chest"], intensity: "moderate",
    calories_burned_est: 250, summary: exercises.map((e) => e.name).join(", ") || "Workout", weekly_note: null, counts_as_training: true,
    not_training_reason: null,
  };
}

function meal(text: string) {
  const items = (text.split(/,|\band\b/).map((s) => s.trim()).filter(Boolean).slice(0, 5).length ? text.split(/,|\band\b/) : ["Meal"])
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 5)
    .map((name) => ({ name, calories_est: 200, protein_g: 15, carbs_g: 20, fat_g: 7 }));
  const sum = (k: "calories_est" | "protein_g" | "carbs_g" | "fat_g") => items.reduce((a, i) => a + (i[k] ?? 0), 0);
  return {
    meal_type: "lunch", calories: sum("calories_est"), protein_g: sum("protein_g"), carbs_g: sum("carbs_g"), fat_g: sum("fat_g"),
    items, notes: "", coaching_feedback: "On track for the day (test coach).", summary: items.map((i) => i.name).join(", "),
  };
}

export function fakeAi(tool: string, text: string): unknown {
  switch (tool) {
    case "record_workout":
      return workout(text);
    case "record_meal":
      return meal(text);
    case "record_run_coaching":
      return { coaching_feedback: "Easy and steady (test coach).", estimated_calories: 400, pace_note: null, summary: "Easy run", vs_last_time: null, adjustments: [], weekly_note: null };
    case "record_training_summary":
      return { headline: "Steady week (test)", summary: "A test summary.", wins: ["Showed up"], watchouts: [], next_week_focus: "Keep going." };
    default:
      throw new Error(`fake AI has no answer for ${tool}`);
  }
}
