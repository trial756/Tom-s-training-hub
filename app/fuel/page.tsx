"use client";

import { postOrQueue } from "@/lib/outbox";
import MealEditor from "@/components/MealEditor";
import FoodLibrary from "@/components/FoodLibrary";
import CalorieBar from "@/components/CalorieBar";
import { useEffect, useMemo, useRef, useState } from "react";
import { resizeImage } from "@/lib/imageResize";
import PageHeader from "@/components/PageHeader";
import CoachingNote from "@/components/CoachingNote";
import Spinner from "@/components/Spinner";
import UndoToast from "@/components/UndoToast";
import type { Favorite, Meal } from "@/lib/types";
import { formatLoggedAt, localDateKey, loggedAtFor } from "@/lib/format";
import { notifyDataChanged } from "@/lib/refresh";
import { AUTO_FAVORITE_THRESHOLD, normalizeMealKey } from "@/lib/mealFavorites";

const MEAL_TYPE_COLORS: Record<string, string> = {
  breakfast: "bg-fuel/20 text-fuel",
  lunch: "bg-run/20 text-run",
  dinner: "bg-accent/20 text-accent",
  snack: "bg-purple-500/20 text-purple-300",
};

function todayISO(): string {
  return localDateKey(new Date());
}

// Local-date comparison (not toISOString() slicing) so "today" follows the
// device's calendar day rather than rolling over at UTC midnight.
function isToday(iso: string): boolean {
  return localDateKey(new Date(iso)) === localDateKey(new Date());
}

interface PendingDelete {
  meal: Meal;
  timeoutId: ReturnType<typeof setTimeout>;
}

