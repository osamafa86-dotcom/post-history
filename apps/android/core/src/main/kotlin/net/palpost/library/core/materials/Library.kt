package net.palpost.library.core.materials

import net.palpost.library.api.models.Material
import java.time.ZoneId

// Home is a visual library for every role (ADR 0125, the owner's call of 2026-12-10; the same rule as iOS `LibraryHome`): the
// header, then the chips, then sideways rows of two whole cards per screen width (latest, breaking and photo stories with «All»,
// then the groups). «See all» at the head of each row opens its whole grid.

/** A row of the home library: one of the three rows (with the «All» chip), or a group by coverage title or by type. */
sealed interface LibraryRow {
    /** Stable across refreshes; the «See all» link carries it to the row's grid. */
    val id: String
    val materials: List<Material>

    data class Shelf(val shelf: GalleryShelf) : LibraryRow {
        override val id: String get() = shelf.id
        override val materials: List<Material> get() = shelf.materials
    }

    data class Group(val section: GallerySection) : LibraryRow {
        override val id: String get() = section.id
        override val materials: List<Material> get() = section.materials
    }
}

/** The library's title: «My materials» for a reporter, «Library» for anyone else. */
enum class LibraryTitle { MY_MATERIALS, LIBRARY }

/** What sits above the library for an account: the «Send from the field» button and drafts (a reporter's), and the title. */
data class LibraryHeader(val showsSend: Boolean, val title: LibraryTitle)

object LibraryHome {
    /** Two whole cards per screen width in each row: (width − the two margins − the gap) ÷ 2. */
    const val CARDS_PER_ROW = 2

    /** The card's width ÷ height, 4:5: a 9:16 card at half a phone's width is too tall for two rows on one screen. */
    const val CARD_ASPECT = 4f / 5f

    /** The home rows in order: the three rows (with «All» alone, [MaterialGallery.shelves]), then the groups. An empty row is left out. */
    fun rows(
        items: List<Material>, grouping: GalleryGrouping, filter: GalleryFilter = GalleryFilter(), nowMs: Long = System.currentTimeMillis(),
        zone: ZoneId = ZoneId.systemDefault(), kind: (Material) -> MediaKind,
    ): List<LibraryRow> =
        MaterialGallery.shelves(items, filter, nowMs, zone, kind).map { LibraryRow.Shelf(it) } +
            MaterialGallery.sections(items, grouping, filter, nowMs, zone, kind).map { LibraryRow.Group(it) }

    /** One row by its id, for its «See all» grid, with the grouping and the filter it was opened with. */
    fun row(
        id: String, items: List<Material>, grouping: GalleryGrouping, filter: GalleryFilter = GalleryFilter(),
        nowMs: Long = System.currentTimeMillis(), zone: ZoneId = ZoneId.systemDefault(), kind: (Material) -> MediaKind,
    ): LibraryRow? = rows(items, grouping, filter, nowMs, zone, kind).firstOrNull { it.id == id }

    /**
     * A reporter sees the send button, the drafts and «My materials»; anyone else «Library» with no button and no large note (its line
     * is in Settings). [roles] are the contract values from `GET /auth/me`; before they are known (null) the button shows, as on iOS,
     * and the server still refuses an upload from an account that is not a reporter.
     */
    fun header(roles: List<String>?): LibraryHeader {
        val canSend = roles?.contains("reporter") ?: true
        return LibraryHeader(canSend, if (canSend) LibraryTitle.MY_MATERIALS else LibraryTitle.LIBRARY)
    }
}

/** A card's tap in the library opens the material and plays it from that first tap (ADR 0125). */
object LibraryTap {
    /**
     * A video starts at once, with sound, since the viewer tapped it; a photo shows at once in the details as before. A sensitive one
     * never starts: it stays under its cover until an explicit reveal (CLAUDE.md §5). One with nothing to play opens the details as today.
     */
    fun autoplays(m: Material, kind: MediaKind, source: PlaybackSource): Boolean =
        kind == MediaKind.VIDEO && source != PlaybackSource.Unavailable && !PlaybackSourcePolicy.conceals(m, revealed = false)
}
