package com.tomstraininghub.app.widget

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.currentState
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.state.GlanceStateDefinition
import androidx.glance.state.PreferencesGlanceStateDefinition
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import com.tomstraininghub.app.Summary
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

// The app's design system (CLAUDE.md): dark cards, green for training,
// violet for rehab and readiness, sky blue for water.
private val CARD = Color(0xFF0F0F0F)
private val CHIP = Color(0xFF1A1A1A)
private val INK = Color(0xFFF5F5F5)
private val MUTED = Color(0xFF9A9A9A)
private val FAINT = Color(0xFF6B6B6B)
private val ACCENT = Color(0xFF00E676)
private val RECOVER = Color(0xFFA78BFA)
private val WATER = Color(0xFF4CC9F0)
private val FUEL = Color(0xFFFFB703)
private val DANGER = Color(0xFFFF5277)

private fun bandColor(band: String) = when (band) {
    "push" -> ACCENT
    "normal" -> RECOVER
    "easy" -> FUEL
    else -> DANGER
}

/** Water buttons, as on the Water card. */
val WATER_OZ = listOf(12, 20, 30)

private fun style(color: Color, size: TextUnit, bold: Boolean = false) =
    TextStyle(color = ColorProvider(color), fontSize = size, fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal)

class TodayWidget : GlanceAppWidget() {
    companion object {
        private val SMALL = DpSize(110.dp, 110.dp)
        private val WIDE = DpSize(250.dp, 110.dp)
        private val TALL = DpSize(250.dp, 180.dp)
    }

    override val sizeMode = SizeMode.Responsive(setOf(SMALL, WIDE, TALL))
    override val stateDefinition: GlanceStateDefinition<*> = PreferencesGlanceStateDefinition

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        provideContent { GlanceTheme { Content() } }
    }

    @Composable
    private fun Content() {
        val context = LocalContext.current
        currentState(Widgets.REV) // redraw whenever the cache changes
        val cached = Widgets.read(context)
        val size = LocalSize.current
        Box(
            modifier = GlanceModifier.fillMaxSize().background(CARD).cornerRadius(22.dp).padding(14.dp),
        ) {
            WidgetBody(cached, Widgets.pendingOz(context), small = size.width < WIDE.width, tall = size.height >= TALL.height)
        }
    }
}

/** What the widget shows, from the cache alone, so tests can draw it. */
@Composable
internal fun WidgetBody(cached: Widgets.Cached, pendingOz: Int, small: Boolean, tall: Boolean, today: LocalDate = LocalDate.now()) {
    val s = cached.summary
    if (cached.status == Widgets.Status.DISCONNECTED || s == null) Connect(cached.status)
    else Today(s, cached, pendingOz, small, tall, today)
}

@Composable
private fun Connect(status: Widgets.Status) {
    val context = LocalContext.current
    Column(
        modifier = GlanceModifier.fillMaxSize().clickable(actionStartActivity(Widgets.open(context, "/widget-pair"))),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("TRAINING HUB", style = style(ACCENT, 12.sp, bold = true))
        Spacer(GlanceModifier.height(4.dp))
        Text(
            if (status == Widgets.Status.DISCONNECTED) "Tap to connect the widget" else "Loading today…",
            style = style(INK, 15.sp, bold = true),
        )
    }
}

