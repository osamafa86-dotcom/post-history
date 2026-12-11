package net.palpost.library.core.send

import net.palpost.library.core.places.PlaceDirectory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReporterMemoryTest {
    @Test
    fun `a send remembers its place and puts its tags first, without repeats by folded matching`() {
        val m = ReporterMemory(recentTags = listOf("\u0623\u0645\u0637\u0627\u0631", "old"))
            .rememberSend(" G ", " C ", listOf("new", "\u0627\u0645\u0637\u0627\u0631"))
        assertEquals("G", m.governorate)
        assertEquals("C", m.city)
        assertEquals(listOf("new", "\u0627\u0645\u0637\u0627\u0631", "old"), m.recentTags)
        assertTrue(m.isRemembered("G", "C"))
        assertFalse(m.isRemembered("G", "other"))
    }

    @Test
    fun `an empty place does not replace the remembered one, and history is capped`() {
        val m = ReporterMemory("G", "C").rememberSend("", "C2", (1..80).map { "t$it" })
        assertEquals("G", m.governorate)
        assertEquals("C", m.city)
        assertEquals(ReporterMemory.TAG_HISTORY_LIMIT, m.recentTags.size)
    }

    @Test
    fun `display name defaults to the real name`() {
        assertEquals("real_name", ReporterMemory().effectiveDisplayMode)
        assertEquals("pseudonym", ReporterMemory(displayMode = "pseudonym").effectiveDisplayMode)
        assertEquals("real_name", ReporterMemory(displayMode = "something_new").effectiveDisplayMode)
    }

    @Test
    fun `the file round-trips, tolerates missing fields and reads garbage as empty`() {
        val m = ReporterMemory("G", "C", listOf("a"), "network", "p")
        assertEquals(m, ReporterMemory.fromJson(m.toJson()))
        assertEquals(ReporterMemory(governorate = "G"), ReporterMemory.fromJson("{\"governorate\":\"G\"}"))
        assertEquals(ReporterMemory(), ReporterMemory.fromJson("not json"))
        assertFalse(m.toJson().contains("lat"))
    }

    private val places = PlaceDirectory.bundled()

    @Test
    fun `a remembered listed governorate comes back with its area, listed or typed`() {
        val jenin = "\u062c\u0646\u064a\u0646" // جنين
        assertEquals(PlaceRecall.Remembered(jenin, "\u064a\u0639\u0628\u062f"), ReporterMemory(jenin, "\u064a\u0639\u0628\u062f").recall(places))
        assertEquals(PlaceRecall.Remembered(jenin, "typed hamlet"), ReporterMemory(jenin, "typed hamlet").recall(places))
        assertEquals(PlaceRecall.None, ReporterMemory().recall(places))
        assertEquals(PlaceRecall.None, ReporterMemory(governorate = jenin).recall(places))
    }

    @Test
    fun `a remembered governorate that is not one of the sixteen asks the reporter to pick again`() {
        // Typed before the list: a short form, an English name, a city in the governorate field.
        for (g in listOf("\u0631\u0627\u0645 \u0627\u0644\u0644\u0647", "Gaza", "\u0646\u0627\u0628\u0644\u0633 \u0627\u0644\u0642\u062f\u064a\u0645\u0629")) {
            assertEquals(g, PlaceRecall.PickAgain, ReporterMemory(g, "C").recall(places))
        }
        // The next send with a listed governorate replaces it, and its place is remembered from then on.
        val after = ReporterMemory("Gaza", "C").rememberSend("\u063a\u0632\u0629", "\u0627\u0644\u0631\u0645\u0627\u0644", emptyList())
        assertEquals(PlaceRecall.Remembered("\u063a\u0632\u0629", "\u0627\u0644\u0631\u0645\u0627\u0644"), after.recall(places))
    }
}
