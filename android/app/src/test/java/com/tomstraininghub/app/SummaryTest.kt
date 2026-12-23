package com.tomstraininghub.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The widget's half of the /api/widget/v1 contract (tests/widget.test.ts is the site's). */
class SummaryTest {
    @Test
    fun readsTheSummary() {
        val s = Summary.parse(
            """{"v":1,"generatedAt":"2026-12-22T14:00:00Z","today":"2026-12-22",
            "readiness":{"score":71,"band":"normal","label":"Train as planned","estimate":false,"checkedIn":true},
            "session":{"title":"Pull · seated","detail":"2 exercises","done":false,"next":"workout"},
            "week":{"done":2,"days":3},"water":{"oz":42,"target":96},
            "rehab":{"line":"Achilles rehab · day 3, week 1","todo":null},
            "goal":{"title":"Half marathon","days":68}}"""
        )
        assertEquals(71, s.readiness?.score)
        assertEquals("workout", s.session?.next)
        assertNull(s.session?.let { null } ?: s.rehab?.todo)
        assertEquals(42, s.waterOz)
        assertEquals(96, s.waterTarget)
        assertEquals(68, s.goal?.days)
        assertEquals(62, s.withWater(20).waterOz)
    }

    @Test
    fun toleratesMissingAndNewFields() {
        val s = Summary.parse("""{"v":1,"today":"2026-12-22","readiness":null,"session":null,"someday":{"x":1}}""")
        assertNull(s.readiness)
        assertNull(s.session)
        assertNull(s.rehab)
        assertEquals(0, s.waterOz)
        assertEquals(0, s.weekDays)
    }
}
