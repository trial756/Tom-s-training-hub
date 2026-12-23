package com.tomstraininghub.app.widget

import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.glance.appwidget.testing.unit.runGlanceAppWidgetUnitTest
import androidx.glance.testing.unit.hasText
import androidx.test.core.app.ApplicationProvider
import com.tomstraininghub.app.Summary
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.LocalDate

/** Draws the widget off-device and checks what it says. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class WidgetBodyTest {
    private val day = LocalDate.parse("2026-12-22")
    private val summary = Summary.parse(
        """{"v":1,"today":"2026-12-22","generatedAt":"2026-12-22T14:00:00Z",
        "readiness":{"score":71,"band":"normal","label":"Train as planned","estimate":false,"checkedIn":true},
        "session":{"title":"Pull · seated","detail":"2 exercises","done":false,"next":"workout"},
        "week":{"done":2,"days":3},"water":{"oz":42,"target":96},
        "rehab":{"line":"Achilles rehab · day 3, week 1","todo":"Rate the isometrics"},
        "goal":{"title":"Half marathon","days":68}}"""
    )
    private val ok = Widgets.Cached(summary, fetchedAt = 1_766_412_000_000, status = Widgets.Status.OK)

    @Test
    fun wideShowsTheDay() = runGlanceAppWidgetUnitTest {
        setContext(ApplicationProvider.getApplicationContext())
        setAppWidgetSize(DpSize(320.dp, 200.dp))
        provideComposable { WidgetBody(ok, pendingOz = 20, small = false, tall = true, today = day) }
        onNode(hasText("71")).assertExists()
        onNode(hasText("TRAIN AS PLANNED")).assertExists()
        onNode(hasText("Pull · seated")).assertExists()
        onNode(hasText("2 exercises")).assertExists()
        onNode(hasText("Achilles rehab · day 3, week 1 · Rate the isometrics")).assertExists()
        // The pending 20 oz shows before the server has it.
        onNode(hasText("62 / 96 oz")).assertExists()
        for (oz in WATER_OZ) onNode(hasText("+$oz")).assertExists()
        onNode(hasText("Half marathon · 68 days")).assertExists()
    }

    @Test
    fun smallKeepsTheEssentials() = runGlanceAppWidgetUnitTest {
        setContext(ApplicationProvider.getApplicationContext())
        provideComposable { WidgetBody(ok, pendingOz = 0, small = true, tall = false, today = day) }
        onNode(hasText("Pull · seated")).assertExists()
        onNode(hasText("+30")).assertExists()
        onNode(hasText("+12")).assertDoesNotExist()
        onNode(hasText("2 exercises")).assertDoesNotExist()
    }

    @Test
    fun yesterdaysSummaryIsNotShownAsToday() = runGlanceAppWidgetUnitTest {
        setContext(ApplicationProvider.getApplicationContext())
        provideComposable { WidgetBody(ok, pendingOz = 0, small = false, tall = false, today = day.plusDays(1)) }
        onNode(hasText("Updating…")).assertExists()
        onNode(hasText("0 oz")).assertExists()
        onNode(hasText("Pull · seated")).assertDoesNotExist()
    }

    @Test
    fun disconnectedAsksToConnect() = runGlanceAppWidgetUnitTest {
        setContext(ApplicationProvider.getApplicationContext())
        provideComposable { WidgetBody(Widgets.Cached(null, 0, Widgets.Status.DISCONNECTED), 0, small = false, tall = false) }
        onNode(hasText("Tap to connect the widget")).assertExists()
    }
}
