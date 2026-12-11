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
 * ولا يُرسل مكانه «لا» للثلاثة (ذلك تصريح لم يقله المراسل). الاستثناء الوحيد [stated]: مسودة قديمة أجاب فيها المراسل عن الأسئلة
 * الثلاثة كلها قبل حذف السؤال، فجوابه تصريحٌ منه يُرسل كما هو. والمحافظة والمنطقة بلا فراغ في الطرفين.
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

    /** جواب مسودة قديمة إن اكتمل (الثلاثة مجابة)؛ وإلا null: الجواب الناقص لا يُكمَّل بتخمين. */
    fun statedFromDraft(minors: Boolean?, injured: Boolean?, graphic: Boolean?): Sensitivity? =
        if (minors != null && injured != null && graphic != null) Sensitivity(minors = minors, injured = injured, graphic = graphic) else null
}
