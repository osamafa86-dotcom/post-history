"use client";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { messages, type Locale } from "@/lib/i18n";
import { areaOf, exactArea, governorateOf, matchAreas, type PlaceArea, type Places } from "@/lib/places";

export type PlaceValue = { governorate: string; city: string };
type FieldProps = Record<string, unknown>;
const shownAreas = 50;

/**
 * المحافظة ثم «المنطقة» من القائمة المرجعية (ADR 0126، قرار المالك 2026-12-11): المحافظة من قائمة لا كتابة، والمنطقة بحثٌ في بلدات
 * المحافظة المختارة وقراها ومخيماتها، وفي آخر القائمة «غير موجودة في القائمة؟ اكتبها» فيُكتب الاسم حرًّا (القوائم قد تفوتها تجمعات صغيرة،
 * فلا يُمنع إرسال بسببها). القيمة المرسلة `name_ar` كما في القائمة، أو النص المكتوب. قيمة قديمة ليست في القائمة تبقى ظاهرة مسمّاة كذلك
 * ولا تُمحى بصمت. المكوّن نفسه في الرفع من الحاسوب وتعديل صاحب المادة.
 */
export function PlacePicker({ locale, places, failed, retry, value, onChange, fieldProps, errors, required = true }: {
  locale: Locale; places: Places | null; failed: boolean; retry: () => void; value: PlaceValue; onChange: (value: PlaceValue) => void;
  fieldProps?: { governorate?: FieldProps; city?: FieldProps }; errors?: { governorate?: ReactNode; city?: ReactNode }; required?: boolean;
}) {
  const m = messages[locale], p = m.places;
  return <>
    <div className="upload-field"><label>{p.governorate}
      <GovernorateSelect locale={locale} places={places} value={value.governorate} required={required} aria-label={p.governorate} placeholder={places ? p.chooseGovernorate : failed ? p.loadFailed : p.loading}
        onChange={governorate => onChange({ governorate, city: governorate === value.governorate ? value.city : "" })} {...fieldProps?.governorate} /></label>
      {errors?.governorate}
      {failed && !places && <p className="field-hint error" role="alert" data-testid="places-failed">{p.loadFailed} <button type="button" className="link-button" onClick={retry}>{m.retry}</button></p>}
    </div>
    <AreaField locale={locale} places={places} value={value} onChange={city => onChange({ governorate: value.governorate, city })} required={required} fieldProps={fieldProps?.city} error={errors?.city} />
  </>;
}

/** قائمة المحافظات الست عشرة بمنطقتيهما؛ والقيمة القديمة التي ليست فيها خيارٌ مسمّى «ليست في القائمة». */
export function GovernorateSelect({ locale, places, value, onChange, placeholder, required, ...rest }: { locale: Locale; places: Places | null; value: string; onChange: (value: string) => void; placeholder: string; required?: boolean } & FieldProps) {
  return <select value={value} required={required} disabled={!places && !value} onChange={event => onChange(event.target.value)} {...rest}>
    {governorateOptions(locale, places, value, placeholder)}
  </select>;
}

/**
 * مرشّح المحافظة في نموذج غير متحكَّم به (الوارد): «الكل» ثم القائمة؛ يُعاد رسمه حين تصل القائمة فتُطبَّق القيمة الحالية. `aria-label`
 * يسمّيه باسم حقله وحده: القائمة داخل `label` يدخل خيارها المختار في اسمها المحسوب.
 */
export function GovernorateFilter({ locale, places, name, defaultValue, allLabel, label }: { locale: Locale; places: Places | null; name: string; defaultValue: string; allLabel: string; label: string }) {
  return <select key={places ? "list" : "wait"} name={name} defaultValue={defaultValue} aria-label={label}>{governorateOptions(locale, places, defaultValue, allLabel)}</select>;
}

function governorateOptions(locale: Locale, places: Places | null, value: string, first: string) {
  const p = messages[locale].places, legacy = !!value && (!places || !governorateOf(places, value));
  return <>
    <option value="">{first}</option>
    {legacy && <option value={value}>{places ? p.notInList.replace("{name}", value) : value}</option>}
    {places && (["west_bank", "gaza_strip"] as const).map(region => <optgroup key={region} label={p.regions[region]}>
      {places.governorates.filter(g => g.region === region).map(g => <option key={g.name_ar} value={g.name_ar}>{locale === "en" ? g.name_en : g.name_ar}</option>)}
    </optgroup>)}
  </>;
}

/**
 * «المنطقة»: صندوق بحث بقائمة (combobox) لمناطق المحافظة، يطابق الاسم العربي أو الإنجليزي، والمكتوب المطابق تمامًا يُقبل اختيارًا. بلا
 * اختيار من القائمة أو «اكتبها» تبقى القيمة فارغة فيقول النموذج «اختر المنطقة». الأسهم تتنقّل وEnter يختار وEscape يغلق.
 */
