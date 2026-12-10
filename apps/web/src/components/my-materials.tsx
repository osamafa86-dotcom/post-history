"use client";
import { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { browserApi, dataOrThrow } from "@/lib/browser-api";
import { formatDate, longDate, messages, plural, type Locale } from "@/lib/i18n";
import type { Material, TransitionRecord } from "@/lib/types";
import { timecode } from "@/lib/editor";
import { hasInvalidFile, cardMedia, dayKind, groupMaterials, matchesFilter, mineCounts, mineFilters, mineBucket, mineBuckets, type MineFilter, type MineGroup, type MineGrouping, monthName, timeSections, type MineSection, needsAction } from "@/lib/my-materials";
import { useUser } from "./session-boundary";
import { LibrarySkeleton, MaterialCard, useLibrary, type LibraryCardState } from "./library";
import { EmptyState, ErrorState } from "./empty-state";
import { Icon } from "./icon";

export { needsAction };
// حد طلبات الملاحظات في الدورة الواحدة؛ ما زاد يفتحه المراسل من صفحة المادة.
const noteLimit = 10, groupingKey = "mine-grouping";
// ما يحتاج إجراءً يُرى أوله فوق المعرض؛ والبقية بزرّ، فلا تدفع قائمةٌ طويلة الشبكةَ عن الشاشة الأولى (البطاقة نفسها تقول حالها).
const actionPeek = 3;
/** آخر ملاحظة مكتوبة على طلب تعديل أو رفض؛ الخادم لا يرسل السبب إلا لصاحب المادة. */
export function latestNote(items: TransitionRecord[]) {
  return items.filter(item => item.track === "editorial" && (item.to === "needs_changes" || item.to === "rejected") && item.reason).sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at))[0] ?? null;
}
// اختيار التجميع تفضيل لهذا المتصفح وحده؛ التخزين قد يغيب أو يرمي (نافذة خاصة)، فالافتراضي التغطية.
// الصفحة تُرسم في المتصفح وحده بعد قراءة الجلسة (session-boundary)، فقراءة التخزين عند أول عرض لا تخالف ما رسمه الخادم.
function savedGrouping(): MineGrouping { try { return typeof window !== "undefined" && window.localStorage.getItem(groupingKey) === "type" ? "type" : "coverage"; } catch { return "coverage"; } }

/**
 * «موادي» (ADR 0089 على الويب، ADR 0103): معرض بطاقات الأحدث أولًا، بالحالات الثلاث شاراتٍ منفصلة، مجمّع بعنوان التغطية أو بالنوع، ورقاقات
 * «الكل · فيديو · صور · عاجل». ما يحتاج إجراءً فوق المعرض بملاحظة المشرف. المراسل يرى مواده وحدها (`reporter_id` = نفسه، والخادم يحصر النطاق).
 * والبطاقة بطاقة الوارد نفسها بمعاينتها المباشرة والسريعة (ADR 0124)، والمعاينة السريعة تمشي بترتيب ما يظهر.
 */
