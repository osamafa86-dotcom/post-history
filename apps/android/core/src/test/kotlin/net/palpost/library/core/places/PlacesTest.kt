package net.palpost.library.core.places

import net.palpost.library.api.models.PlaceArea
import net.palpost.library.api.models.PlaceGovernorate
import net.palpost.library.api.models.Places
import net.palpost.library.core.places.PlaceRules.Problem
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlacesTest {
    /** A small list in the contract's shape: two governorates whose areas share no name, sorted by Arabic name. */
    private val sample = PlaceDirectory(
        Places(
            version = "2026-12-11", source = "sample",
            governorates = listOf(
                PlacesFixtures.governorate(
                    "PS0101", "جنين", "Jenin", PlaceGovernorate.Region.west_bank,
                    PlacesFixtures.area("اليامون", "Al Yamun", PlaceArea.Kind.town), // اليامون
                    PlacesFixtures.area("جنين", "Jenin", PlaceArea.Kind.city), // جنين
                    PlacesFixtures.area("مخيم جنين", "Jenin Camp", PlaceArea.Kind.camp), // مخيم جنين
                    PlacesFixtures.area("يعبد", "Ya'bad", PlaceArea.Kind.town), // يعبد
                ),
                PlacesFixtures.governorate(
                    "PS0201", "أريحا", "Jericho", PlaceGovernorate.Region.west_bank, // أريحا
                    PlacesFixtures.area("أريحا", "Jericho", PlaceArea.Kind.city),
                    PlacesFixtures.area("مخيم عقبة جبر", "Aqbat Jabr Camp", PlaceArea.Kind.camp), // مخيم عقبة جبر
                ),
            ),
        ),
    )
    private val jenin = "جنين"
    private val jericho = "أريحا"

    @Test
    fun `the bundled snapshot is the contract's list of sixteen governorates, eleven in the West Bank and five in Gaza`() {
        val bundled = PlaceDirectory.bundled()
        assertEquals(16, bundled.governorates.size)
        assertEquals(11, bundled.governorates.count { it.region == PlaceGovernorate.Region.west_bank })
        assertEquals(5, bundled.governorates.count { it.region == PlaceGovernorate.Region.gaza_strip })
        assertEquals(16, bundled.governorates.map { it.nameAr }.toSet().size)
        assertTrue("every governorate has areas to pick from", bundled.governorates.all { it.areas.isNotEmpty() })
        // Names the coordinator's brief fixes: the canonical PCBS names, not the short forms people type.
        assertTrue(bundled.isGovernorate("جنين")) // جنين
        assertTrue(bundled.isGovernorate("رام الله والبيرة")) // رام الله والبيرة
        assertTrue(bundled.isGovernorate("غزة")) // غزة
        assertFalse(bundled.isGovernorate("رام الله")) // رام الله
        assertFalse(bundled.isGovernorate("Gaza"))
    }

    @Test
    fun `the place is a listed governorate and an area of one to sixty-four characters, listed or typed`() {
        assertEquals(Problem.GOVERNORATE_MISSING, PlaceRules.check(sample, "  ", "x"))
        assertEquals(Problem.GOVERNORATE_UNLISTED, PlaceRules.check(sample, "Jenin", "x")) // the stored value is the Arabic name
        assertEquals(Problem.GOVERNORATE_UNLISTED, PlaceRules.check(sample, "نابلس", "x")) // not in this list
        assertEquals(Problem.AREA_MISSING, PlaceRules.check(sample, jenin, " "))
        assertNull(PlaceRules.check(sample, " $jenin ", "يعبد"))
        // A community the list misses is typed and sent as it is: the list never blocks a send.
        assertNull(PlaceRules.check(sample, jenin, "خربة صغيرة"))
        assertNull(PlaceRules.check(sample, jenin, "ب".repeat(64)))
        assertEquals(Problem.AREA_TOO_LONG, PlaceRules.check(sample, jenin, "ب".repeat(65)))
        // Counted in code points, as the contract's maxLength: 64 characters outside the basic plane still fit.
        assertNull(PlaceRules.check(sample, jenin, "🏠".repeat(64)))
        assertTrue(sample.isListedArea(jenin, "يعبد"))
        assertFalse(sample.isListedArea(jericho, "يعبد"))
    }

    @Test
    fun `areas come from the chosen governorate only, in the list's order`() {
        assertEquals(listOf("Al Yamun", "Jenin", "Jenin Camp", "Ya'bad"), sample.areas(jenin).map { it.nameEn })
        assertEquals(listOf("Jericho", "Aqbat Jabr Camp"), sample.areas(jericho).map { it.nameEn })
        assertEquals(emptyList<PlaceArea>(), sample.areas("رام الله"))
        assertEquals(emptyList<PlaceArea>(), sample.search("", "جنين"))
        assertTrue("another governorate's areas never show", sample.search(jericho, "جنين").isEmpty())
    }

    @Test
    fun `search folds Arabic spelling, ignores English case, and puts word starts before inner matches`() {
        assertEquals(sample.areas(jenin), sample.search(jenin, "  "))
        // «مخيم» names the camps; «جنين» starts the city's name and a word of the camp's, so both come in the list's order.
        assertEquals(listOf("Jenin Camp"), sample.search(jenin, "مخيم").map { it.nameEn })
        assertEquals(listOf("Jenin", "Jenin Camp"), sample.search(jenin, "جني").map { it.nameEn })
        // The article is skipped at a word start: «يامون» finds «اليامون».
        assertEquals(listOf("Al Yamun"), sample.search(jenin, "يامون").map { it.nameEn })
        // Hamza forms fold: «اريحا» finds «أريحا».
        assertEquals(listOf("Jericho"), sample.search(jericho, "اريحا").map { it.nameEn })
        // English, any case; an inner match comes after the word starts.
        assertEquals(listOf("Jenin", "Jenin Camp"), sample.search(jenin, "JEN").map { it.nameEn })
        assertEquals(listOf("Aqbat Jabr Camp"), sample.search(jericho, "jabr").map { it.nameEn })
        assertEquals(listOf("Ya'bad"), sample.search(jenin, "bad").map { it.nameEn })
        assertTrue(sample.search(jenin, "قلقيلية").isEmpty()) // قلقيلية
    }

    @Test
    fun `a document with no governorates, a nameless or a repeated one is not a list`() {
        assertNull(PlaceDirectory.parse("""{"version":"2026-12-11","source":"s","governorates":[]}"""))
        assertNull(PlaceDirectory.parse("not json"))
        val one = PlacesFixtures.governorate("PS0101", jenin, "Jenin", PlaceGovernorate.Region.west_bank, PlacesFixtures.area(jenin, "Jenin", PlaceArea.Kind.city))
        assertFalse(PlaceDirectory.usable(Places("2026-12-11", "s", listOf(one, one))))
        assertFalse(PlaceDirectory.usable(Places("2026-12-11", "s", listOf(one.copy(nameAr = " ")))))
        assertTrue(PlaceDirectory.usable(Places("2026-12-11", "s", listOf(one))))
        assertEquals(sample.document, PlaceDirectory.parse(PlaceDirectory.toJson(sample.document))!!.document)
    }
}