@Composable
private fun Today(s: Summary, cached: Widgets.Cached, pendingOz: Int, small: Boolean, tall: Boolean, today: LocalDate) {
    val context = LocalContext.current
    val sameDay = s.today == today.toString()
    val water = (if (sameDay) s.waterOz else 0) + pendingOz
    val openToday = actionStartActivity(Widgets.open(context, Widgets.pathFor(if (sameDay) s.session?.next else null)))

    Column(modifier = GlanceModifier.fillMaxSize()) {
        Row(
            modifier = GlanceModifier.fillMaxWidth().clickable(openToday),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            s.readiness?.let { r ->
                Text(r.score.toString(), style = style(bandColor(r.band), if (small) 28.sp else 34.sp, bold = true))
                Spacer(GlanceModifier.width(10.dp))
            }
            Column(modifier = GlanceModifier.defaultWeight()) {
                Text(
                    (s.readiness?.label ?: "Today").uppercase(Locale.US),
                    style = style(s.readiness?.let { bandColor(it.band) } ?: ACCENT, 11.sp, bold = true),
                    maxLines = 1,
                )
                val session = s.session
                Text(
                    when {
                        !sameDay -> "Updating…"
                        session == null -> "Nothing planned"
                        session.done -> "✓ ${session.title}"
                        else -> session.title
                    },
                    style = style(if (session?.done == true) ACCENT else INK, if (small) 14.sp else 17.sp, bold = true),
                    maxLines = if (small) 2 else 1,
                )
                if (!small && sameDay) session?.detail?.let { Text(it, style = style(MUTED, 12.sp), maxLines = 1) }
            }
        }

        if (!small && sameDay) {
            s.rehab?.let { r ->
                Spacer(GlanceModifier.height(6.dp))
                Text(r.todo?.let { "${r.line} · $it" } ?: r.line, style = style(RECOVER, 12.sp), maxLines = 1,
                    modifier = GlanceModifier.clickable(actionStartActivity(Widgets.open(context, "/"))))
            }
        }

        Spacer(GlanceModifier.defaultWeight())

        Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(modifier = GlanceModifier.defaultWeight()) {
                Text(
                    if (s.waterTarget > 0 && sameDay) "$water / ${s.waterTarget} oz" else "$water oz",
                    style = style(WATER, if (small) 12.sp else 14.sp, bold = true),
                    maxLines = 1,
                )
                if (!small) Text("water today", style = style(FAINT, 11.sp))
            }
            for (oz in if (small) listOf(30) else WATER_OZ) {
                Spacer(GlanceModifier.width(6.dp))
                Box(
                    modifier = GlanceModifier
                        .width(if (small) 48.dp else 52.dp)
                        .height(44.dp)
                        .background(CHIP)
                        .cornerRadius(12.dp)
                        .clickable(actionRunCallback<LogWaterAction>(actionParametersOf(LogWaterAction.OZ to oz))),
                    contentAlignment = Alignment.Center,
                ) {
                    Text("+$oz", style = style(WATER, 14.sp, bold = true))
                }
            }
        }

        if (tall) {
            Spacer(GlanceModifier.height(8.dp))
            Row(modifier = GlanceModifier.fillMaxWidth().clickable(openToday)) {
                val goal = s.goal?.let { "${it.title} · ${it.days} days" } ?: ""
                Text(goal, style = style(FAINT, 11.sp), maxLines = 1, modifier = GlanceModifier.defaultWeight())
                val updated = if (cached.fetchedAt > 0) java.time.Instant.ofEpochMilli(cached.fetchedAt)
                    .atZone(java.time.ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("h:mm a", Locale.US)) else ""
                val week = if (s.weekDays > 0) "${s.weekDone}/${s.weekDays} this week · " else ""
                Text(
                    week + (if (cached.status == Widgets.Status.OFFLINE) "offline · $updated" else updated),
                    style = style(FAINT, 11.sp),
                    maxLines = 1,
                )
            }
        }
    }
}

/** A water button: one drink, shown at once, sent when there's signal. */
class LogWaterAction : ActionCallback {
    companion object {
        val OZ = ActionParameters.Key<Int>("oz")
    }

    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val oz = parameters[OZ] ?: return
        Widgets.logWater(context, oz)
    }
}

class TodayWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = TodayWidget()

    override fun onEnabled(context: Context) {
        super.onEnabled(context)
        Widgets.schedule(context)
        Widgets.refreshNow(context)
    }

    override fun onDisabled(context: Context) {
        super.onDisabled(context)
        Widgets.unschedule(context)
    }
}
