package net.palpost.library.core.send

import net.palpost.library.api.models.DisplayName
import net.palpost.library.api.models.GpsPoint
import net.palpost.library.api.models.MaterialCreate
import net.palpost.library.api.models.MaterialType
import net.palpost.library.api.models.Priority
import net.palpost.library.api.models.Sensitivity
import java.time.OffsetDateTime

/**
 * طلب إنشاء مادة من شاشة الإرسال الواحدة. لا سؤال حساسية فيها بعد ADR 0126: `sensitivity` يغيب عن الطلب فيعني «لم تُحدَّد»،
 * ولا يُرسل مكانه «لا» للثلاثة (ذلك تصريح لم يقله المراسل). الاستثناء الوحيد [stated]: مسودة حُفظت قبل حذف السؤال وفيها جواب
 * المراسل، فيُرسل كما صرّح به ([statedFromDraft]، قرار المنسّق 2026-12-11). والمحافظة والمنطقة بلا فراغ في الطرفين.
 */
object MaterialRequests {
    fun create(
        title: String,
        types: Set<MaterialType>,
        governorate: String,
        area: String,
        priority: Priority,
        displayName: DisplayName,
        formVersion: Long,
        dynamicFields: Map<String, Any>,
        shotAt: OffsetDateTime?,
        gps: GpsPoint?,
        tags: Set<String>?,
        stated: Sensitivity? = null,
    ): MaterialCreate = MaterialCreate(
        title = title, materialTypes = types, governorate = governorate.trim(), city = area.trim(), priority = priority,
        sensitivity = stated, displayName = displayName, formVersion = formVersion, dynamicFields = dynamicFields,
        shotAt = shotAt, gps = gps, tags = tags,
    )

    /**
     * جواب مسودة قديمة كما سجّله المراسل (قرار المنسّق 2026-12-11)، بقاعدة الشاشة السابقة نفسها (`gate` المسجَّل، وإلا ما تقتضيه
     * الأجوبة الثلاثة):
     *  - لا جواب مسجَّل (لا `gate` والثلاثة فارغة): null، فيغيب `sensitivity` («لم تُحدَّد»).
     *  - «لا»: الثلاثة `false` كما كتبتها الشاشة السابقة عند «لا».
     *  - «نعم»: الأعلام كما أُجيبت، وما لم يُجب منها بعد «نعم» يُرسل `true`: المراسل قال إن فيها ما يُحجب، فلا يُكتب عنه «لا» لم يقلها،
     *    والوسم أحوط (حجب، ومسار محلي، وخارج الكتالوج حتى يصحّحه المكتب بـ `PATCH`).
     *  - علمٌ `true` يجعل الجواب «نعم» ولو سُجّل `gate` «لا» (الشاشة السابقة كانت تثبّت «نعم» عند أي جواب تابع).
     */
    fun statedFromDraft(gate: String?, minors: Boolean?, injured: Boolean?, graphic: Boolean?): Sensitivity? {
        val flags = listOf(minors, injured, graphic)
        val yes = flags.any { it == true } || gate == "yes" || (gate == null && flags.any { it != null } && !flags.all { it == false })
        val no = !yes && (gate == "no" || (flags.all { it == false }))
        return when {
            yes -> Sensitivity(minors = minors ?: true, injured = injured ?: true, graphic = graphic ?: true)
            no -> Sensitivity(minors = false, injured = false, graphic = false)
            else -> null
        }
    }

    /** `gate` كما تكتبه المسودة لجواب مسجَّل: «yes» للموسومة و«no» لغيرها، ولا شيء بلا جواب. */
    fun gateOf(stated: Sensitivity?): String? = stated?.let { if (it.minors || it.injured || it.graphic) "yes" else "no" }
}
