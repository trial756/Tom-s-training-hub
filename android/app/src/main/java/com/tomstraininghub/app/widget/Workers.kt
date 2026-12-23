package com.tomstraininghub.app.widget

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.tomstraininghub.app.Api
import com.tomstraininghub.app.SecretStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Fetches today's summary for the widget. */
class RefreshWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val key = SecretStore.load(applicationContext)
        if (key == null) {
            Widgets.store(applicationContext, null, Widgets.Status.DISCONNECTED)
            return Result.success()
        }
        return try {
            val json = withContext(Dispatchers.IO) { Api.summaryJson(key) }
            Widgets.store(applicationContext, json, Widgets.Status.OK)
            Result.success()
        } catch (e: Api.Unauthorized) {
            Widgets.disconnected(applicationContext)
            Result.success()
        } catch (e: Exception) {
            Widgets.store(applicationContext, null, Widgets.Status.OFFLINE)
            if (runAttemptCount < 3) Result.retry() else Result.success()
        }
    }
}

/** Sends one drink logged on the widget, then refreshes. */
class WaterWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val oz = inputData.getInt("oz", 0)
        val clientId = inputData.getString("client_id") ?: return Result.failure()
        val loggedAt = inputData.getString("logged_at") ?: return Result.failure()
        val key = SecretStore.load(applicationContext)
        if (key == null) {
            Widgets.dropPending(applicationContext, oz, landed = false)
            return Result.failure()
        }
        return try {
            withContext(Dispatchers.IO) { Api.logWater(key, oz, clientId, loggedAt) }
            Widgets.dropPending(applicationContext, oz, landed = true)
            Widgets.refreshNow(applicationContext)
            Result.success()
        } catch (e: Api.Unauthorized) {
            Widgets.dropPending(applicationContext, oz, landed = false)
            Widgets.disconnected(applicationContext)
            Result.failure()
        } catch (e: Exception) {
            // Waits for signal and tries again; same client_id, so it's never counted twice.
            if (runAttemptCount < 30) Result.retry() else Result.failure().also { Widgets.dropPending(applicationContext, oz, landed = false) }
        }
    }
}
