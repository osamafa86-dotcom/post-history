package net.palpost.library.core.send

import net.palpost.library.api.models.MaterialType
import net.palpost.library.api.models.UploadForm
import net.palpost.library.api.models.UploadFormField
import net.palpost.library.api.models.FieldValidation
import net.palpost.library.api.models.LocalizedText
import net.palpost.library.core.places.PlaceDirectory
import net.palpost.library.core.send.SendReadiness.Reason
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SendRulesTest {
    private val places = PlaceDirectory.bundled()
    private val jenin = "\u062c\u0646\u064a\u0646" // جنين
    private val ready = SendReadiness.Snapshot(
        fileCount = 3, title = "A field title", titleMax = 74, typeCount = 1, tags = listOf("tag"), governorate = jenin, city = "C",
        places = places, form = FormState.READY,
    )

    @Test
    fun `nothing missing means no reason, and there is no sensitivity question to answer`() {
        assertNull(SendReadiness.firstReason(ready))
        assertFalse(Reason.entries.any { it.name.contains("SENSITIV") || it.name == "FOLLOWUPS" })
    }

    @Test
    fun `reasons follow the screen order`() {
        val empty = SendReadiness.Snapshot(0, "", 74, typeCount = 0, tags = emptyList(), governorate = "", city = "", places = places, form = FormState.LOADING)
        assertEquals(
            listOf(Reason.FILES, Reason.TITLE, Reason.TYPE, Reason.TAGS, Reason.PLACE, Reason.FORM_LOADING),
            SendReadiness.reasons(empty),
        )
        assertEquals(Reason.FORM_FIELDS, SendReadiness.firstReason(ready.copy(form = FormState.MISSING_FIELDS)))
        assertEquals(Reason.FORM_INVALID, SendReadiness.firstReason(ready.copy(form = FormState.INVALID_FIELDS)))
        assertEquals(Reason.FORM_UNAVAILABLE, SendReadiness.firstReason(ready.copy(form = FormState.UNAVAILABLE)))
        assertEquals(Reason.PSEUDONYM, SendReadiness.firstReason(ready.copy(pseudonymMissing = true)))
    }

    @Test
    fun `the place must be a listed governorate with an area, typed or picked`() {
        // A governorate typed before the list, or in English, stops the send until one of the sixteen is picked.
        assertEquals(Reason.PLACE, SendReadiness.firstReason(ready.copy(governorate = "\u0631\u0627\u0645 \u0627\u0644\u0644\u0647"))) // رام الله
        assertEquals(Reason.PLACE, SendReadiness.firstReason(ready.copy(governorate = "Jenin")))
        assertEquals(Reason.PLACE, SendReadiness.firstReason(ready.copy(city = "  ")))
        assertEquals(Reason.PLACE, SendReadiness.firstReason(ready.copy(city = "x".repeat(65))))
        // An area the list misses, typed as free text, sends.
        assertNull(SendReadiness.firstReason(ready.copy(city = "\u062e\u0631\u0628\u0629")))
        assertNull(SendReadiness.firstReason(ready.copy(governorate = " $jenin ")))
        assertEquals("the list is still loading", Reason.PLACE, SendReadiness.firstReason(ready.copy(places = null)))
    }

    @Test
    fun `the title must leave room for the longest suffix of the set`() {
        assertEquals(Reason.TITLE, SendReadiness.firstReason(ready.copy(title = "abcd")))
        assertEquals(Reason.TITLE, SendReadiness.firstReason(ready.copy(title = "x".repeat(81))))
        assertEquals(Reason.TITLE_TOO_LONG_FOR_SET, SendReadiness.firstReason(ready.copy(title = "x".repeat(75))))
        assertEquals(Reason.TITLE_TOO_LONG_FOR_SET, SendReadiness.firstReason(ready.copy(title = "x".repeat(74), pinnedSuffixMax = 8)))
        assertNull(SendReadiness.firstReason(ready.copy(title = "  " + "x".repeat(74) + "  ")))
    }

    @Test
    fun `a typed tag counts once committed, and one that cannot be added is named first`() {
        assertNull(SendReadiness.firstReason(ready.copy(tags = emptyList(), pendingTag = "typed")))
        assertEquals(listOf(Reason.PENDING_TAG, Reason.TAGS), SendReadiness.reasons(ready.copy(tags = emptyList(), pendingTag = "x".repeat(41))))
        assertEquals(Reason.TAGS, SendReadiness.firstReason(ready.copy(tags = emptyList())))
        assertEquals(Reason.TAGS, SendReadiness.firstReason(ready.copy(tags = listOf("a", "a"))))
    }

    private fun field(key: String, required: Boolean, validation: FieldValidation? = null) =
        UploadFormField(key = key, type = UploadFormField.Type.short_text, label = LocalizedText(key, key), required = required, validation = validation)

    @Test
    fun `the form check puts required fields first and tells missing from invalid`() {
        val form = UploadForm(
            version = 3L,
            fields = listOf(field("note", required = false, validation = FieldValidation(minLength = 4L)), field("desk", required = true)),
        )
        val empty = SendFormCheck(form, MaterialType.report, emptyMap())
        assertEquals(listOf("desk"), empty.errors.map { it.field })
        assertEquals(FormState.MISSING_FIELDS, empty.state)
        assertFalse(empty.firstIsUnderMore)
        assertTrue(empty.shownErrors(revealRequired = false).isEmpty())
        val invalid = SendFormCheck(form, MaterialType.report, mapOf("desk" to "x", "note" to "ab"))
        assertEquals(FormState.INVALID_FIELDS, invalid.state)
        assertTrue(invalid.firstIsUnderMore)
        assertEquals(listOf("note"), invalid.shownErrors(revealRequired = false).map { it.field })
        assertEquals(FormState.READY, SendFormCheck(form, MaterialType.report, mapOf("desk" to "x")).state)
    }
}