export function MyMaterials({ locale }: { locale: Locale }) {
  const m = messages[locale], t = m.mine, me = useUser();
  const [items, setItems] = useState<Material[] | null>(null), [more, setMore] = useState(false), [notes, setNotes] = useState<Record<string, TransitionRecord | null>>({}), [error, setError] = useState(false), [refresh, setRefresh] = useState(0);
  const [filter, setFilter] = useState<MineFilter>("all"), [grouping, setGrouping] = useState<MineGrouping>(savedGrouping), [updated, setUpdated] = useState<string | null>(null), [open, setOpen] = useState<Set<string>>(() => new Set());
  const [now, setNow] = useState(0), [allActions, setAllActions] = useState(false);
  useEffect(() => { const tick = () => setNow(Date.now()); tick(); const timer = setInterval(tick, 60000); return () => clearInterval(timer); }, []);
  useEffect(() => {
    const controller = new AbortController(); let disposed = false, timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const page = dataOrThrow(await browserApi().GET("/materials", { params: { query: { reporter_id: me.user_id, limit: 100 } }, signal: controller.signal }));
        const pending = page.items.filter(item => item.editorial_state === "needs_changes" || item.editorial_state === "rejected").slice(0, noteLimit);
        const found = Object.fromEntries(await Promise.all(pending.map(async item => {
          try { return [item.id, latestNote(dataOrThrow(await browserApi().GET("/materials/{id}/transitions", { params: { path: { id: item.id } }, signal: controller.signal })).items)] as const; }
          catch { return [item.id, null] as const; }
        })));
        if (!disposed) { setItems(page.items); setMore(!!page.next_cursor); setNotes(found); setError(false); setUpdated(new Date().toISOString()); }
      } catch { if (!disposed && !controller.signal.aborted) setError(true); }
      finally { if (!disposed) timer = setTimeout(load, 30000); }
    }
    void load();
    return () => { disposed = true; controller.abort(); clearTimeout(timer); };
  }, [me.user_id, refresh]);
  function group(next: MineGrouping) { setGrouping(next); try { window.localStorage.setItem(groupingKey, next); } catch { /* تفضيل اختياري */ } }
  const action = items?.filter(item => mineBucket(item) === "action") ?? [], visible = items?.filter(item => matchesFilter(item, filter)) ?? [], counts = items ? mineCounts(items) : null;
  // ما يظهر بترتيبه: الأقسام الزمنية ثم مجموعاتها (والتغطية المطوية لا تُظهر موادها)، أو المجموعات بالنوع.
  const sections = grouping === "coverage" ? timeSections(groupMaterials(visible, "coverage"), now ? new Date(now) : new Date()) : [], groups = grouping === "coverage" ? [] : groupMaterials(visible, grouping);
  const shown = grouping === "coverage" ? sections.flatMap(section => section.groups.flatMap(group => group.items.length === 1 || open.has(group.key) ? group.items : [])) : groups.flatMap(group => group.items);
  const library = useLibrary(shown, locale, now);
  return <>
    <div className="page-head"><div><h1>{t.title}</h1><p className="muted">{t.lead}</p></div><div className="page-actions"><button type="button" className="secondary" onClick={() => setRefresh(n => n + 1)}>{m.refresh}</button></div></div>
    {error && items && <section className="offline-banner" role="status" data-testid="mine-stale"><Icon name="offline" size={22} /><div><h2>{t.staleTitle}</h2><p>{t.staleBody.replace("{time}", updated ? formatDate(updated, locale) : m.notAvailable)}</p></div><button type="button" className="secondary" onClick={() => setRefresh(n => n + 1)}>{m.retry}</button></section>}
    <div className="kpis" data-testid="mine-kpis" aria-label={t.counts}>{counts ? mineBuckets.map(key =>
      <article key={key} className={`kpi${key === "action" && counts.action ? " attention" : ""}`} data-kpi={key}><strong dir="ltr">{counts[key]}</strong><span>{t.kpi[key]}</span></article>)
      : [0, 1, 2, 3].map(i => <article key={i} className="kpi" aria-hidden="true"><span className="skeleton num" /><span className="skeleton line" /></article>)}</div>
    {!items ? error ? <ErrorState locale={locale} testId="mine-error" title={t.loadFailed} retry={() => setRefresh(n => n + 1)}><p>{t.errorBody}</p></ErrorState> : <><p className="visually-hidden" role="status">{m.loading}</p><LibrarySkeleton count={6} /></> : <>
      {action.length > 0 && <section className="card mine-action" aria-labelledby="mine-action"><h2 id="mine-action"><Icon name="alert" size={18} />{t.action}</h2><ul className="mine-list">{(allActions ? action : action.slice(0, actionPeek)).map(item => <li key={item.id} data-testid="mine-action">
        <Link className="material-link" prefetch={false} href={`/${locale}/materials/${item.id}`}>{item.title}</Link>
        <p>{item.editorial_state === "needs_changes" ? t.changesRequested : hasInvalidFile(item) ? m.mediaInvalid.card : item.technical_state === "failed" ? t.uploadFailed : t.awaitingFile}</p>
        {item.editorial_state === "needs_changes" && <Note note={notes[item.id]} locale={locale} />}
      </li>)}</ul>{!allActions && action.length > actionPeek && <button type="button" className="secondary small" data-testid="mine-action-more" onClick={() => setAllActions(true)}>{t.actionMore.replace("{n}", String(action.length))}</button>}</section>}
      {!items.length ? <EmptyState icon="mine" testId="mine-empty" title={t.emptyTitle} actions={<Link prefetch={false} className="button" href={`/${locale}/upload`}>{m.upload.nav}</Link>}><p>{t.emptyBody}</p></EmptyState> : <>
        <div className="mine-tools">
          <nav className="quick-tabs" aria-label={t.filtersLabel}>{mineFilters.map(which => <button key={which} type="button" className={filter === which ? "chip active" : "chip"} aria-pressed={filter === which} onClick={() => setFilter(which)}>{t.filters[which]}</button>)}</nav>
          <div className="segmented" role="group" aria-label={t.groupLabel}>{(["coverage", "type"] as MineGrouping[]).map(which => <button key={which} type="button" className={grouping === which ? "chip active" : "chip"} aria-pressed={grouping === which} onClick={() => group(which)}>{t.groupBy[which]}</button>)}</div>
        </div>
        {more && <p className="caption">{t.firstPage}</p>}
        {!visible.length ? <EmptyState icon="filter" testId="mine-no-match" title={t.noMatchTitle} actions={<button type="button" className="secondary" onClick={() => setFilter("all")}>{t.clearFilter}</button>}><p>{t.noMatchBody}</p></EmptyState>
          : grouping === "coverage" ? sections.map(section => <TimeSection key={section.key} section={section} notes={notes} locale={locale} now={now} library={library.card} open={open} toggle={key => setOpen(old => { const next = new Set(old); if (!next.delete(key)) next.add(key); return next; })} />)
          : groups.map(g => <Group key={g.key} group={g} grouping={grouping} notes={notes} locale={locale} now={now} library={library.card} />)}
      </>}
    </>}
    {library.dialog}
  </>;
}

