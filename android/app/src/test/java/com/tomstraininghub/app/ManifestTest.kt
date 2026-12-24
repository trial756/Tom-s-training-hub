package com.tomstraininghub.app

import android.content.ComponentName
import androidx.test.core.app.ApplicationProvider
import android.content.Context
import com.google.androidbrowserhelper.trusted.LauncherActivity
import com.google.androidbrowserhelper.trusted.ManageDataLauncherActivity
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * LauncherActivity enables ManageDataLauncherActivity on every launch; if the
 * manifest doesn't declare it, the release build crashes on open (Dec 2026).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ManifestTest {
    @Test fun componentsTheLauncherTouchesAreDeclared() {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val pm = ctx.packageManager
        pm.getActivityInfo(ComponentName(ctx, LauncherActivity::class.java), 0)
        pm.getActivityInfo(ComponentName(ctx, ManageDataLauncherActivity::class.java), 0)
    }
}
