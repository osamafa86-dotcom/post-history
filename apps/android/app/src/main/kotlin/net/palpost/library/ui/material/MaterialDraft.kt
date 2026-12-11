package net.palpost.library.ui.material

import com.squareup.moshi.Types
import net.palpost.library.api.infrastructure.Serializer

/**
 * A send draft as it is kept on the phone (`Save draft`, spec A1): the fixed fields, the office form's values and
 * the picked originals' URIs, by contract values so a draft survives app updates. Attachment fields of the office
 * form are not kept: their files must be picked again (their read grant may not outlive the draft).
 *
 * v1 kept one original (`originalUri` and its siblings); v2 keeps a list (`files`), each entry with the per-file
 * material key, the id of its material once created, and its numbering (see [PickedOriginal]); those four read as
 * null when absent. v3 (the one send screen, ADR 0088) added [tags], the one sensitivity answer `gate` and each file's filming time.
 * v4 (ADR 0126) asks no sensitivity question: [gate], [minors], [injured] and [graphic] are only what an older draft recorded, kept
 * and sent as the reporter stated it (`MaterialRequests.statedFromDraft`); a draft from the screen without the question has none. [fromJson] reads every version, so a draft saved before multi-pick opens with its one file (and,
 * with no key of its own, takes the draft-level key: [PickedFiles.stampKeys]). No Room migration is needed: the
 * table holds JSON text.
 */
data class MaterialDraft(
    val title: String = "",
    val types: List<String> = emptyList(),
    val governorate: String = "",
    val city: String = "",
    val priority: String = "normal",
    val minors: Boolean? = null,
    val injured: Boolean? = null,
    val graphic: Boolean? = null,
    val displayMode: String = "network",
    val pseudonym: String = "",
    val values: Map<String, Any?> = emptyMap(),
    val files: List<PickedOriginal> = emptyList(),
    val step: Int = 1,
    val tags: List<String> = emptyList(),
    /** An older draft's answer to the sensitivity question: `no`, `yes`, or null (none recorded, or a v4 draft without one). */
    val gate: String? = null,
) {
    fun toJson(): String = adapter.toJson(
        mapOf(
            "v" to 4, "title" to title, "tags" to tags, "gate" to gate, "types" to types, "governorate" to governorate, "city" to city, "priority" to priority,
            "minors" to minors, "injured" to injured, "graphic" to graphic, "displayMode" to displayMode, "pseudonym" to pseudonym,
            "values" to values, "files" to files.map { f ->
                mapOf("uri" to f.uri, "name" to f.name, "size" to f.sizeBytes, "mime" to f.mimeType, "materialKey" to f.materialKey, "materialId" to f.createdMaterialId, "pos" to f.position, "of" to f.total, "shotAt" to f.capturedAtEpochMs)
            },
            "step" to step,
        ),
    )

    companion object {
        private val adapter = Serializer.moshi.adapter<Map<String, Any?>>(Types.newParameterizedType(Map::class.java, String::class.java, Any::class.java)).serializeNulls()

        @Suppress("UNCHECKED_CAST")
        fun fromJson(json: String): MaterialDraft? = runCatching {
            val m = adapter.fromJson(json) ?: return null
            MaterialDraft(
                title = m["title"] as? String ?: "",
                types = (m["types"] as? List<*>)?.filterIsInstance<String>().orEmpty(),
                governorate = m["governorate"] as? String ?: "",
                city = m["city"] as? String ?: "",
                priority = m["priority"] as? String ?: "normal",
                minors = m["minors"] as? Boolean, injured = m["injured"] as? Boolean, graphic = m["graphic"] as? Boolean,
                displayMode = m["displayMode"] as? String ?: "network",
                pseudonym = m["pseudonym"] as? String ?: "",
                values = (m["values"] as? Map<String, Any?>).orEmpty(),
                files = readFiles(m),
                step = (m["step"] as? Number)?.toInt()?.coerceIn(1, 4) ?: 1,
                tags = (m["tags"] as? List<*>)?.filterIsInstance<String>().orEmpty(),
                gate = (m["gate"] as? String)?.takeIf { it == "no" || it == "yes" },
            )
        }.getOrNull()

        /** `files` (v2) when present; otherwise the single original of a v1 draft. Unreadable entries are skipped, the cap holds. */
        @Suppress("UNCHECKED_CAST")
        private fun readFiles(m: Map<String, Any?>): List<PickedOriginal> {
            val list = m["files"] as? List<*>
            if (list != null) {
                return list.mapNotNull { e ->
                    val f = e as? Map<String, Any?> ?: return@mapNotNull null
                    val uri = (f["uri"] as? String)?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
                    PickedOriginal(
                        uri, f["name"] as? String ?: "original", (f["size"] as? Number)?.toLong() ?: 0, f["mime"] as? String,
                        materialKey = (f["materialKey"] as? String)?.takeIf { it.isNotBlank() }, createdMaterialId = (f["materialId"] as? String)?.takeIf { it.isNotBlank() },
                        position = (f["pos"] as? Number)?.toInt()?.takeIf { it >= 1 }, total = (f["of"] as? Number)?.toInt()?.takeIf { it >= 1 },
                        capturedAtEpochMs = (f["shotAt"] as? Number)?.toLong(),
                    )
                }.distinctBy { it.uri }.take(PickedFiles.MAX)
            }
            val legacy = (m["originalUri"] as? String)?.takeIf { it.isNotBlank() } ?: return emptyList()
            return listOf(PickedOriginal(legacy, m["originalName"] as? String ?: "original", (m["originalSize"] as? Number)?.toLong() ?: 0, m["originalMime"] as? String))
        }
    }
}
