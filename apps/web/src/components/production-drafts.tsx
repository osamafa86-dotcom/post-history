"use client";
import { useEffect, useState } from "react";
import Image from "next/image";
import { browserApi, dataOrThrow, RequestError } from "@/lib/browser-api";
import { formatDate, messages, shortTime, type Locale } from "@/lib/i18n";
import type { Material, Me } from "@/lib/types";
import { hasRole } from "@/lib/review";
import { pollWhile } from "@/lib/render-policy";
import { accountName } from "@/lib/work-name";
import { cardMismatch, changedSince, chosenDraft, draftDuration, draftView, shorterThanTarget, flagged, productionConditions, productionLimit, productionPollMs, productionRoles, secondsText, shouldPollDrafts, speechRoles, understandingPending, unfinished,
  type DraftList, type DraftView, type ProductionCondition, type SafeDetail, type SafeDraft, type SpeechClip } from "@/lib/production-policy";
import { useUser } from "./session-boundary";
import { Icon, type IconName } from "./icon";
import { fill } from "./render-dialog";
import { MaterialPlayer } from "./material-player";
import { EdlTable } from "./production-edl";
import { ProductionRequestDialog, type ProductionRefusal } from "./production-request-dialog";
import { ProductionDecisionDialog, type DecisionRefusal } from "./production-decision-dialog";
import type { StateTone } from "./states";

const look: Record<DraftView, { tone: StateTone; icon: IconName }> = {
  requested: { tone: "muted", icon: "clock" }, rendering: { tone: "brand", icon: "film" }, failed: { tone: "danger", icon: "alert" },
  pending: { tone: "warn", icon: "preview" }, approved: { tone: "ok", icon: "check" }, rejected: { tone: "danger", icon: "ban" },
};
/** المنع من 409 يخص المادة كما كانت ساعته؛ أي تغيّر فيها (القبول، الحقوق، الأصل) يعيد الزر، كبطاقة نسخ القالب. */
const materialKey = (m: Material) => [m.version, m.row_version, m.updated_at, m.technical_state, m.editorial_state, m.rights_state].join(":");
const ids = (items: SafeDraft[]) => unfinished(items).map(item => item.id).sort().join(",");

type Refusal = (ProductionRefusal & { key: string; ids: string }) | null;
type DialogState = { kind: "request"; from?: SafeDraft } | { kind: "approve" | "reject"; draft: SafeDraft } | null;

/**
 * بطاقة «المسودة الآلية» (ADR 0127، الخطة §6) في العمود الرئيسي لصفحة المادة: لأدوار المراجعة وحدها (المنتج والمشرف ورئيس التحرير؛ مدير النظام
 * ليس منها)، وتختفي حين يردّ الخادم 404 (العلم مطفأ). تستطلع القائمة وحالة الفهم ما دام شيء جاريًا، وتعرض المسودة المختارة بمشغّلها وغلافها
 * وقائمة قصّها وسجلّها، والقرار عليها. لا قص ولا ترتيب ولا خط زمني.
 */
