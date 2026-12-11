package net.palpost.library.ui.send

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import net.palpost.library.R
import net.palpost.library.api.models.PlaceArea
import net.palpost.library.api.models.PlaceGovernorate
import net.palpost.library.core.places.PlaceDirectory
import net.palpost.library.core.places.PlaceRules
import net.palpost.library.ui.theme.FieldLabel
import net.palpost.library.ui.theme.InlineAlert
import net.palpost.library.ui.theme.MinTouchTarget
import net.palpost.library.ui.theme.SectionTitle
import net.palpost.library.ui.theme.Tone
import net.palpost.library.ui.theme.Vl
import net.palpost.library.ui.theme.VlIcon
import net.palpost.library.ui.theme.vlFieldColors
import net.palpost.library.ui.theme.tokens.VlBorder
import net.palpost.library.ui.theme.tokens.VlRadius
import net.palpost.library.ui.theme.tokens.VlSize
import net.palpost.library.ui.theme.tokens.VlSpace

/** The names in the interface's language: English under `values-en`, Arabic otherwise (the stored value is always `name_ar`). */
@Composable
private fun english(): Boolean = LocalConfiguration.current.locales[0]?.language == "en"

private fun PlaceGovernorate.label(english: Boolean) = if (english && nameEn.isNotBlank()) nameEn else nameAr
private fun PlaceArea.label(english: Boolean) = if (english && nameEn.isNotBlank()) nameEn else nameAr
private fun PlaceArea.other(english: Boolean) = if (english) nameAr else nameEn

/** The place as the chip shows it: the stored Arabic names, in English when the interface is English and the name is listed. */
@Composable
fun placeLabel(places: PlaceDirectory, governorate: String, area: String): String? {
    val en = english()
    val g = places.governorate(governorate)
    val a = g?.areas?.firstOrNull { it.nameAr == area.trim() }
    return listOf(g?.label(en) ?: governorate.trim(), a?.label(en) ?: area.trim()).filter { it.isNotEmpty() }.joinToString(" · ").ifEmpty { null }
}

/**
 * The place editor (ADR 0126): the governorate from the list of sixteen, then «Area» from that governorate's towns, villages and
 * camps (searchable), with «Not in the list? Type it» last for a community the list misses; a send is never blocked by the list.
 * A remembered or drafted governorate that is not one of the sixteen is shown as a request to pick again, never sent.
 */
@Composable
fun PlaceEditor(
    places: PlaceDirectory,
    governorate: String,
    area: String,
    typingArea: Boolean,
    pickAgain: Boolean,
    onGovernorate: (String) -> Unit,
    onArea: (String) -> Unit,
    onTypeArea: (String) -> Unit,
    onAreaText: (String) -> Unit,
) {
    val en = english()
    var governorateSheet by rememberSaveable { mutableStateOf(false) }
    var areaSheet by rememberSaveable { mutableStateOf(false) }
    val chosen = places.governorate(governorate)
    val listed = chosen?.areas?.firstOrNull { it.nameAr == area.trim() }
    Column(verticalArrangement = Arrangement.spacedBy(VlSpace.s3)) {
        if (pickAgain || (governorate.isNotBlank() && chosen == null)) InlineAlert(Tone.ATTENTION, stringResource(R.string.place_pick_again))
        PickerField(
            label = stringResource(R.string.material_governorate),
            value = chosen?.label(en),
            placeholder = stringResource(R.string.place_governorate_choose),
            enabled = true,
            onClick = { governorateSheet = true },
        )
        PickerField(
            label = stringResource(R.string.material_city),
            value = if (typingArea) stringResource(R.string.place_area_typed_value) else listed?.label(en),
            placeholder = stringResource(if (chosen == null) R.string.place_area_needs_governorate else R.string.place_area_choose),
            enabled = chosen != null,
            onClick = { areaSheet = true },
        )
        if (typingArea && chosen != null) {
            val tooLong = PlaceRules.check(places, governorate, area) == PlaceRules.Problem.AREA_TOO_LONG
            OutlinedTextField(
                value = area, onValueChange = onAreaText, singleLine = true, isError = tooLong,
                label = { Text(stringResource(R.string.place_area_typed)) },
                supportingText = if (tooLong) ({ Text(stringResource(R.string.place_area_too_long, PlaceRules.AREA_MAX)) }) else null,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                textStyle = Vl.text.body, colors = vlFieldColors(), shape = RoundedCornerShape(VlRadius.md), modifier = Modifier.fillMaxWidth(),
            )
        }
    }
    if (governorateSheet) GovernorateSheet(places, chosen?.nameAr, en, onPick = { governorateSheet = false; onGovernorate(it) }, onDismiss = { governorateSheet = false })
    if (areaSheet && chosen != null) AreaSheet(
        places, chosen, if (typingArea) null else listed?.nameAr, en,
        onPick = { areaSheet = false; onArea(it) },
        onType = { areaSheet = false; onTypeArea(it) },
        onDismiss = { areaSheet = false },
    )
}

