"use client";
import { useEffect, useState } from "react";
import { browserApi, dataOrThrow } from "@/lib/browser-api";
import { formatDate, longDate, messages, plural, type Locale } from "@/lib/i18n";
import type { Material } from "@/lib/types";
import { hasRole } from "@/lib/review";
import { activeFilters, archiveGovernorates, archiveRoles, filterArchive, noFilters, type ArchiveFilters, type ArchivePeriod } from "@/lib/archive";
import { LibraryGrid, LibrarySkeleton } from "./library";
import { useUser } from "./session-boundary";
import { EmptyState, ErrorState, NoAccess } from "./empty-state";
import { Icon } from "./icon";
import { GovernorateSelect } from "./place-picker";
import { usePlaces } from "@/lib/use-places";
import { governorateLabel, type Places } from "@/lib/places";

/**
 * الأرشيف الجاهز (W9) وبحثه بلا نتائج (E4): المواد المنشورة بطاقاتٍ، والبحث ورقاقات الفترة والمحافظة على الصفحات المحمّلة، والمرشّحات النشطة
 * رقاقات قابلة للإزالة و«امسح الكل»، واقتراح بعدد المواد بلا مرشّحات. لا رقاقات منصّات ولا مشاهدات: ليست في العقد (ADR 0103).
 * والبطاقة بطاقة المكتبة (ADR 0124) بمعاينتها، وسطرها الثانوي تاريخ آخر تعديل والنوع والمحافظة.
 */