export function ProductionDrafts({ locale, material }: { locale: Locale; material: Material }) {
  const me = useUser(), allowed = hasRole(me, ...productionRoles);
  const [list, setList] = useState<DraftList | null>(null), [status, setStatus] = useState(0), [attempt, setAttempt] = useState(0), [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ key: string; value: SafeDetail | null; failed: boolean } | null>(null), [dialog, setDialog] = useState<DialogState>(null);
  const [refusal, setRefusal] = useState<Refusal>(null), [decisionRefusal, setDecisionRefusal] = useState<(DecisionRefusal & { id: string }) | null>(null);
  useEffect(() => {
    if (!allowed) return;
    // العلم المطفأ 204 من الـBFF: يُقرأ كـ404 فتُخفى البطاقة ويقف الاستطلاع.
    return pollWhile(signal => browserApi().GET("/materials/{id}/production-drafts", { params: { path: { id: material.id } }, signal }).then(result => { if (result.response.status === 204) throw new RequestError(404); return dataOrThrow(result) as unknown as DraftList; }),
      result => { if ("value" in result) { setList({ items: result.value.items, understanding: result.value.understanding ?? null }); setStatus(0); } else setStatus(result.status); },
      error => (error instanceof RequestError ? error.status : 503), shouldPollDrafts, productionPollMs);
  }, [allowed, material.id, attempt]);
  const current = list ? chosenDraft(list.items, selected) : null, detailKey = current ? `${current.id}:${current.state}:${current.review}` : null;
  // المسودة تُقرأ من جديد حين تتغيّر حالتها أو مراجعتها، لا مع كل استطلاع.
  useEffect(() => {
    if (!detailKey) return;
    const controller = new AbortController();
    void browserApi().GET("/materials/{id}/production-drafts/{production_id}", { params: { path: { id: material.id, production_id: detailKey.split(":")[0] } }, signal: controller.signal })
      .then(result => { const value = dataOrThrow(result) as unknown as SafeDetail; if (!controller.signal.aborted) setDetail({ key: detailKey, value, failed: false }); })
      .catch(() => { if (!controller.signal.aborted) setDetail({ key: detailKey, value: null, failed: true }); });
    return () => controller.abort();
  }, [detailKey, material.id]);
  if (!allowed || [401, 403, 404].includes(status) || (list === null && !status)) return null;

  const key = materialKey(material), items = list?.items ?? [];
  const notAllowed = refusal?.code === "production_not_allowed" && refusal.key === key ? refusal.failed : [];
  const limited = unfinished(items).length >= productionLimit || (refusal?.code === "production_limit_reached" && refusal.ids === ids(items));
  const shown = detail && detailKey && detail.key === detailKey ? detail : null;
  const replace = (draft: SafeDraft) => setList(value => value && { ...value, items: value.items.map(item => (item.id === draft.id ? draft : item)) });
  return <>
    <DraftsView locale={locale} material={material} me={me} list={list} status={status} current={current} detail={shown} blocked={notAllowed} limited={limited}
      decisionRefusal={decisionRefusal && current && decisionRefusal.id === current.id ? decisionRefusal : null}
      onRetry={() => setAttempt(n => n + 1)} onSelect={id => { setSelected(id); setDecisionRefusal(null); }} onRequest={from => setDialog({ kind: "request", from })} onDecide={(kind, draft) => setDialog({ kind, draft })} />
    {dialog?.kind === "request" && <ProductionRequestDialog locale={locale} material={material} from={dialog.from} onClose={() => setDialog(null)}
      onCreated={draft => { setRefusal(null); setSelected(draft.id); setList(value => ({ items: [draft, ...(value?.items ?? []).filter(item => item.id !== draft.id)], understanding: value?.understanding ?? null })); setAttempt(n => n + 1); }}
      onRefused={value => { setRefusal({ ...value, key, ids: ids(items) }); setAttempt(n => n + 1); }} />}
    {(dialog?.kind === "approve" || dialog?.kind === "reject") && <ProductionDecisionDialog locale={locale} material={material} draft={dialog.draft} decision={dialog.kind} onClose={() => setDialog(null)}
      onDecided={value => { setDecisionRefusal(null); replace(value); setDetail({ key: `${value.id}:${value.state}:${value.review}`, value, failed: false }); setAttempt(n => n + 1); }}
      onRefused={value => { setDecisionRefusal({ ...value, id: dialog.draft.id }); setAttempt(n => n + 1); }} />}
  </>;
}

type ViewProps = {
  locale: Locale; material: Material; me: Me; list: DraftList | null; status: number; current: SafeDraft | null; detail: { value: SafeDetail | null; failed: boolean } | null;
  blocked: ProductionCondition[]; limited: boolean; decisionRefusal: DecisionRefusal | null;
  onRetry: () => void; onSelect: (id: string) => void; onRequest: (from?: SafeDraft) => void; onDecide: (kind: "approve" | "reject", draft: SafeDraft) => void;
};

