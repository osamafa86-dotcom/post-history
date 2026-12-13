"use client";
import { governorateName } from "@/lib/format";
import { useEffect, useRef, useState } from "react";
import type { TransitionDraft } from "./transition-dialog";
import Link from "next/link";
import { browserApi, dataOrThrow, RequestError } from "@/lib/browser-api";
import { formatDate, messages, plural, shortTime, type Locale } from "@/lib/i18n";
import type { Form, Material, TransitionRecord } from "@/lib/types";
import { internalNames } from "@/lib/work-name";
import { actorLabel, historyNote, lastEvents, timecode, timeline, type Track } from "@/lib/editor";
import { hasRole, stateColumn, tracks } from "@/lib/review";
import { useUser } from "./session-boundary";
import { MediaCheckBadge, photographer, StateBadge } from "./states";
import { DynamicForm } from "./dynamic-form";
import { MediaPreview } from "./media-preview";
import { Contributors, ReviewActions } from "./review-actions";
import { ListingPanel } from "./listing-panel";
import { RenderFiles } from "./render-files";
import { ProductionDrafts } from "./production-drafts";
import { AssignmentCard } from "./assignment-card";
import { EmptyState, ErrorState } from "./empty-state";
import { Icon } from "./icon";
import { MaterialTags, type TagNotice } from "./material-tags";
import { OwnerPanel } from "./owner-panel";
import { invalidOriginals } from "@/lib/preview-policy";
import { homePage, reporterOnly } from "@/lib/home-page";
import { materialTag } from "@/lib/review";
import { MaterialSensitivity, type SensitivityNotice } from "./material-sensitivity";
import { untilVisible } from "@/lib/visibility";

/**
 * تفاصيل المادة (W2، والجوال M2): المشغّل والعنوان وسطر الوصف والوسوم (وتعديلها للمشرف ورئيس التحرير، ADR 0105) وسطر الحساسية (وتحديدها من المكتب، ADR 0126) في العمود الرئيسي، والحالات الثلاث (أزرار تصفّي السجل)
 * والخطوة التالية وبطاقة «المونتير» (إسناد المادة، ADR 0097) وبطاقة «الملفات» (نسخ قالب المتداول، ADR 0091) والسجل في العمود الجانبي. المكان المحافظة و«المنطقة» وحدهما (حقلا العقد `governorate` و`city`)؛ إحداثيات GPS لا تُقرأ ولا تُعرض أبدًا (ADR 0087).
 */