/** A field that opens a list: its label above, the chosen value (or what to do) inside, and a chevron; a button for TalkBack. */
@Composable
private fun PickerField(label: String, value: String?, placeholder: String, enabled: Boolean, onClick: () -> Unit) {
    val c = Vl.colors
    val shape = RoundedCornerShape(VlRadius.md)
    Column(verticalArrangement = Arrangement.spacedBy(VlSpace.s2)) {
        FieldLabel(label)
        Row(
            Modifier.fillMaxWidth().heightIn(min = VlSize.fieldMin).clip(shape).background(if (enabled) c.bgRaised else c.bgSunken)
                .border(VlBorder.field, c.borderEdge, shape).clickable(enabled = enabled, onClick = onClick)
                .semantics(mergeDescendants = true) { role = Role.Button; contentDescription = label; stateDescription = value ?: placeholder }
                .padding(horizontal = VlSpace.s4, vertical = VlSpace.s3),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VlSpace.s3),
        ) {
            Text(
                value ?: placeholder, style = Vl.text.body, color = if (value != null) c.textPrimary else c.textSecondary,
                maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
            )
            Icon(Icons.Outlined.ExpandMore, contentDescription = null, tint = c.textSecondary, modifier = Modifier.size(VlIcon.md))
        }
    }
}

/** The sixteen governorates, West Bank then Gaza Strip, each under its heading, in the list's order. */
@Composable
private fun GovernorateSheet(places: PlaceDirectory, selected: String?, en: Boolean, onPick: (String) -> Unit, onDismiss: () -> Unit) {
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val westBank = stringResource(R.string.place_region_west_bank)
    val gaza = stringResource(R.string.place_region_gaza_strip)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheet, containerColor = Vl.colors.bgBase) {
        val groups = places.governorates.groupBy { it.region }
        LazyColumn(Modifier.fillMaxWidth().padding(horizontal = VlSpace.s5), verticalArrangement = Arrangement.spacedBy(VlSpace.s1)) {
            item { Text(stringResource(R.string.place_governorate_choose), style = Vl.text.headline, color = Vl.colors.textPrimary, modifier = Modifier.padding(bottom = VlSpace.s3).semantics { heading() }) }
            for ((region, list) in groups) {
                item(key = "region-${region.value}") {
                    // By contract value, so a region a newer list adds still shows (under no heading of its own).
                    val heading = when (region.value) { "west_bank" -> westBank; "gaza_strip" -> gaza; else -> null }
                    if (heading != null) SectionTitle(heading, Modifier.padding(top = VlSpace.s4))
                }
                items(list, key = { it.code }) { g ->
                    ChoiceRow(g.label(en), null, g.nameAr == selected) { onPick(g.nameAr) }
                }
            }
            item { Spacer(Modifier.height(VlSpace.s6)) }
        }
    }
}