/** البطاقة بحالاتها، بلا جلب: الحاوية تعطيها القائمة والمسودة المختارة، والاختبارات ترسم كل حالة بها. */
export function DraftsView({ locale, material, me, list, status, current, detail, blocked, limited, decisionRefusal, onRetry, onSelect, onRequest, onDecide }: ViewProps) {
  const m = messages[locale], p = m.production, items = list?.items ?? [], understanding = list?.understanding ?? null, sensitive = flagged(material);
  const reasons: { icon: IconName; text: string; key: string }[] = productionConditions.filter(c => c !== "warning_card" && blocked.includes(c)).map(c => ({ icon: "alert", text: p.blocked[c], key: c }));
  if (limited) reasons.push({ icon: "clock", text: p.blocked.limit, key: "limit" });
  return <section className="card production-card" aria-labelledby="production-title" data-testid="production-drafts">
    <div className="render-group-head"><h2 id="production-title">{p.title}</h2><span className="badge state muted"><Icon name="lock" size={14} />{p.internalBadge}</span></div>
    <p className="caption" data-testid="production-rule">{p.rule}</p>
    {status !== 0 && <div className="notice error" role="alert"><p>{m.error}</p><button type="button" className="secondary small" onClick={onRetry}>{m.retry}</button></div>}
    {understandingPending(understanding) && <p className="production-notice" role="status" data-testid="production-understanding"><Icon name="clock" size={16} /><span>{p.understanding}</span></p>}
    {understanding?.shots === "failed" && <p className="production-notice warn" data-testid="production-understanding-failed"><Icon name="alert" size={16} /><span>{p.understandingFailed}</span></p>}
    {sensitive && <p className="production-notice warn" data-testid="production-sensitive"><Icon name="shield" size={16} /><span>{p.sensitive}</span></p>}
    {!items.length ? <div className="production-empty" data-testid="production-empty"><strong>{p.empty}</strong><p className="caption">{p.emptyHint}</p></div> : <>
      <ul className="production-list" aria-label={p.listLabel}>{items.map(item => {
        const view = draftView(item), tone = look[view], at = item.completed_at ?? item.started_at ?? item.requested_at;
        return <li key={item.id}><button type="button" className="production-row" aria-pressed={current?.id === item.id} data-testid="production-row" data-view={view} onClick={() => onSelect(item.id)}>
          <span className={`aspect-shape ${item.aspect} tone-${tone.tone}`} aria-hidden="true" />
          <span className="render-row-text"><strong>{p.templates[item.template]}</strong><small>{fill(p.rowSub, { trigger: p.trigger[item.trigger], time: <span dir="ltr">{shortTime(at)}</span> })}</small></span>
          <span className={`badge state ${tone.tone}`}><Icon name={tone.icon} size={14} />{p.badge[view]}</span>
        </button></li>;
      })}</ul>
      {current && <DraftPanel locale={locale} material={material} me={me} draft={current} detail={detail} limited={limited} refusal={decisionRefusal} onRequest={onRequest} onDecide={onDecide} />}
    </>}
    <div className="render-entry">
      <button type="button" className="secondary render-action" disabled={reasons.length > 0} aria-describedby={reasons.length ? "production-blocked" : undefined} onClick={() => onRequest()}>{p.request}</button>
      {reasons.length > 0 && <ul id="production-blocked" className="render-blocked" data-testid="production-blocked">{reasons.map(reason => <li key={reason.key}><Icon name={reason.icon} size={16} /><span>{reason.text}</span></li>)}</ul>}
    </div>
  </section>;
}