function AreaField({ locale, places, value, onChange, required, fieldProps, error }: { locale: Locale; places: Places | null; value: PlaceValue; onChange: (city: string) => void; required: boolean; fieldProps?: FieldProps; error?: ReactNode }) {
  const p = messages[locale].places, id = useId(), listId = `${id}-areas`, input = useRef<HTMLInputElement>(null);
  const governorate = governorateOf(places, value.governorate), areas = governorate?.areas ?? [];
  const [query, setQuery] = useState(value.city), [manual, setManual] = useState(false), [open, setOpen] = useState(false), [active, setActive] = useState(-1);
  // ما أرسله الحقل آخر مرة: تغيّر القيمة من خارجه (مسودة، تغيير المحافظة، تفريغ بعد الإرسال) يعيد ضبط النص والوضع
  const emitted = useRef(value.city);
  useEffect(() => {
    if (value.city === emitted.current) return;
    emitted.current = value.city; setQuery(value.city); setManual(false); setOpen(false);
  }, [value.city]);
  // قيمة محفوظة ليست في قائمة محافظتها (كُتبت حرًّا أو قديمة): تُعرض في وضع الكتابة كما هي، بعد أن تصل القائمة
  const free = manual || (!!value.city && !!governorate && !areaOf(places, value.governorate, value.city) && query === value.city);
  const emit = (city: string) => { emitted.current = city; onChange(city); };
  const matches = free ? [] : matchAreas(areas, query), visible = matches.slice(0, shownAreas), options = visible.length + 1;
  function choose(area: PlaceArea) { setQuery(area.name_ar); emit(area.name_ar); setOpen(false); setActive(-1); }
  function writeIt() { setManual(true); setOpen(false); setActive(-1); const typed = query.trim(); emit(typed); requestAnimationFrame(() => input.current?.focus()); }
  function backToList() { setManual(false); const hit = exactArea(areas, query); emit(hit?.name_ar ?? ""); setOpen(true); requestAnimationFrame(() => input.current?.focus()); }
  function type(text: string) {
    setQuery(text);
    if (free) { emit(text); return; }
    setOpen(true); setActive(-1);
    emit(exactArea(areas, text)?.name_ar ?? "");
  }
  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    if (free) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault(); setOpen(true);
      setActive(current => event.key === "ArrowDown" ? (current + 1) % options : current <= 0 ? options - 1 : current - 1);
    } else if (event.key === "Enter" && open && active >= 0) {
      event.preventDefault();
      if (active < visible.length) choose(visible[active]!); else writeIt();
    } else if (event.key === "Escape" && open) { event.preventDefault(); setOpen(false); setActive(-1); }
  }
  const disabled = !governorate && !(free && !!value.city), label = free ? p.areaWritten : p.area;
  const kind = (area: PlaceArea) => p.kinds[area.kind];
  return <div className="upload-field place-area" data-testid="place-area" data-mode={free ? "free" : "list"}>
    <label htmlFor={`${id}-input`}>{label}</label>
    <div className="combo">
      <input id={`${id}-input`} ref={input} value={query} maxLength={64} required={required} disabled={disabled} dir="auto" autoComplete="off"
        placeholder={!governorate ? p.areaFirst : free ? p.areaFreePlaceholder : p.areaSearch}
        {...(free ? {} : { role: "combobox", "aria-autocomplete": "list" as const, "aria-expanded": open, "aria-controls": listId, ...(open && active >= 0 ? { "aria-activedescendant": `${id}-option-${active}` } : {}) })}
        onChange={event => type(event.target.value)} onFocus={() => { if (!free && governorate) setOpen(true); }} onBlur={() => setOpen(false)} onKeyDown={onKey} {...fieldProps} />
      {open && !free && governorate && <ul id={listId} role="listbox" className="combo-list" aria-label={p.areaSearch} onMouseDown={event => event.preventDefault()}>
        {visible.map((area, i) => <li key={`${area.name_ar}:${area.code ?? i}`} id={`${id}-option-${i}`} role="option" aria-selected={active === i} className={active === i ? "active" : undefined} onClick={() => choose(area)}>
          <bdi>{locale === "en" ? area.name_en : area.name_ar}</bdi><small className="muted">{locale === "en" ? <><bdi>{area.name_ar}</bdi> · </> : null}{kind(area)}</small></li>)}
        <li id={`${id}-option-${visible.length}`} role="option" aria-selected={active === visible.length} className={`combo-free${active === visible.length ? " active" : ""}`} data-testid="area-free" onClick={writeIt}>{p.areaFree}</li>
      </ul>}
    </div>
    {open && !free && governorate && (!visible.length || matches.length > shownAreas) && <p className="field-hint" role="status" data-testid="area-hint">{!visible.length ? p.areaNone : p.areaMore.replace("{n}", String(shownAreas))}</p>}
    {free && <p className="field-hint">{p.areaFreeHint} {governorate && <button type="button" className="link-button" onClick={backToList}>{p.areaBack}</button>}</p>}
    {error}
  </div>;
}