/**
 * The areas of the chosen governorate: a search field over the Arabic and English names ([PlaceDirectory.search]), the matches in
 * the list's order with their kind, then «Not in the list? Type it», which carries what was typed into the free-text field.
 */
@Composable
private fun AreaSheet(
    places: PlaceDirectory, governorate: PlaceGovernorate, selected: String?, en: Boolean,
    onPick: (String) -> Unit, onType: (String) -> Unit, onDismiss: () -> Unit,
) {
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var query by rememberSaveable { mutableStateOf("") }
    val matches = remember(places, governorate.nameAr, query) { places.search(governorate.nameAr, query) }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheet, containerColor = Vl.colors.bgBase) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.9f).padding(horizontal = VlSpace.s5), verticalArrangement = Arrangement.spacedBy(VlSpace.s3)) {
            Text(
                stringResource(R.string.place_area_in, governorate.label(en)), style = Vl.text.headline, color = Vl.colors.textPrimary,
                modifier = Modifier.semantics { heading() },
            )
            OutlinedTextField(
                value = query, onValueChange = { query = it }, singleLine = true,
                placeholder = { Text(stringResource(R.string.place_area_search)) },
                leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null) },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                textStyle = Vl.text.body, colors = vlFieldColors(), shape = RoundedCornerShape(VlRadius.md), modifier = Modifier.fillMaxWidth(),
            )
            LazyColumn(Modifier.fillMaxWidth().weight(1f), verticalArrangement = Arrangement.spacedBy(VlSpace.s1)) {
                if (matches.isEmpty()) item {
                    Text(stringResource(R.string.place_area_none), style = Vl.text.caption, color = Vl.colors.textSecondary, modifier = Modifier.padding(vertical = VlSpace.s3))
                }
                items(matches, key = { "${it.code}-${it.nameAr}" }) { a ->
                    val detail = listOfNotNull(kindText(a.kind), a.other(en).takeIf { it.isNotBlank() }).joinToString(" · ").ifEmpty { null }
                    ChoiceRow(a.label(en), detail, a.nameAr == selected) { onPick(a.nameAr) }
                }
                item {
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = MinTouchTarget).clip(RoundedCornerShape(VlRadius.sm)).clickable { onType(query.trim()) }
                            .semantics(mergeDescendants = true) { role = Role.Button }.padding(vertical = VlSpace.s3),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VlSpace.s3),
                    ) {
                        Icon(Icons.Outlined.Edit, contentDescription = null, tint = Vl.colors.textBrand, modifier = Modifier.size(VlIcon.md))
                        Text(stringResource(R.string.place_area_other), style = Vl.text.body, color = Vl.colors.textBrand)
                    }
                }
                item { Spacer(Modifier.height(VlSpace.s6)) }
            }
        }
    }
}

/** One choice of a list: its name, a second line when there is one, and a check on the chosen one («selected» for TalkBack). */
@Composable
private fun ChoiceRow(title: String, detail: String?, chosen: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = MinTouchTarget).clip(RoundedCornerShape(VlRadius.sm)).clickable(onClick = onClick)
            .semantics(mergeDescendants = true) { role = Role.RadioButton; selected = chosen }.padding(vertical = VlSpace.s3),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VlSpace.s3),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(VlSpace.s1)) {
            Text(title, style = Vl.text.body, color = Vl.colors.textPrimary, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (detail != null) Text(detail, style = Vl.text.caption, color = Vl.colors.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (chosen) Icon(Icons.Outlined.Check, contentDescription = null, tint = Vl.colors.textBrand, modifier = Modifier.size(VlIcon.md))
    }
}

/** The kind's word, by contract value (a kind a newer list adds shows without one). */
@Composable
private fun kindText(kind: PlaceArea.Kind): String? = when (kind.value) {
    "city" -> R.string.place_kind_city
    "town" -> R.string.place_kind_town
    "village" -> R.string.place_kind_village
    "camp" -> R.string.place_kind_camp
    else -> null
}?.let { stringResource(it) }