function DraftPanel({ locale, material, me, draft, detail, limited, refusal, onRequest, onDecide }: { locale: Locale; material: Material; me: Me; draft: SafeDraft; detail: ViewProps["detail"]; limited: boolean; refusal: DecisionRefusal | null; onRequest: ViewProps["onRequest"]; onDecide: ViewProps["onDecide"] }) {
  const m = messages[locale], p = m.production, view = draftView(draft), tone = look[view], edl = detail?.value?.edl ?? null, changed = changedSince(draft, material);
  const mismatch = view === "pending" && cardMismatch(draft, material), seconds = (ms: number) => p.seconds.replace("{s}", secondsText(ms));
  const duration = draftDuration(draft, edl), short = shorterThanTarget(draft, edl);
  const refused = refusal?.code === "production_not_allowed" ? refusal.failed.map(c => p.blocked[c]) : refusal?.code === "production_state_conflict" ? [p.blocked.state] : [];
  if (mismatch && !refused.includes(p.blocked.warning_card)) refused.push(p.blocked.warning_card);
  const state = view === "rejected" ? fill(p.view.rejected, { reason: draft.reject_reason ? p.rejectReasons[draft.reject_reason] : p.rejectReasons.other }) : p.view[view];
  return <article className={`production-panel view-${view}`} aria-labelledby="production-draft-title" data-testid="production-panel" data-view={view}>
    <div className="production-panel-head"><h3 id="production-draft-title">{p.templates[draft.template]}</h3><span className={`badge state ${tone.tone}`} data-testid="production-state"><Icon name={tone.icon} size={14} />{state}</span></div>
    {view === "rendering" && <span className="render-progress" role="progressbar" aria-label={p.renderingAria}><span /></span>}
    {view === "failed" && <p className="danger-text" role="status" data-testid="production-failure">{p.failure[draft.failure_reason ?? "render_failed"]}</p>}
    {view === "rejected" && draft.reject_note && <blockquote className="supervisor-note"><p><bdi dir="auto">{draft.reject_note}</bdi></p></blockquote>}
    <ul className="production-notes">
      {draft.warning_card && <li data-testid="production-warning-card"><Icon name="shield" size={16} /><span>{p.warningCard}</span></li>}
      {changed && <li data-testid="production-changed"><Icon name="alert" size={16} /><span>{changed === "title" ? p.titleChanged : p.materialChanged}</span></li>}
      {edl?.speech_source === "audio_energy" && <li data-testid="production-audio-energy"><Icon name="sound" size={16} /><span>{p.audioEnergy}</span></li>}
      {draft.template === "vertical_story" && <li data-testid="production-vertical-help"><Icon name="film" size={16} /><span>{p.verticalHelp}</span></li>}
    </ul>
    {draft.state === "ready" && <DraftMedia key={`media:${draft.id}`} locale={locale} material={material} draft={draft} />}
    {/* المدة الفعلية بجانب المستهدفة: الناتج المقيس للجاهزة، والمحسوب في قائمة القص قبلها */}
    {duration !== null && <p className="production-duration-line caption" data-testid="production-duration">{fill(p.duration, { duration: <span dir="ltr">{seconds(duration)}</span>, target: <span dir="ltr">{seconds(draft.target_duration_ms)}</span> })}</p>}
    {short && <p className="production-short caption" data-testid="production-short">{p.shorterThanTarget}</p>}
    {draft.state === "ready" && <p className="production-facts caption">
      {draft.loudness && <span data-testid="production-loudness">{draft.loudness.integrated_lufs !== null && fill(p.loudness, { x: <span dir="ltr">{draft.loudness.integrated_lufs.toFixed(1)}</span> })}{!draft.loudness.normalized && <> {p.loudnessSkipped}</>}</span>}
      <span>{fill(p.summary, { soundbites: <span dir="ltr">{draft.edl_summary.soundbites}</span>, broll: <span dir="ltr">{draft.edl_summary.b_roll}</span>, excluded: <span dir="ltr">{draft.edl_summary.excluded}</span> })}</span>
    </p>}
    {edl ? <EdlTable locale={locale} edl={edl} /> : detail?.failed && <p className="caption">{p.edl.unavailable}</p>}
    {edl?.speech_source === "transcript" && (hasRole(me, ...speechRoles) ? <SpeechPanel key={`speech:${draft.id}`} locale={locale} materialId={material.id} draftId={draft.id} /> : <p className="caption" data-testid="production-speech-restricted"><Icon name="lock" size={14} /> {p.speech.restricted}</p>)}
    <DraftTimeline locale={locale} me={me} draft={draft} />
    {refused.length > 0 && <ul className="render-blocked" role="alert" data-testid="production-decision-blocked">{refused.map(text => <li key={text}><Icon name="alert" size={16} /><span>{text}</span></li>)}</ul>}
    {(view === "pending" || view === "approved" || view === "rejected" || view === "failed") && <div className="production-actions">
      {view === "pending" && <button type="button" disabled={mismatch} onClick={() => onDecide("approve", draft)}>{p.approve}</button>}
      {view === "pending" && <button type="button" className="secondary" onClick={() => onDecide("reject", draft)}>{p.reject}</button>}
      <button type="button" className="secondary" disabled={limited} onClick={() => onRequest(draft)}>{p.regenerate}</button>
    </div>}
  </article>;
}

/** الفيديو بمشغّل المادة نفسه وشكله من مقاس القالب، والغلاف بجانبه؛ كلاهما عبر الـBFF، ولا رابط موقّع في الصفحة. */
function DraftMedia({ locale, material, draft }: { locale: Locale; material: Material; draft: SafeDraft }) {
  const m = messages[locale], p = m.production, [attempt, setAttempt] = useState(0), [failed, setFailed] = useState(false), [coverBroken, setCoverBroken] = useState(false);
  const base = `/api/bff/materials/${material.id}/production-drafts/${draft.id}`;
  return <div className={`production-media ${draft.aspect}`} data-testid="production-media">
    {failed ? <div className="preview-empty" role="status"><p>{m.previewUnavailable}</p><button type="button" className="secondary" onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>{m.retry}</button></div>
      : <MaterialPlayer key={attempt} source={`${base}/content`} locale={locale} shape={draft.aspect === "vertical" ? "portrait" : "landscape"} onUnavailable={() => setFailed(true)} />}
    {draft.cover_file_id && <figure className="production-cover" data-testid="production-cover">
      {coverBroken ? <p className="caption">{p.coverUnavailable}</p> : <span className="video-wrap"><Image unoptimized src={`${base}/cover`} width={draft.aspect === "vertical" ? 180 : 320} height={draft.aspect === "vertical" ? 320 : 180} alt={p.coverAlt} onError={() => setCoverBroken(true)} /><span className="watermark short">{m.watermarkShort}</span></span>}
      <figcaption className="caption">{p.cover}</figcaption>
    </figure>}
  </div>;
}

