package com.tomstraininghub.app

import org.json.JSONObject

/**
 * The widget's view of today, as /api/widget/v1 sends it (lib/widget.ts on
 * the site). Read leniently: a field the server adds later is ignored, one
 * it leaves out is null, so an older app keeps working against a newer site.
 */
data class Summary(
    val today: String,
    val generatedAt: String,
    val readiness: Readiness?,
    val session: Session?,
    val weekDone: Int,
    val weekDays: Int,
    val waterOz: Int,
    val waterTarget: Int,
    val rehab: Rehab?,
    val goal: Goal?,
) {
    data class Readiness(val score: Int, val band: String, val label: String, val estimate: Boolean, val checkedIn: Boolean)
    data class Session(val title: String, val detail: String?, val done: Boolean, val next: String)
    data class Rehab(val line: String, val todo: String?)
    data class Goal(val title: String, val days: Int)

    /** The same day with a drink added before the server has confirmed it. */
    fun withWater(oz: Int) = copy(waterOz = waterOz + oz)

    companion object {
        fun parse(text: String): Summary {
            val o = JSONObject(text)
            val r = o.optJSONObject("readiness")
            val s = o.optJSONObject("session")
            val w = o.optJSONObject("week")
            val water = o.optJSONObject("water")
            val rehab = o.optJSONObject("rehab")
            val goal = o.optJSONObject("goal")
            return Summary(
                today = o.optString("today"),
                generatedAt = o.optString("generatedAt"),
                readiness = r?.let {
                    Readiness(it.optInt("score"), it.optString("band", "normal"), it.optString("label"), it.optBoolean("estimate"), it.optBoolean("checkedIn"))
                },
                session = s?.let { Session(it.optString("title"), it.optNullableString("detail"), it.optBoolean("done"), it.optString("next", "today")) },
                weekDone = w?.optInt("done") ?: 0,
                weekDays = w?.optInt("days") ?: 0,
                waterOz = water?.optInt("oz") ?: 0,
                waterTarget = water?.optInt("target") ?: 0,
                rehab = rehab?.let { Rehab(it.optString("line"), it.optNullableString("todo")) },
                goal = goal?.let { Goal(it.optString("title"), it.optInt("days")) },
            )
        }

        private fun JSONObject.optNullableString(name: String): String? = if (isNull(name)) null else optString(name)
    }
}