export function Archive({ locale }: { locale: Locale }) {
  const m = messages[locale], t = m.archive, me = useUser(), allowed = hasRole(me, ...archiveRoles);
  const [items, setItems] = useState<Material[] | null>(null), [cursor, setCursor] = useState<string | null>(null), [failed, setFailed] = useState(false), [more, setMore] = useState(false), [attempt, setAttempt] = useState(0);
  const [filters, setFilters] = useState<ArchiveFilters>(noFilters), [draft, setDraft] = useState(""), [now, setNow] = useState(() => Date.now()), [updated, setUpdated] = useState<string | null>(null);
  // رقاقات المحافظة من المواد المحمّلة، والقائمة المرجعية كلها في مرشّح بجوارها (ADR 0126)
  const { places } = usePlaces(allowed);
  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    void browserApi().GET("/materials", { params: { query: { editorial_state: "published", sort: "updated_desc", limit: 60 } }, signal: controller.signal }).then(dataOrThrow)
      .then(page => { if (!controller.signal.aborted) { setItems(page.items); setCursor(page.next_cursor); setFailed(false); setNow(Date.now()); setUpdated(new Date().toISOString()); } })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [allowed, attempt]);
  if (!allowed) return <NoAccess locale={locale} me={me} title={t.title} denied={t.denied} />;
  async function loadMore() {
    if (!cursor) return; setMore(true);
    try { const page = dataOrThrow(await browserApi().GET("/materials", { params: { query: { editorial_state: "published", sort: "updated_desc", limit: 60, cursor } } })); setItems(list => [...(list ?? []), ...page.items.filter(item => !list?.some(old => old.id === item.id))]); setCursor(page.next_cursor); }
    catch { setFailed(true); } finally { setMore(false); }
  }
  const set = (next: Partial<ArchiveFilters>) => setFilters(current => ({ ...current, ...next }));
  const visible = items ? filterArchive(items, filters, now) : [], active = activeFilters(filters), chips = items ? archiveGovernorates(items, filters.governorate) : [];
  const label = (key: keyof ArchiveFilters, value: string) => key === "period" ? t.periods[value as Exclude<ArchivePeriod, "">] : key === "q" ? `«${value}»` : governorateLabel(places, value, locale);
  return <>
    <div className="page-head"><div><h1>{t.title}</h1><p className="muted">{t.lead}</p></div></div>
    <form className="archive-search" role="search" onSubmit={e => { e.preventDefault(); set({ q: draft.trim() }); }}>
      <label htmlFor="archive-q" className="visually-hidden">{t.search}</label>
      <span className="search-icon" aria-hidden="true"><Icon name="search" /></span>
      <input id="archive-q" type="search" value={draft} maxLength={200} placeholder={t.searchPlaceholder} autoComplete="off" onChange={e => { setDraft(e.target.value); if (!e.target.value) set({ q: "" }); }} />
      <button className="secondary">{t.searchButton}</button>
    </form>
    <nav className="quick-tabs archive-chips" aria-label={t.chipsLabel}>
      <button type="button" className={!filters.period && !filters.governorate ? "chip active" : "chip"} aria-pressed={!filters.period && !filters.governorate} onClick={() => set({ period: "", governorate: "" })}>{t.all}</button>
      {(["week", "month"] as const).map(p => <button key={p} type="button" className={filters.period === p ? "chip active" : "chip"} aria-pressed={filters.period === p} onClick={() => set({ period: filters.period === p ? "" : p })}>{t.periods[p]}</button>)}
      {chips.map(name => <button key={name} type="button" className={filters.governorate === name ? "chip active" : "chip"} aria-pressed={filters.governorate === name} onClick={() => set({ governorate: filters.governorate === name ? "" : name })}><bdi>{governorateLabel(places, name, locale)}</bdi></button>)}
    </nav>
    <label className="archive-governorate">{m.governorate}<GovernorateSelect locale={locale} places={places} value={filters.governorate} aria-label={m.governorate} placeholder={m.places.anyGovernorate} onChange={governorate => set({ governorate })} /></label>
    {active.length > 0 && <ul className="filter-chips" aria-label={m.shell.inbox.activeFilters}>{active.map(([key, value]) => <li key={key}><button type="button" className="chip removable" aria-label={m.shell.inbox.removeFilter.replace("{filter}", label(key, value))} onClick={() => { set({ [key]: "" }); if (key === "q") setDraft(""); }}><bdi>{label(key, value)}</bdi><Icon name="x" size={14} /></button></li>)}
      <li><button type="button" className="link-button" onClick={() => { setFilters(noFilters); setDraft(""); }}>{m.shell.inbox.clearAll}</button></li></ul>}
    {failed && items && <section className="offline-banner" role="status"><Icon name="offline" size={22} /><div><h2>{m.shell.inbox.offlineTitle}</h2><p>{t.staleBody.replace("{time}", formatDate(updated, locale))}</p></div><button className="secondary" onClick={() => setAttempt(n => n + 1)}>{m.retry}</button></section>}
    <section aria-label={t.title} aria-busy={!items}>
      {!items ? failed ? <ErrorState locale={locale} title={m.shell.inbox.offlineTitle} retry={() => setAttempt(n => n + 1)}><p>{t.errorBody}</p></ErrorState>
        : <><p className="visually-hidden" role="status">{m.loading}</p><LibrarySkeleton /></>
        : !items.length ? <EmptyState icon="film" testId="archive-empty" title={t.emptyTitle}><p>{t.emptyBody}</p></EmptyState>
        : !visible.length ? <EmptyState icon="search" testId="archive-no-results" title={filters.q ? t.noResultsFor.replace("{q}", filters.q) : t.noResults}
          actions={<button type="button" onClick={() => { setFilters(noFilters); setDraft(""); }}>{t.showAll.replace("{n}", String(items.length))}</button>}>
          <p>{active.length > 1 ? t.noResultsHintMany.replace("{n}", String(active.length)) : t.noResultsHint} {t.noResultsCount.replace("{count}", plural(items.length, m.counts.materials, locale))}</p>
        </EmptyState>
        : <LibraryGrid items={visible} locale={locale} now={now} label={t.title} testId="archive-card" meta={item => <ArchiveMeta item={item} now={now} locale={locale} places={places} />} />}
      {items && cursor && <div className="pagination"><button type="button" className="secondary" disabled={more} onClick={() => void loadMore()}>{t.loadMore}</button></div>}
    </section>
  </>;
}

/** سطر بطاقة الأرشيف: «اليوم» أو تاريخ آخر تعديل (أقرب ما في العقد إلى وقت النشر)، والنوع، والمحافظة. */
function ArchiveMeta({ item, now, locale, places }: { item: Material; now: number; locale: Locale; places: Places | null }) {
  const m = messages[locale], t = m.archive, day = Date.parse(item.updated_at), when = Number.isFinite(day) && now - day < 86400000 ? t.today : longDate(item.updated_at, locale), type = item.material_types[0];
  return <>{[when, type ? m.types[type] : null, item.governorate ? governorateLabel(places, item.governorate, locale) : null].filter(Boolean).map((part, i) => <span key={i}><bdi>{part}</bdi></span>)}</>;
}
