package net.palpost.library.core.materials

import net.palpost.library.api.models.MaterialFile
import net.palpost.library.api.models.MaterialType
import net.palpost.library.api.models.Priority
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneOffset

/** Home as a visual library for every role (ADR 0125): the rows, who sees the send button, and playing from the first tap. */
class LibraryTest {
    private val now = Fixtures.t0.plusDays(1).toInstant().toEpochMilli()
    private val zone = ZoneOffset.UTC
    private val video: (net.palpost.library.api.models.Material) -> MediaKind = { MediaKind.VIDEO }

    @Test
    fun `the rows are the three rows then the groups, each id once`() {
        val urgent = Fixtures.material(3, types = setOf(MaterialType.breaking), priority = Priority.urgent)
        val photo = Fixtures.material(2, types = setOf(MaterialType.photos))
        val report = Fixtures.material(1, types = setOf(MaterialType.report))
        val rows = LibraryHome.rows(listOf(report, photo, urgent), GalleryGrouping.TYPE, nowMs = now, zone = zone, kind = video)
        assertEquals(
            listOf("shelf:LATEST", "shelf:BREAKING", "shelf:PHOTO_STORIES", "type:breaking", "type:photos", "type:report"),
            rows.map { it.id },
        )
        assertEquals(listOf(urgent.id, photo.id, report.id), rows[0].materials.map { it.id })
        assertEquals("row ids are unique, so «See all» finds its row", rows.size, rows.map { it.id }.toSet().size)
        assertEquals(2, LibraryHome.CARDS_PER_ROW)
        assertEquals("4:5", 0.8f, LibraryHome.CARD_ASPECT, 0.0001f)
    }

    @Test
    fun `another chip shows the groups alone and an empty library has no rows`() {
        val urgent = Fixtures.material(2, priority = Priority.urgent)
        val calm = Fixtures.material(1)
        val rows = LibraryHome.rows(listOf(urgent, calm), GalleryGrouping.COVERAGE, GalleryFilter(quick = GalleryQuickFilter.URGENT), now, zone, video)
        assertEquals("no rows above the groups with another chip", listOf(MaterialGallery.groupId(urgent, GalleryGrouping.COVERAGE)), rows.map { it.id })
        assertTrue(LibraryHome.rows(emptyList(), GalleryGrouping.COVERAGE, nowMs = now, zone = zone, kind = video).isEmpty())
    }

    @Test
    fun `See all opens the whole row by its id`() {
        val many = (1..20).map { Fixtures.material(it, types = setOf(MaterialType.report)) }
        val latest = LibraryHome.row("shelf:LATEST", many, GalleryGrouping.TYPE, nowMs = now, zone = zone, kind = video)
        assertEquals(MaterialGallery.LATEST_COUNT, latest?.materials?.size)
        val group = LibraryHome.row("type:report", many, GalleryGrouping.TYPE, nowMs = now, zone = zone, kind = video)
        assertEquals("the group's grid holds every loaded material", 20, group?.materials?.size)
        assertNull(LibraryHome.row("type:aerial", many, GalleryGrouping.TYPE, nowMs = now, zone = zone, kind = video))
    }

    @Test
    fun `only a reporter sees the send button, and the title says whose library it is`() {
        assertEquals(LibraryHeader(showsSend = true, title = LibraryTitle.MY_MATERIALS), LibraryHome.header(listOf("reporter")))
        assertEquals(LibraryHeader(showsSend = false, title = LibraryTitle.LIBRARY), LibraryHome.header(listOf("supervisor")))
        assertTrue(LibraryHome.header(listOf("editor_in_chief", "reporter")).showsSend)
        assertFalse(LibraryHome.header(emptyList()).showsSend)
        assertTrue("before the roles are known, as on iOS", LibraryHome.header(null).showsSend)
    }

    @Test
    fun `a tap plays a video at once, never a sensitive one nor one with nothing to play`() {
        val ready = Fixtures.material(1, files = listOf(Fixtures.file(1, MaterialFile.Kind.proxy, mime = "video/mp4", duration = 4_000)))
        val source = PlaybackSourcePolicy.player(ready, null)
        assertNotEquals(PlaybackSource.Unavailable, source)
        assertTrue(LibraryTap.autoplays(ready, MediaKind.VIDEO, source))

        val sensitive = Fixtures.material(2, sensitive = true, files = listOf(Fixtures.file(2, MaterialFile.Kind.proxy, mime = "video/mp4", duration = 4_000)))
        assertFalse("a sensitive material stays under its cover until an explicit reveal",
            LibraryTap.autoplays(sensitive, MediaKind.VIDEO, PlaybackSourcePolicy.player(sensitive, null)))

        val processing = Fixtures.material(3, files = listOf(Fixtures.file(3, MaterialFile.Kind.original, MaterialFile.State.received, mime = "video/mp4")))
        assertEquals(PlaybackSource.Unavailable, PlaybackSourcePolicy.player(processing, null))
        assertFalse("nothing to play yet: the details as today", LibraryTap.autoplays(processing, MediaKind.VIDEO, PlaybackSource.Unavailable))

        val photo = Fixtures.material(4, types = setOf(MaterialType.photos), files = listOf(Fixtures.file(4, MaterialFile.Kind.original, mime = "image/jpeg")))
        assertFalse("a photo shows at once in the details; nothing to play", LibraryTap.autoplays(photo, MediaKind.PHOTO, source))
    }
}