/** كلام المقتطفات لأدوار تعديل المادة: يُطلب حين يُفتح، فلا قراءة حساسة لم يطلبها أحد. */
function SpeechPanel({ locale, materialId, draftId }: { locale: Locale; materialId: string; draftId: string }) {
  const p = messages[locale].production, [state, setState] = useState<{ clips: SpeechClip[] } | "loading" | "unavailable" | "failed" | null>(null);
  async function load() {
    setState("loading");
    try {
      const response = await fetch(`/api/bff/materials/${materialId}/production-drafts/${draftId}/speech`, { credentials: "same-origin", cache: "no-store", redirect: "error" });
      if (response.status === 401) window.dispatchEvent(new Event("session-revoked"));
      if (response.status === 404) { setState("unavailable"); return; }
      const body = await response.json() as { clips?: SpeechClip[] };
      setState(response.ok && Array.isArray(body.clips) ? { clips: body.clips } : "failed");
    } catch { setState("failed"); }
  }
  return <details className="production-speech" data-testid="production-speech" onToggle={e => { if ((e.currentTarget as HTMLDetailsElement).open && state === null) void load(); }}>
    <summary>{p.speech.title}</summary>
    <p className="caption">{p.speech.hint}</p>
    {state === "loading" && <p role="status">{messages[locale].loading}</p>}
    {state === "unavailable" && <p className="caption">{p.speech.unavailable}</p>}
    {state === "failed" && <p role="alert">{messages[locale].error} <button type="button" className="link-button" onClick={() => void load()}>{messages[locale].retry}</button></p>}
    {state && typeof state === "object" && (state.clips.length ? <ol className="speech-list">{state.clips.map(clip => <li key={clip.index} data-testid="speech-clip"><strong>{p.speech.clip.replace("{n}", String(clip.index + 1))}</strong><p lang="ar" dir="rtl">{clip.text || "—"}</p></li>)}</ol> : <p className="caption">{p.speech.empty}</p>)}
  </details>;
}

/** سجل المسودة: الطلب (آلي أو باسم العمل) والبدء والجاهزية أو التعذّر والقرار باسم صاحبه. */
function DraftTimeline({ locale, me, draft }: { locale: Locale; me: Me; draft: SafeDraft }) {
  const m = messages[locale], t = m.production.timeline;
  const who = (id: string | null, name: string | null | undefined) => (id === null ? t.auto : id === me.user_id ? m.material.actorYou : accountName(id, name, locale));
  const rows: { key: string; label: string; at: string; by?: string }[] = [{ key: "requested", label: t.requested, at: draft.requested_at, by: who(draft.requested_by, draft.requested_by_name) }];
  if (draft.started_at) rows.push({ key: "started", label: t.started, at: draft.started_at });
  if (draft.completed_at) rows.push({ key: draft.state === "failed" ? "failed" : "ready", label: draft.state === "failed" ? t.failed : t.ready, at: draft.completed_at });
  if (draft.review !== "pending" && draft.decided_at) rows.push({ key: draft.review, label: draft.review === "approved" ? t.approved : t.rejected, at: draft.decided_at, by: draft.decided_by ? who(draft.decided_by, draft.decided_by_name) : undefined });
  return <section className="production-timeline" aria-labelledby="production-timeline-title">
    <h4 id="production-timeline-title">{t.title}</h4>
    <ol data-testid="production-timeline">{rows.map(row => <li key={row.key} data-step={row.key}><strong>{row.label}</strong><span className="caption">{formatDate(row.at, locale)}{row.by && <> · <bdi>{row.by}</bdi></>}</span></li>)}</ol>
    {draft.regenerate_of && <p className="caption">{t.regenerated}</p>}
  </section>;
}
