package net.palpost.library.core.places

import net.palpost.library.api.models.PlaceArea
import net.palpost.library.api.models.PlaceGovernorate

/** Small places lists in the contract's shape (`contracts/schemas/places.json`) for the tests. */
internal object PlacesFixtures {
    fun area(nameAr: String, nameEn: String, kind: PlaceArea.Kind, code: String? = null) = PlaceArea(nameAr = nameAr, nameEn = nameEn, kind = kind, code = code)

    fun governorate(code: String, nameAr: String, nameEn: String, region: PlaceGovernorate.Region, vararg areas: PlaceArea) =
        PlaceGovernorate(code = code, nameAr = nameAr, nameEn = nameEn, region = region, areas = areas.toList())
}