export default function FuelPage() {
  const [date, setDate] = useState(todayISO());
  const [text, setText] = useState("");
  // A meal photo, already shrunk on the phone; only sent, never stored.
  const [photo, setPhoto] = useState<{ dataUrl: string; base64: string } | null>(null);
  const [readingPhoto, setReadingPhoto] = useState(false);
  // Two inputs: Android opens the gallery for a plain image picker, so the
  // camera needs its own input with `capture`.
  const cameraInput = useRef<HTMLInputElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastSaved, setLastSaved] = useState<Meal | null>(null);
  const [editingLast, setEditingLast] = useState(false);
  const [savedOffline, setSavedOffline] = useState<string | null>(null);
  const [learnedNote, setLearnedNote] = useState<string | null>(null);
  const [meals, setMeals] = useState<Meal[]>([]);
  const [favorites, setFavorites] = useState<Favorite[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [starBusyKey, setStarBusyKey] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    loadAll();
  }, []);

  async function loadAll() {
    setLoadingData(true);
    try {
      const [m, f] = await Promise.all([
        fetch("/api/meals?limit=60").then((res) => res.json()),
        fetch("/api/favorites?type=meal").then((res) => res.json()),
      ]);
      setMeals(m.meals ?? []);
      setFavorites(f.favorites ?? []);
    } finally {
      setLoadingData(false);
    }
  }

  const favoriteByKey = useMemo(() => {
    const map = new Map<string, Favorite>();
    for (const f of favorites) {
      if (f.key) map.set(f.key, f);
    }
    return map;
  }, [favorites]);

  const favoriteChips = useMemo(() => {
    return favorites
      .filter((f) => f.manual || f.count >= AUTO_FAVORITE_THRESHOLD)
      .sort((a, b) => {
        if (a.manual !== b.manual) return a.manual ? -1 : 1;
        return b.count - a.count;
      });
  }, [favorites]);

  const todayMeals = useMemo(() => meals.filter((m) => isToday(m.logged_at)), [meals]);
  const historyMeals = useMemo(() => meals.filter((m) => !isToday(m.logged_at)), [meals]);

  const todayMacros = useMemo(() => {
    return todayMeals.reduce(
      (acc, m) => ({
        protein_g: acc.protein_g + (Number(m.protein_g) || 0),
        carbs_g: acc.carbs_g + (Number(m.carbs_g) || 0),
        fat_g: acc.fat_g + (Number(m.fat_g) || 0),
      }),
      { protein_g: 0, carbs_g: 0, fat_g: 0 }
    );
  }, [todayMeals]);

  function applyFavorite(fav: Favorite) {
    setText(fav.raw_text);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }

  async function pickPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // the same photo can be picked again after removing it
    if (!file) return;
    setReadingPhoto(true);
    setError(null);
    try {
      setPhoto(await resizeImage(file));
    } catch {
      setError("Couldn't read that photo. Try another, or describe the meal instead.");
    } finally {
      setReadingPhoto(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim() && !photo) return;
    setSubmitting(true);
    setError(null);
    try {
      setSavedOffline(null);
      const result = await postOrQueue<{ meal: Meal }>(
        "/api/meals",
        {
          text,
          logged_at: loggedAtFor(date),
          ...(photo ? { image: { media_type: "image/jpeg", data: photo.base64 } } : {}),
        },
        { kind: "meal", label: `Meal · ${text.trim().slice(0, 40) || "photo"}` }
      );
      if (result.queued) {
        setLastSaved(null);
        setSavedOffline("Saved on this phone. It\u2019ll sync, with macros, when you\u2019re back online.");
        setText("");
        setPhoto(null);
        setDate(todayISO());
        return;
      }
      if (!result.ok) throw new Error(result.error);
      setLastSaved(result.data.meal);
      setEditingLast(false);
      notifyDataChanged("meal");
      setText("");
      setPhoto(null);
      setDate(todayISO());
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setSubmitting(false);
    }
  }

  // An edited meal replaces its old copy in place; whatever was corrected is now in the food library.
  function mealUpdated(m: Meal, learned: string[]) {
    setMeals((list) => list.map((x) => (x.id === m.id ? m : x)));
    setLearnedNote(learned.length ? `Remembered for next time: ${learned.join(", ")}` : null);
    notifyDataChanged("meal");
  }

  async function toggleStar(rawText: string) {
    const key = normalizeMealKey(rawText);
    const currentlyManual = favoriteByKey.get(key)?.manual ?? false;
    setStarBusyKey(key);
    try {
      await fetch("/api/favorites/meal-star", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: rawText, manual: !currentlyManual }),
      });
      const f = await fetch("/api/favorites?type=meal").then((res) => res.json());
      setFavorites(f.favorites ?? []);
    } finally {
      setStarBusyKey(null);
    }
  }

  function toggleExpand(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function requestDelete(meal: Meal) {
    setMeals((prev) => prev.filter((m) => m.id !== meal.id));
    const timeoutId = setTimeout(() => finalizeDelete(meal.id), 5000);
    setPendingDelete({ meal, timeoutId });
  }

  async function finalizeDelete(id: string) {
    setPendingDelete((prev) => (prev?.meal.id === id ? null : prev));
    await fetch(`/api/meals/${id}`, { method: "DELETE" });
    notifyDataChanged("meal");
  }

  function undoDelete() {
    if (!pendingDelete) return;
    clearTimeout(pendingDelete.timeoutId);
    setMeals((prev) => [...prev, pendingDelete.meal].sort((a, b) => new Date(b.logged_at).getTime() - new Date(a.logged_at).getTime()));
    setPendingDelete(null);
  }

  return (
    <div>
      <PageHeader title="Log a Meal" subtitle="Describe it or snap a photo — macros are estimated automatically." />

      {favoriteChips.length > 0 && (
        <div className="mb-4 flex gap-2 overflow-x-auto px-4 pb-1">
          {favoriteChips.map((fav) => (
            <button
              key={fav.id}
              type="button"
              onClick={() => applyFavorite(fav)}
              className="whitespace-nowrap rounded-full border border-base-600 bg-base-800 px-3.5 py-1.5 text-sm font-medium text-gray-300 transition-colors active:border-accent active:text-accent"
            >
              {fav.manual && <span className="mr-1 text-fuel">★</span>}
              {fav.name}
            </button>
          ))}
        </div>
      )}

      <form onSubmit={handleSubmit} className="px-4">
        <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-500">Date</label>
        <input
          type="date"
          className="input-field mb-3"
          value={date}
          max={todayISO()}
          onChange={(e) => setDate(e.target.value)}
          disabled={submitting}
        />

        <input ref={cameraInput} type="file" accept="image/*" capture="environment" className="hidden" onChange={pickPhoto} />
        <input ref={photoInput} type="file" accept="image/*" className="hidden" onChange={pickPhoto} />
        {photo ? (
          <div className="relative mb-3 overflow-hidden rounded-xl border border-base-700">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photo.dataUrl} alt="Meal photo" className="max-h-56 w-full object-cover" />
            <button
              type="button"
              aria-label="Remove photo"
              onClick={() => setPhoto(null)}
              disabled={submitting}
              className="absolute right-2 top-2 flex h-11 w-11 items-center justify-center rounded-full bg-black/70 text-lg text-ink"
            >
              ✕
            </button>
          </div>
        ) : (
          <div className="mb-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => cameraInput.current?.click()}
              disabled={submitting || readingPhoto}
              className="btn-secondary flex min-h-[44px] items-center justify-center gap-2 text-sm"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" />
                <circle cx="12" cy="13.5" r="3.5" />
              </svg>
              {readingPhoto ? "Reading…" : "Take photo"}
            </button>
            <button
              type="button"
              onClick={() => photoInput.current?.click()}
              disabled={submitting || readingPhoto}
              className="btn-secondary flex min-h-[44px] items-center justify-center gap-2 text-sm"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <circle cx="9" cy="10" r="1.5" />
                <path d="m21 16-5-5-9 9" />
              </svg>
              Choose photo
            </button>
          </div>
        )}

        <textarea
          ref={textareaRef}
          className="input-field min-h-[110px] resize-none"
          placeholder={
            photo
              ? "Anything the photo can't show (optional): e.g. 'ate half the rice', 'cooked in butter', '8 oz chicken'."
              : "e.g. Post-run breakfast: 3 eggs, oatmeal with banana and peanut butter, black coffee."
          }
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={submitting}
        />
        <button type="submit" className="btn-primary mt-3 w-full" disabled={submitting || readingPhoto || (!text.trim() && !photo)}>
          {submitting ? (photo ? "Reading the photo…" : "Parsing with AI…") : "Log Meal"}
        </button>
        {error && <p className="mt-2 text-sm text-danger">{error}</p>}
        {savedOffline && <p className="mt-2 text-sm text-fuel">{savedOffline}</p>}
      </form>

      {submitting && <Spinner label="Claude is estimating macros…" />}

      {lastSaved && !submitting && (
        <div className="mt-5 px-4">
          <div className="card">
            <div className="mb-2 flex items-center justify-between">
              <span className={`pill ${MEAL_TYPE_COLORS[lastSaved.meal_type ?? ""] ?? "bg-gray-500/20 text-gray-300"}`}>
                {lastSaved.meal_type ?? "meal"}
              </span>
              <button
                onClick={() => toggleStar(lastSaved.raw_text)}
                disabled={starBusyKey === normalizeMealKey(lastSaved.raw_text)}
                className="text-xs font-medium text-gray-400 active:text-fuel"
              >
                {favoriteByKey.get(normalizeMealKey(lastSaved.raw_text))?.manual ? "★ Starred" : "☆ Star"}
              </button>
            </div>
            <p className="text-sm text-gray-300">{lastSaved.items.map((i) => i.name).join(", ")}</p>
            <div className="mt-3 grid grid-cols-4 gap-2 text-center">
              <div>
                <p className="text-base font-bold text-white">{lastSaved.calories ?? "—"}</p>
                <p className="text-[10px] text-gray-500">cal</p>
              </div>
              <div>
                <p className="text-base font-bold text-white">{lastSaved.protein_g ?? "—"}g</p>
                <p className="text-[10px] text-gray-500">protein</p>
              </div>
              <div>
                <p className="text-base font-bold text-white">{lastSaved.carbs_g ?? "—"}g</p>
                <p className="text-[10px] text-gray-500">carbs</p>
              </div>
              <div>
                <p className="text-base font-bold text-white">{lastSaved.fat_g ?? "—"}g</p>
                <p className="text-[10px] text-gray-500">fat</p>
              </div>
            </div>
            <CoachingNote feedback={lastSaved.coaching_feedback} />
            {editingLast ? (
              <MealEditor
                meal={lastSaved}
                onCancel={() => setEditingLast(false)}
                onSaved={(m, learned) => {
                  setEditingLast(false);
                  setLastSaved(m);
                  mealUpdated(m, learned);
                }}
              />
            ) : (
              <button
                type="button"
                onClick={() => setEditingLast(true)}
                className="btn-secondary mt-3 min-h-[44px] w-full text-sm"
              >
                ✎ Fix items or numbers
              </button>
            )}
          </div>
        </div>
      )}

      <div className="mt-6 px-4">
        <div className="mb-3">
          <CalorieBar />
        </div>
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">Today's Macros</h2>
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="card py-3">
            <p className="text-lg font-bold text-white">{Math.round(todayMacros.protein_g)}g</p>
            <p className="text-[11px] text-gray-500">Protein</p>
          </div>
          <div className="card py-3">
            <p className="text-lg font-bold text-white">{Math.round(todayMacros.carbs_g)}g</p>
            <p className="text-[11px] text-gray-500">Carbs</p>
          </div>
          <div className="card py-3">
            <p className="text-lg font-bold text-white">{Math.round(todayMacros.fat_g)}g</p>
            <p className="text-[11px] text-gray-500">Fat</p>
          </div>
        </div>
      </div>

      <div className="mt-6 px-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">Today's Meals</h2>
        {loadingData ? (
          <Spinner />
        ) : todayMeals.length === 0 ? (
          <p className="text-sm text-gray-500">No meals logged today.</p>
        ) : (
          <div className="space-y-2">
            {todayMeals.map((m) => (
              <MealCard
                key={m.id}
                meal={m}
                expanded={expanded.has(m.id)}
                onToggleExpand={() => toggleExpand(m.id)}
                starred={favoriteByKey.get(normalizeMealKey(m.raw_text))?.manual ?? false}
                starBusy={starBusyKey === normalizeMealKey(m.raw_text)}
                onToggleStar={() => toggleStar(m.raw_text)}
                onDelete={() => requestDelete(m)}
                onUpdated={mealUpdated}
              />
            ))}
          </div>
        )}
      </div>

      <div className="mt-6 px-4">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">Meal History</h2>
        {loadingData ? (
          <Spinner />
        ) : historyMeals.length === 0 ? (
          <p className="text-sm text-gray-500">Nothing older logged yet.</p>
        ) : (
          <div className="space-y-2">
            {historyMeals.map((m) => (
              <MealCard
                key={m.id}
                meal={m}
                expanded={expanded.has(m.id)}
                onToggleExpand={() => toggleExpand(m.id)}
                starred={favoriteByKey.get(normalizeMealKey(m.raw_text))?.manual ?? false}
                starBusy={starBusyKey === normalizeMealKey(m.raw_text)}
                onToggleStar={() => toggleStar(m.raw_text)}
                onDelete={() => requestDelete(m)}
                onUpdated={mealUpdated}
              />
            ))}
          </div>
        )}
      </div>

      {learnedNote && <p className="mt-3 px-4 text-xs text-accent">{learnedNote}</p>}

      <div className="mt-6 px-4">
        <FoodLibrary />
      </div>

      {pendingDelete && (
        <UndoToast
          label="Meal deleted"
          onUndo={undoDelete}
          onExpire={() => finalizeDelete(pendingDelete.meal.id)}
        />
      )}
    </div>
  );
}