/**
 * قسم زمني في الشبكة المتصلة (بالتغطية): التغطية ذات المادة الواحدة بطاقة عادية، وذات المواد المتعددة بطاقة غلاف بعدّها تُفتح في مكانها
 * فتتبعها بطاقات موادها في الشبكة نفسها.
 */
function TimeSection({ section, notes, locale, now, library, open, toggle }: { section: MineSection; notes: Record<string, TransitionRecord | null>; locale: Locale; now: number; library: (item: Material) => LibraryCardState; open: Set<string>; toggle: (key: string) => void }) {
  const m = messages[locale], t = m.mine, label = section.kind === "today" ? t.days.today : section.kind === "week" ? t.sections.week : section.month ? monthName(section.month, locale) : t.sections.undated;
  const count = section.groups.reduce((sum, group) => sum + group.items.length, 0);
  const card = (item: Material, nested: boolean) => <Card key={item.id} item={item} nested={nested} note={item.editorial_state === "rejected" ? notes[item.id] : undefined} locale={locale} now={now} library={library(item)} />;
  return <section className="mine-group mine-section" aria-label={label} data-testid="mine-section">
    <header><h2>{label}</h2><p className="muted">{plural(count, t.count, locale)}</p></header>
    <ul className="library-grid">{section.groups.flatMap(group => group.items.length === 1 ? [card(group.items[0], false)]
      : [<Cover key={group.key} group={group} locale={locale} open={open.has(group.key)} toggle={() => toggle(group.key)} />, ...(open.has(group.key) ? group.items.map(item => card(item, true)) : [])])}</ul>
  </section>;
}

/** بطاقة غلاف التغطية: مصغّرة أحدث موادها إن جاز عرضها (لا للحسّاسة)، وعنوان التغطية، وعدّ موادها؛ زر يفتحها ويطويها في مكانها. */
function Cover({ group, locale, open, toggle }: { group: MineGroup; locale: Locale; open: boolean; toggle: () => void }) {
  const m = messages[locale], t = m.mine, first = group.items[0], media = cardMedia(first), count = plural(group.items.length, t.count, locale), [broken, setBroken] = useState(false);
  return <li className={`library-card mine-cover${open ? " open" : ""}`} data-testid="mine-cover">
    <button type="button" className="library-media cover-toggle" aria-expanded={open} aria-label={`${group.title}${m.shell.listSeparator}${count}`} onClick={toggle}>
      {media.kind === "thumbnail" && !broken ? <Image unoptimized src={`/api/bff/materials/${first.id}/files/${media.file.id}/content`} alt="" width={320} height={180} loading="lazy" onError={() => setBroken(true)} />
        : <span className="library-icon"><Icon name="list" size={28} /></span>}
      <span className="library-files">{count}</span>
    </button>
    <div className="library-body"><p className="library-title"><bdi>{group.title}</bdi></p><p className="library-meta">{open ? t.sections.coverOpen : t.sections.coverClosed}</p></div>
  </li>;
}

function Group({ group, grouping, notes, locale, now, library }: { group: MineGroup; grouping: MineGrouping; notes: Record<string, TransitionRecord | null>; locale: Locale; now: number; library: (item: Material) => LibraryCardState }) {
  const m = messages[locale], t = m.mine, day = dayKind(group.newest, new Date()), when = day === "date" ? longDate(group.newest, locale) : t.days[day];
  const head = grouping === "coverage" ? group.title : group.type ? m.types[group.type] : m.notAvailable;
  const meta = [grouping === "coverage" && group.type ? m.types[group.type] : null, when, plural(group.items.length, t.count, locale)].filter(Boolean).join(" · ");
  return <section className="mine-group" aria-label={head}>
    <header><h2><bdi>{head}</bdi></h2><p className="muted">{meta}</p></header>
    <ul className="library-grid">{group.items.map(item => <Card key={item.id} item={item} note={item.editorial_state === "rejected" ? notes[item.id] : undefined} locale={locale} now={now} library={library(item)} />)}</ul>
  </section>;
}

/** بطاقة المادة: بطاقة المكتبة نفسها (ADR 0124) بمعاينتها، وتحتها ملاحظة المشرف على المرفوضة. */
function Card({ item, note, locale, now, nested, library }: { item: Material; note: TransitionRecord | null | undefined; locale: Locale; now: number; nested?: boolean; library: LibraryCardState }) {
  return <MaterialCard material={item} locale={locale} now={now} testId="mine-row" nested={nested} {...library} footer={note !== undefined ? <Note note={note} locale={locale} /> : undefined} />;
}

function Note({ note, locale }: { note: TransitionRecord | null | undefined; locale: Locale }) {
  const t = messages[locale].mine;
  if (!note) return <p className="muted">{t.openForNote}</p>;
  return <blockquote className="supervisor-note" data-testid="supervisor-note"><p><bdi dir="auto">{note.reason}</bdi></p><footer>{note.note_timecode_ms != null && <span>{t.at} <bdi dir="ltr">{timecode(note.note_timecode_ms)}</bdi> · </span>}{formatDate(note.occurred_at, locale)}</footer></blockquote>;
}
