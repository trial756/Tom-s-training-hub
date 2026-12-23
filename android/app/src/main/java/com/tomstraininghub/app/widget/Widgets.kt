package com.tomstraininghub.app.widget

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.workDataOf
import com.google.androidbrowserhelper.trusted.LauncherActivity
import com.tomstraininghub.app.BuildConfig
import com.tomstraininghub.app.SecretStore
import com.tomstraininghub.app.Summary
import java.time.Instant
import java.util.UUID
import java.util.concurrent.TimeUnit

/** The widget's state, refresh schedule and actions, in one place. */
object Widgets {
    private const val PREFS = "widget"
    private const val SUMMARY = "summary"
    private const val FETCHED_AT = "fetched_at"
    private const val STATUS = "status"
    /** Bumped on every change so each widget redraws. */
    val REV = longPreferencesKey("rev")

    enum class Status { OK, OFFLINE, DISCONNECTED }

    data class Cached(val summary: Summary?, val fetchedAt: Long, val status: Status)

    fun read(context: Context): Cached {
        val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val summary = p.getString(SUMMARY, null)?.let { runCatching { Summary.parse(it) }.getOrNull() }
        val status = runCatching { Status.valueOf(p.getString(STATUS, "OK")!!) }.getOrDefault(Status.OK)
        return Cached(summary, p.getLong(FETCHED_AT, 0), status)
    }

    /** Pending drinks, added on top of the last summary until the server has them. */
    fun pendingOz(context: Context): Int = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getInt("pending_oz", 0)

    internal fun addPending(context: Context, oz: Int) {
        val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        p.edit().putInt("pending_oz", (p.getInt("pending_oz", 0) + oz).coerceAtLeast(0)).apply()
    }

    /**
     * A drink is no longer pending. When the server has it, it's added to the
     * cached day so the count doesn't dip before the next refresh lands.
     */
    internal suspend fun dropPending(context: Context, oz: Int, landed: Boolean) {
        val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val e = p.edit().putInt("pending_oz", (p.getInt("pending_oz", 0) - oz).coerceAtLeast(0))
        if (landed) {
            p.getString(SUMMARY, null)?.let { raw ->
                runCatching {
                    val o = org.json.JSONObject(raw)
                    val w = o.optJSONObject("water") ?: org.json.JSONObject().also { o.put("water", it) }
                    w.put("oz", w.optInt("oz") + oz)
                    e.putString(SUMMARY, o.toString())
                }
            }
        }
        e.apply()
        redraw(context)
    }

    internal suspend fun disconnected(context: Context) {
        SecretStore.clear(context)
        store(context, null, Status.DISCONNECTED)
    }

    internal suspend fun store(context: Context, json: String?, status: Status) {
        val e = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        if (json != null) e.putString(SUMMARY, json).putLong(FETCHED_AT, System.currentTimeMillis())
        if (status == Status.DISCONNECTED) e.remove(SUMMARY)
        e.putString(STATUS, status.name).apply()
        redraw(context)
    }

    suspend fun redraw(context: Context) {
        val manager = GlanceAppWidgetManager(context)
        for (id in manager.getGlanceIds(TodayWidget::class.java)) {
            updateAppWidgetState(context, id) { it[REV] = System.nanoTime() }
            TodayWidget().update(context, id)
        }
    }

    private val network = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

    /** Every 30 minutes while a widget is on the home screen. */
    fun schedule(context: Context) {
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
            "widget-refresh",
            ExistingPeriodicWorkPolicy.KEEP,
            PeriodicWorkRequestBuilder<RefreshWorker>(30, TimeUnit.MINUTES).setConstraints(network).build(),
        )
    }

    fun unschedule(context: Context) {
        WorkManager.getInstance(context).cancelUniqueWork("widget-refresh")
    }

    fun refreshNow(context: Context, delayMinutes: Long = 0) {
        WorkManager.getInstance(context).enqueueUniqueWork(
            "widget-refresh-now-$delayMinutes",
            ExistingWorkPolicy.REPLACE,
            OneTimeWorkRequestBuilder<RefreshWorker>().setConstraints(network).setInitialDelay(delayMinutes, TimeUnit.MINUTES).build(),
        )
    }

    /** One drink: shown at once, sent when there's signal (retried until it lands, never twice). */
    suspend fun logWater(context: Context, oz: Int) {
        addPending(context, oz)
        redraw(context)
        WorkManager.getInstance(context).enqueue(
            OneTimeWorkRequestBuilder<WaterWorker>()
                .setConstraints(network)
                .setInputData(workDataOf("oz" to oz, "client_id" to "w" + UUID.randomUUID().toString().replace("-", ""), "logged_at" to Instant.now().toString()))
                .build()
        )
    }

    /** Opens the app at a page of the site. */
    fun open(context: Context, path: String): Intent =
        Intent(context, LauncherActivity::class.java)
            .setAction(Intent.ACTION_VIEW)
            .setData(Uri.parse(BuildConfig.SITE_URL + path))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    fun pathFor(next: String?): String = when (next) {
        "workout" -> "/workout?plan=today"
        "run" -> "/runs"
        else -> "/"
    }
}