function MealCard({
  meal,
  expanded,
  onToggleExpand,
  starred,
  starBusy,
  onToggleStar,
  onDelete,
  onUpdated,
}: {
  meal: Meal;
  expanded: boolean;
  onToggleExpand: () => void;
  starred: boolean;
  starBusy: boolean;
  onToggleStar: () => void;
  onDelete: () => void;
  onUpdated: (meal: Meal, learned: string[]) => void;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="card">
      <button type="button" onClick={onToggleExpand} className="flex w-full items-center justify-between text-left">
        <div className="flex items-center gap-2">
          <span className={`pill ${MEAL_TYPE_COLORS[meal.meal_type ?? ""] ?? "bg-gray-500/20 text-gray-300"}`}>
            {meal.meal_type ?? "meal"}
          </span>
          <span className="text-xs text-gray-500">{formatLoggedAt(meal.logged_at, meal.created_at)}</span>
        </div>
        <span className="text-xs text-gray-500">{meal.calories ?? "—"} cal</span>
      </button>

      <div className="mt-1 flex items-start justify-between gap-2">
        <p className="text-sm text-gray-300">{meal.items.map((i) => i.name).join(", ") || meal.raw_text}</p>
        {!editing && (
          <button
            type="button"
            aria-label="Edit meal"
            onClick={() => {
              if (!expanded) onToggleExpand();
              setEditing(true);
            }}
            className="-mr-2 -mt-2 min-h-[44px] min-w-[44px] shrink-0 text-sm font-medium text-accent"
          >
            Edit
          </button>
        )}
      </div>

      {expanded && editing && (
        <MealEditor
          meal={meal}
          onCancel={() => setEditing(false)}
          onSaved={(m, learned) => {
            setEditing(false);
            onUpdated(m, learned);
          }}
        />
      )}

      {expanded && !editing && (
        <div className="mt-3 space-y-3">
          {meal.items.length > 0 && (
            <ul className="space-y-1.5">
              {meal.items.map((item, i) => (
                <li key={i} className="flex items-center justify-between text-xs">
                  <span className="text-gray-300">{item.name}</span>
                  <span className="text-gray-500">
                    {item.calories_est ?? "—"} cal · {item.protein_g ?? "—"}p · {item.carbs_g ?? "—"}c · {item.fat_g ?? "—"}f
                  </span>
                </li>
              ))}
            </ul>
          )}
          <CoachingNote feedback={meal.coaching_feedback} />
          <div className="flex items-center justify-between border-t border-base-700 pt-3">
            <button
              onClick={onToggleStar}
              disabled={starBusy}
              className={`text-xs font-medium ${starred ? "text-fuel" : "text-gray-400 active:text-fuel"}`}
            >
              {starred ? "★ Starred" : "☆ Star"}
            </button>
            <button onClick={onDelete} className="text-xs text-gray-600 active:text-danger">
              Delete
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
