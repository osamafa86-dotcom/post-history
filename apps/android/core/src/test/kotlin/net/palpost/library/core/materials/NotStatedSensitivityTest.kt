package net.palpost.library.core.materials

import com.squareup.moshi.Types
import net.palpost.library.api.infrastructure.Serializer
import net.palpost.library.api.models.Material
import net.palpost.library.api.models.MaterialFile.Kind
import net.palpost.library.api.models.Sensitivity
import net.palpost.library.core.materials.Fixtures.file
import net.palpost.library.core.materials.Fixtures.material
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * ADR 0126: `sensitivity` may be `null` («not stated»: the send screen no longer asks). Only a stated «yes» veils a material (no
 * autoplay, no cloud preview, blurred until tapped); a not-stated one shows like any other, or the whole new library would be veiled.
 */
class NotStatedSensitivityTest {
    private val video = listOf(file(1, Kind.proxy, mime = "video/mp4", duration = 4_000), file(2, Kind.thumbnail))

    @Test
    fun `a material whose sensitivity is null reads from the server`() {
        val json = Serializer.moshi.adapter(Material::class.java).toJson(material(1, sensitivity = null))
        val map = Serializer.moshi.adapter<Map<String, Any?>>(Types.newParameterizedType(Map::class.java, String::class.java, Any::class.java)).fromJson(json)!!
        assertFalse("written without the key, as the server may send it", map.containsKey("sensitivity"))
        assertNull(Serializer.moshi.adapter(Material::class.java).fromJson(json)!!.sensitivity)
        val explicitNull = json.removeSuffix("}") + ""","sensitivity":null}"""
        assertNull(Serializer.moshi.adapter(Material::class.java).fromJson(explicitNull)!!.sensitivity)
    }

    @Test
    fun `not stated is not flagged, and only a stated yes is`() {
        assertFalse((null as Sensitivity?).flagged)
        assertFalse(Sensitivity(minors = false, injured = false, graphic = false).flagged)
        assertTrue(Sensitivity(minors = false, injured = false, graphic = true).flagged)
        assertFalse(material(1, sensitivity = null).isSensitive)
        assertTrue(material(2, sensitive = true).isSensitive)
    }

    @Test
    fun `a not-stated material is not veiled - its thumbnail shows, it plays at once and nothing waits for a tap`() {
        val m = material(1, files = video, sensitivity = null)
        assertFalse(PlaybackSourcePolicy.conceals(m, revealed = false))
        assertEquals(PreviewSource.Remote(Fixtures.id(1002).toString()), PlaybackSourcePolicy.thumbnail(m, null))
        val source = PlaybackSourcePolicy.player(m, null)
        assertTrue(LibraryTap.autoplays(m, MediaKind.VIDEO, source))
        assertFalse(PlaybackSourcePolicy.concealsUpload(m, batchSensitive = null))
    }

    @Test
    fun `a flagged material stays veiled as before`() {
        val m = material(2, files = video, sensitivity = Sensitivity(minors = true, injured = false, graphic = false))
        assertTrue(PlaybackSourcePolicy.conceals(m, revealed = false))
        assertEquals(PreviewSource.Unavailable, PlaybackSourcePolicy.thumbnail(m, null))
        assertFalse(LibraryTap.autoplays(m, MediaKind.VIDEO, PlaybackSourcePolicy.player(m, null)))
        assertTrue(PlaybackSourcePolicy.concealsUpload(m, batchSensitive = false))
    }

    @Test
    fun `an upload row before its material loads follows what the send recorded`() {
        // A send from the screen without the question records false: not veiled while its material loads.
        assertFalse(PlaybackSourcePolicy.concealsUpload(null, batchSensitive = false))
        // An old draft's stated yes, and a row from before the field existed, stay concealed.
        assertTrue(PlaybackSourcePolicy.concealsUpload(null, batchSensitive = true))
        assertTrue(PlaybackSourcePolicy.concealsUpload(null, batchSensitive = null))
    }
}