export function MaterialDetail({ locale, id }: { locale: Locale; id: string }) {
  const m = messages[locale], w = m.shell.material, me = useUser(), [material, setMaterial] = useState<Material | null>(null), [schema, setSchema] = useState<Form | null>(null), [error, setError] = useState(0), [attempt, setAttempt] = useState(0);
  const editing = useRef(false), [tag, setTag] = useState<string | null>(null), [tagNotice, setTagNotice] = useState<TagNotice>(""), [sensitivityNotice, setSensitivityNotice] = useState<SensitivityNotice>("");
  const [toast, setToast] = useState(""), [records, setRecords] = useState<TransitionRecord[] | null>(null), [historyFailed, setHistoryFailed] = useState(false), [filter, setFilter] = useState<Track | null>(null);
  // ما كُتب في حوار التحويل يبقى عبر «تحميل التغييرات» بعد تعارض (`ReviewActions`)
  const [transitionDraft, setTransitionDraft] = useState<TransitionDraft | null>(null);
  function reload() { editing.current = false; setMaterial(null); setAttempt(n => n + 1); }
  useEffect(() => {
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>;
    async function load() {
      if (editing.current) { timer = setTimeout(load, 15000); return; }
      await untilVisible(controller.signal); if (controller.signal.aborted) return;
      try {
        const result = await browserApi().GET("/materials/{id}", { params: { path: { id } }, signal: controller.signal });
        const data = dataOrThrow(result);
        const form = await browserApi().GET("/forms/{version}", { params: { path: { version: data.form_version } }, signal: controller.signal });
        if (form.response.status !== 404) dataOrThrow(form);
        if (!controller.signal.aborted && !editing.current) { setMaterial(data); setTag(materialTag(result.response, data)); setSchema(form.data ?? null); setError(0); }
      } catch (e) { if (!controller.signal.aborted && !editing.current) { setError(e instanceof RequestError ? e.status : 503); setMaterial(null); setSchema(null); } }
      finally { if (!controller.signal.aborted) timer = setTimeout(load, 15000); }
    }
    void load(); return () => { controller.abort(); clearTimeout(timer); };
  }, [id, attempt]);
  // التوست ثماني ثوانٍ (المواصفة B3)، على مستوى الصفحة كي يبقى بعد إعادة التحميل.
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(""), 8000); return () => clearTimeout(timer); }, [toast]);
  useEffect(() => {
    const controller = new AbortController();
    void browserApi().GET("/materials/{id}/transitions", { params: { path: { id } }, signal: controller.signal }).then(result => { const data = dataOrThrow(result); if (!controller.signal.aborted) { setRecords(data.items); setHistoryFailed(false); } }).catch(() => { if (!controller.signal.aborted) setHistoryFailed(true); });
    return () => controller.abort();
  }, [id, attempt]);

  // فتات الخبز يعود إلى صفحة بداية الدور باسمها: المراسل إلى «موادي» لا إلى وارد الطاقم.
  const start = homePage(me), home = start === "my-materials" ? start : "inbox", owner = hasRole(me, "reporter") && material?.reporter_id === me.user_id, staffless = reporterOnly(me);
  const crumbs = (title?: string) => <nav className="breadcrumb" aria-label={w.breadcrumb}><Link prefetch={false} className="back-link" href={`/${locale}/${home}`} aria-label={home === "my-materials" ? m.mine.back : m.back}>{home === "my-materials" ? m.mine.nav : m.inbox}</Link>{title && <><span className="breadcrumb-sep"><Icon name="chevron" size={14} /></span><span aria-current="page">{title}</span></>}</nav>;
  if (error) return <>{crumbs()}{error === 403 || error === 404 ? <EmptyState icon={error === 403 ? "key" : "search"} role="alert" title={error === 404 ? m.notFound : m.material.outOfScope} actions={<button onClick={() => setAttempt(n => n + 1)}>{m.retry}</button>} />
    : <ErrorState locale={locale} testId="material-error" title={m.material.loadFailed} retry={() => setAttempt(n => n + 1)} />}</>;
  if (!material) return <>{crumbs()}<p className="visually-hidden" role="status">{m.loading}</p><div className="material-layout" aria-hidden="true"><div className="material-main"><span className="skeleton media" /><span className="skeleton line wide" /><span className="skeleton line" /></div><div className="material-side"><span className="skeleton card" /><span className="skeleton card" /></div></div></>;
  const receipt = material.files.find(f => f.receipt_number)?.receipt_number, last = lastEvents(records ?? []), names = { technical: m.technical, editorial: m.editorial, rights: m.rights };
  const files = material.files.filter(f => f.kind === "original").length, time = shortTime(material.shot_at), checked = invalidOriginals(material);
  return <>{crumbs(material.title)}{toast && <p className="toast" role="status">{m.review.transitioned.replace("{state}", toast)}</p>}
    <div className="material-layout">
      <div className="material-main">
        {owner && <OwnerPanel key={`${material.id}:owner`} locale={locale} material={material} tag={tag} records={records} editing={() => { editing.current = true; }} release={() => { editing.current = false; }} reload={reload} notify={setToast} />}
        <MediaPreview locale={locale} material={material} />
        {/* أصل فحصه عامل الوسائط فلم يقرأه (ملحق (ب) على ADR 0092): يُقال على الملف نفسه للطاقم؛ وصاحبه يقرؤه في لوحته مع ما يفعل */}
        {!owner && checked.invalid > 0 && <p className="notice error" role="status" data-testid="file-invalid">{checked.invalid === checked.total ? m.mediaInvalid.file : m.mediaInvalid.some.replace("{n}", String(checked.invalid)).replace("{total}", String(checked.total))} {m.mediaInvalid.staff}</p>}
        <div className="material-title"><h1><bdi dir="auto">{material.title}</bdi></h1>{material.priority !== "normal" && <span className={`priority-pill ${material.priority}`}>{material.priority === "urgent" && <Icon name="bolt" size={12} />}{m.states.priority[material.priority]}</span>}</div>
        <p className="material-meta"><span>{photographer(material, locale)}</span><span>{governorateName(material.governorate, m.governorates)}</span><span>{material.city}</span>{time && <span>{w.shot} <bdi dir="ltr">{time}</bdi></span>}{material.material_types.map(type => <span key={type}>{(m.types as Record<string, string>)[type] ?? type}</span>)}{files > 0 && <span>{plural(files, m.shell.inbox.files, locale)}</span>}<span>{m.version} <bdi dir="ltr">{material.version}</bdi></span><span className="receipt"><bdi dir="ltr">{receipt ?? m.noReceipt}</bdi></span>{material.acknowledged_at && <span>{m.material.acknowledged} {formatDate(material.acknowledged_at, locale)}</span>}</p>
        <MaterialTags key={`${material.id}:tags`} locale={locale} material={material} tag={tag} notice={tagNotice} setNotice={setTagNotice} editing={() => { editing.current = true; }} release={() => { editing.current = false; }} reload={reload} />
        {/* الحساسية: «لم تُحدَّد» حتى يحدّدها المكتب، وتحديدها وتغييرها للمشرف ورئيس التحرير ومدير النظام (ADR 0126) */}
        <MaterialSensitivity key={`${material.id}:sensitivity`} locale={locale} material={material} tag={tag} notice={sensitivityNotice} setNotice={setSensitivityNotice} editing={() => { editing.current = true; }} release={() => { editing.current = false; }} reload={reload} />
        {/* المسودة الآلية (ADR 0127): لأدوار المراجعة وحدها، تختفي والعلم مطفأ */}
        <ProductionDrafts key={`${material.id}:productions`} locale={locale} material={material} />
        <section className="card"><h2>{m.details}</h2><dl className="metadata">{[[m.photographer, photographer(material, locale)], [m.governorate, governorateName(material.governorate, m.governorates)], [m.city, material.city], [m.shotAt, formatDate(material.shot_at, locale)], [m.createdAt, formatDate(material.created_at, locale)], [m.receipt, receipt ?? m.noReceipt], [m.formVersion, material.form_version]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></section>
        <section className="card"><h2>{m.dynamicData}</h2>{material.redacted_field_keys?.length ? <p className="notice locked">{m.hiddenFields}</p> : null}{schema && Object.keys(material.dynamic_fields).length ? <DynamicForm key={`${material.id}-${material.updated_at}`} schema={schema} type={material.material_types[0]} permissions={me.permissions} locale={locale} initialValues={material.dynamic_fields} readOnly /> : <p className="muted">{schema ? m.noDynamic : m.formMissing}</p>}</section>
        <ListingPanel key={`${material.id}:listing:${material.rights_state}`} locale={locale} material={material} />
        {staffless ? <OwnShare locale={locale} material={material} userId={me.user_id} /> : <Contributors key={`${material.id}:contributors:${tag}`} locale={locale} material={material} tag={tag} editing={() => { editing.current = true; }} reload={reload} />}
      </div>
      <div className="material-side">
        <section className="card states-card" aria-labelledby="states-title"><h2 id="states-title">{w.states}</h2>
          <div className="state-grid">{tracks.map(track => <button type="button" key={track} className={`state-card track-${track}`} aria-pressed={filter === track} onClick={() => setFilter(current => current === track ? null : track)}>
            <span className="state-card-text"><span className="state-card-title">{names[track]}</span><small>{last[track] ? `${formatDate(last[track]!.occurred_at, locale)}` : m.material.noEvent}</small></span>
            <span className="state-card-badges"><StateBadge track={stateColumn[track]} value={material[stateColumn[track]]} locale={locale} />{track === "technical" && <MediaCheckBadge material={material} locale={locale} />}</span></button>)}</div>
          <p className="caption">{w.statesHelp}</p></section>
        {/* المراسل بلا دور مكتب: أفعاله في شريط صاحب المادة أعلى الصفحة، فلا بطاقة «الخطوة التالية» بلغة الطاقم. */}
        {!staffless && <ReviewActions key={`${material.id}:${tag}`} locale={locale} material={material} tag={tag} editing={() => { editing.current = true; }} reload={reload} notify={setToast} draft={transitionDraft} keepDraft={setTransitionDraft} />}
        <AssignmentCard key={`${material.id}:assignments:${material.editorial_state}`} locale={locale} material={material} />
        <RenderFiles key={`${material.id}:renders`} locale={locale} material={material} />
        <Timeline viewer={{ id: me.user_id, staff: internalNames(me) }} locale={locale} records={records} failed={historyFailed} filter={filter} clear={() => setFilter(null)} />
      </div>
    </div>
  </>;
}

/** حصة المراسل من مادته سطرًا يُقرأ، لا نموذج المساهمين المعطّل (هو لمسؤول الحقوق). بلا حصة مسجّلة لا يُعرض شيء. */
function OwnShare({ locale, material, userId }: { locale: Locale; material: Material; userId: string }) {
  const o = messages[locale].owner, mine = material.contributors?.find(row => row.user_id === userId);
  if (!mine) return null;
  return <p className="owner-share" data-testid="owner-share">{o.share.split("{share}")[0]}<bdi dir="ltr">{mine.share_percent}%</bdi>{o.share.split("{share}")[1]}</p>;
}

/** السجل: الأحداث تنازليًا، كل حدث بلون مساره؛ السبب لمن يعيده الـBFF له (الطاقم، وصاحب المادة لما يصله وما كتبه)، والمنفّذ باسمه لقارئه. */
function Timeline({ viewer, locale, records, failed, filter, clear }: { viewer: { id: string; staff: boolean }; locale: Locale; records: TransitionRecord[] | null; failed: boolean; filter: Track | null; clear: () => void }) {
  const m = messages[locale], names = { technical: m.technical, editorial: m.editorial, rights: m.rights };
  const label = (record: TransitionRecord, value: string) => (m.states[stateColumn[record.track as Track]] as Record<string, string>)[value] ?? value;
  const items = records ? timeline(records, filter) : null;
  return <section className="card timeline" aria-labelledby="timeline-title"><div className="timeline-head"><h2 id="timeline-title">{m.review.history}</h2>{filter && <button type="button" className="quiet" onClick={clear}>{m.material.allTracks} · {names[filter]}</button>}</div>
    {failed ? <p role="alert">{m.error}</p> : items === null ? <p role="status">{m.loading}</p> : !items.length ? <p className="muted">{m.review.noHistory}</p>
      : <ol className="history-list">{items.map(item => <li key={item.id} className={`track-${item.track}`}>
        <span className="timeline-dot" aria-hidden="true" />
        <p><strong>{names[item.track as Track] ?? item.track}</strong>: {label(item, item.from)} {locale === "ar" ? "←" : "→"} {label(item, item.to)}{item.note_timecode_ms != null && <span className="time-chip" dir="ltr">{timecode(item.note_timecode_ms)}</span>}</p>
        {item.reason && <blockquote className="supervisor-note"><p>{m.review.note}: «<bdi dir="auto">{historyNote(item.reason, locale)}</bdi>»</p></blockquote>}
        <p className="caption">{formatDate(item.occurred_at, locale)} · {m.review.actor}: <bdi>{actorLabel(item, viewer, locale)}</bdi></p></li>)}</ol>}
  </section>;
}
