"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { browserApi, dataOrThrow } from "@/lib/browser-api";
import { formatDate, messages, type Locale } from "@/lib/i18n";
import type { Form, Material, MaterialType, Values } from "@/lib/types";
import { materialTypes, states } from "@/lib/query";
import { hasRole } from "@/lib/review";
import { acceptedFile, answerFollowup, answerSensitivity, baseErrors, cameraExtensions, fileKey, noSensitivityAnswer, pairSessions, sensitivityFlagNames, sensitivityFlags, tooLarge, uploadNeed, uploadRoles, type BaseField, type SensitivityAnswers } from "@/lib/upload-policy";
import { abortUpload, barrier, BffError, createMaterial, myUploads, readUpload, startUpload, type SessionView, type UploadControl, type UploadUpdate } from "@/lib/desktop-upload";
import { clearUploads, forgetUpload, findUpload, markDone, pendingUploads, recordKey, type PendingUpload } from "@/lib/upload-store";
import { useUser } from "./session-boundary";
import { DynamicForm } from "./dynamic-form";
import { NoAccess } from "./empty-state";
import { Icon, type IconName } from "./icon";
import { TagEntry } from "./tag-entry";
import { dateLocale, numberLocale } from "@/lib/format";
import { webUnavailable } from "@/lib/forms";
import { clearDraft, lastPlace, readDraft, rememberPlace, saveDraft } from "@/lib/upload-draft";
import { sessionDeadline, subscribeSessionClock } from "@/lib/session-clock";

/** `file`: الملف نفسه في ذاكرة الصفحة وحدها، ليُرفع في مادة جديدة إن رفض الخادم جلسته لمادته. */
export type Row = { key: string; record: string; name: string; materialId: string; update: UploadUpdate; control?: UploadControl; verifiedAt?: number; file?: File };
type Base = { title: string; types: MaterialType[]; tags: string[]; governorate: string; city: string; shot_at: string; priority: Material["priority"]; sensitivity: SensitivityAnswers; mode: Material["display_name"]["mode"]; pseudonym: string };
// نسخة الإرسال نفسها للمكتب (reporter-v2.md): لا نوع ولا جواب حساسية مسبق، والوسوم إلزامية.
const initial: Base = { title: "", types: [], tags: [], governorate: "", city: "", shot_at: "", priority: "normal", sensitivity: noSensitivityAnswer, mode: "network", pseudonym: "" };
const fill = (text: string, name: string) => text.replace("{name}", name);
const percent = (value: number, total: number) => total ? Math.floor((value / total) * 100) : 0;
/** الآن بصيغة حقل `datetime-local` وبتوقيت الجهاز: حدّ أعلى لوقت التصوير. */
const localNow = () => { const now = new Date(); return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
/** الحجم بالميغابايت داخل الجملة («وصل 112 من 248 ميغابايت»، web-v2.md U2)، معزول الاتجاه عند العرض. */
export const megabytes = (value: number, locale: Locale) => new Intl.NumberFormat(locale === "ar" ? "ar-u-nu-latn" : "en", { maximumFractionDigits: value < 10 * 1048576 ? 1 : 0 }).format(value / 1048576);
/**
 * مرحلة الواجهة فوق حالة الجلسة (U2: ثماني مراحل فوق ست حالات عقد): الكلمة والأيقونة والنغمة معًا، لا لون وحده.
 * «انقطع الاتصال» مرحلة واجهة فوق `in_progress` حين يغيب الاتصال، و«مكرّر» فوق `deduplicated`.
 */
export function uploadStage(update: UploadUpdate, online = true): { stage: "hashing" | "created" | "waiting" | "uploading" | "offline" | "paused" | "verifying" | "verified" | "duplicate" | "failed"; tone: "brand" | "muted" | "warn" | "ok" | "danger"; icon: IconName } {
  if (update.phase === "failed") return { stage: "failed", tone: "danger", icon: "alert" };
  if (update.phase === "done") return update.session?.state === "deduplicated" ? { stage: "duplicate", tone: "muted", icon: "form" } : { stage: "verified", tone: "ok", icon: "check" };
  if (update.phase === "processing") return { stage: "verifying", tone: "brand", icon: "shield" };
  if (update.phase === "paused") return { stage: "paused", tone: "warn", icon: "clock" };
  if (update.phase === "uploading") return online ? { stage: "uploading", tone: "brand", icon: "upload" } : { stage: "offline", tone: "warn", icon: "offline" };
  if (update.phase === "hashing") return { stage: "hashing", tone: "muted", icon: "key" };
  return update.waiting ? { stage: "waiting", tone: "muted", icon: "clock" } : { stage: "created", tone: "muted", icon: "clock" };
}

export function DesktopUpload({ locale }: { locale: Locale }) {
  const m = messages[locale], u = m.upload, me = useUser(), reporter = hasRole(me, ...uploadRoles);
  const [files, setFiles] = useState<File[]>([]), [rejected, setRejected] = useState<string[]>([]), [rows, setRows] = useState<Row[]>([]), [pending, setPending] = useState<PendingUpload[]>([]);
  // ملفات فوق حدّ العقد: تُسمّى عند الاختيار بحجمها والحد، ولا تدخل النموذج فلا تُنشأ لها مادة ولا تُحسب بصمتها.
  const [oversized, setOversized] = useState<{ name: string; size: number }[]>([]);
  // مسودة صاحب الحساب بعد جلسة انقطعت (الحقول الأساسية غير الحسّاسة وحدها)، وإلا آخر مكان أُرسلت منه مادة في هذا التبويب. المكوّن يُرسم في المتصفح وحده.
  const [restored] = useState(() => readDraft(me.user_id));
  const [base, setBase] = useState<Base>(() => restored ? { ...initial, ...restored, types: materialTypes.filter(type => restored.types.includes(type)), priority: restored.priority as Base["priority"] } : { ...initial, ...(lastPlace(me.user_id) ?? {}) });
  // وقت آخر محاولة إرسال: منه تُحسب أخطاء الحقول الأساسية (ومنها «وقت التصوير في المستقبل») حسابًا ثابتًا بين رسمة وأخرى.
  const [checkedAt, setCheckedAt] = useState<number | null>(null), [latest] = useState(localNow);
  useEffect(() => { saveDraft(me.user_id, base); }, [base, me.user_id]);
  const [schema, setSchema] = useState<Form | null>(null), [formError, setFormError] = useState(false), [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState<"invalid" | "create" | "files" | null>(null);
  // مفتاح عدم التكرار لإنشاء المادة يبقى في الذاكرة لإعادة المحاولة نفسها، ويتجدد مع كل مادة جديدة.
  const createKey = useRef(crypto.randomUUID()), controls = useRef(new Map<string, UploadControl>()), picker = useRef<HTMLInputElement>(null);
  const [online, setOnline] = useState(true);
  // «انقطع الاتصال» (U2 المرحلة 3): ما وصل محفوظ، وtus يستأنف وحده حين يعود.
  useEffect(() => { const sync = () => setOnline(navigator.onLine); sync(); window.addEventListener("online", sync); window.addEventListener("offline", sync); return () => { window.removeEventListener("online", sync); window.removeEventListener("offline", sync); }; }, []);
  const active = rows.some(row => ["hashing", "creating", "uploading", "paused"].includes(row.update.phase));
  const need = uploadNeed(base);

  // مركز الرفع («رفعات لم تكتمل»): الجلسات غير النهائية من الخادم، وما يقابلها محليًا يُستأنف بإعادة اختيار الملف. وسجل محلي لجلسة لم
  // تعد جارية تُسأل حالتها: ما تحقّق في غياب صاحبه يُعرض «اكتمل» حتى يُقرّه (ثم يبقى للمطابقة وحدها)، وما فشل أو غاب يُمحى.
  const [sessions, setSessions] = useState<SessionView[] | null>(null), [refresh, setRefresh] = useState(0);
  const [finished, setFinished] = useState<{ record: PendingUpload; session: SessionView }[]>([]);
  // ملفات اختيرت وقد تحقّق مثلها في هذا المتصفح: تُسمّى مادتها بدل نموذج مادة جديدة.
  const [uploaded, setUploaded] = useState<{ file: File; record: PendingUpload; receipt: string | null }[]>([]);
  useEffect(() => {
    let live = true;
    void Promise.all([pendingUploads(), myUploads().catch(() => null)]).then(async ([local, remote]) => {
      const done: { record: PendingUpload; session: SessionView }[] = [];
      if (remote) {
        const open = new Set(remote.items.map(s => s.id));
        await Promise.all(local.filter(item => item.session_id && !open.has(item.session_id) && !item.done).map(async item => {
          const session = await readUpload(item.session_id!).catch(error => error instanceof BffError && error.status === 404 ? null : undefined);
          if (session === null || session?.state === "failed") await forgetUpload(item.key);
          else if (session && ["verified", "deduplicated"].includes(session.state)) done.push({ record: item, session });
        }));
        local = local.filter(item => !item.session_id || open.has(item.session_id));
      }
      if (live) { setPending(local.filter(item => !item.done)); setSessions(remote?.items ?? null); setFinished(done); }
    });
    return () => { live = false; };
  }, [rows.length, refresh]);
  // عنوان المادة في كل بطاقة: صاحب الرفع يعرف مادته باسمها لا بحجم الملف.
  const [titles, setTitles] = useState<Record<string, string | null>>({});
  const named = [...pending.map(item => item.material_id), ...(sessions ?? []).map(s => s.material_id), ...finished.map(item => item.record.material_id), ...uploaded.map(item => item.record.material_id)];
  const missing = [...new Set(named)].filter(id => !(id in titles)).sort().join(",");
  useEffect(() => {
    if (!missing) return;
    let live = true;
    void Promise.all(missing.split(",").map(id => browserApi().GET("/materials/{id}", { params: { path: { id } } }).then(dataOrThrow).then(material => [id, material.title] as const, () => [id, null] as const)))
      .then(found => { if (live) setTitles(current => ({ ...current, ...Object.fromEntries(found) })); });
    return () => { live = false; };
  }, [missing]);
  useEffect(() => {
    // الخروج أو الإبطال: يُلغى كل رفع جارٍ ويُمسح ما حُفظ للاستئناف (S10). وانتهاء الجلسة الطبيعي يوقفه ويبقي سجله وما وصل منه، فيستأنفه
    // صاحبه بعد دخوله من الموضع الذي يعرفه الخادم (ملحق ADR 0014).
    const running = controls.current;
    const stop = (event: Event) => {
      const expired = (event as CustomEvent<{ reason?: string } | undefined>).detail?.reason === "expired";
      for (const control of running.values()) if (expired) control.stop(); else control.cancel();
      running.clear(); if (!expired) clearUploads();
    };
    window.addEventListener("clear-private-state", stop);
    // مغادرة الصفحة داخل التطبيق توقف النقل وتبقي سجل الاستئناف.
    return () => { window.removeEventListener("clear-private-state", stop); for (const control of running.values()) control.stop(); };
  }, []);
  // قبل نهاية الجلسة (ثماني ساعات مطلقة) بعشر دقائق والرفع جارٍ: تنبيه بوقتها وبما يحدث للرفع حينها.
  const deadline = useSyncExternalStore(subscribeSessionClock, sessionDeadline, () => null), [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active || deadline === null) return;
    const tick = () => setNow(Date.now()), timer = setInterval(tick, 15000); tick();
    return () => clearInterval(timer);
  }, [active, deadline]);
  const ending = active && deadline !== null && deadline - now <= 10 * 60000 ? new Intl.DateTimeFormat(dateLocale(locale), { hour: "2-digit", minute: "2-digit" }).format(deadline) : null;
  useEffect(() => {
    if (!active) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = u.leaveWarning; };
    window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn);
  }, [active, u.leaveWarning]);
  useEffect(() => {
    if (!reporter) return;
    const controller = new AbortController();
    // النموذج كاملًا بلا تصفية بنوع: المادة قد تحمل أنواعًا عدة، والراسم يُظهر حقول كل نوع مختار كما يتحقق الخادم.
    void browserApi().GET("/forms/current", { signal: controller.signal }).then(dataOrThrow)
      .then(data => { if (!controller.signal.aborted) { setSchema(data); setFormError(false); } }).catch(() => { if (!controller.signal.aborted) setFormError(true); });
    return () => controller.abort();
  }, [attempt, reporter]);

  /** ملفات المادة الواحدة معًا: جلسة كل ملف تُنشأ (بعد بصمته) قبل أن يبدأ نقل أيٍّ منها، فلا يتحقق أصلٌ قبل أن تُنشأ جلسات إخوته. */
  function launchAll(chosen: File[], materialId: string) {
    const gate = barrier(chosen.length);
    for (const file of chosen) void launch(file, materialId, gate);
  }
  async function launch(file: File, materialId: string, gate: () => Promise<void>) {
    const key = fileKey(file), record = await recordKey(key);
    if (controls.current.has(key)) { void gate(); return; }
    const report = (update: UploadUpdate) => { const at = Date.now(); setRows(current => current.map(row => row.key === key ? { ...row, update, verifiedAt: row.verifiedAt ?? (update.phase === "done" ? at : undefined) } : row)); };
    setRows(current => [...current.filter(row => row.key !== key), { key, record, name: file.name, materialId, file, update: { phase: "hashing", hashed: 0, sent: 0, total: file.size, resumed: false } }]);
    const control = startUpload(file, materialId, report, "original", gate);
    controls.current.set(key, control);
    setRows(current => current.map(row => row.key === key ? { ...row, control } : row));
    void control.done.finally(() => { controls.current.delete(key); setRefresh(n => n + 1); });
  }

  async function choose(list: FileList | null) {
    const chosen = Array.from(list ?? []), fresh: File[] = [], known = new Map<string, File[]>(), seen: { file: File; record: PendingUpload; receipt: string | null }[] = [];
    setRejected(chosen.filter(file => !acceptedFile(file.name)).map(file => file.name)); setFailure(null);
    setOversized(chosen.filter(file => acceptedFile(file.name) && tooLarge(file)).map(file => ({ name: file.name, size: file.size })));
    for (const file of chosen.filter(file => acceptedFile(file.name) && !tooLarge(file))) {
      // ملف سبق رفع جزء منه: يُستأنف مباشرة لمادته، بلا نموذج جديد (وملفات المادة الواحدة معًا).
      // وملف تحقّق مثله هنا: تُسمّى مادته، ولا تُنشأ له مادة ثانية إلا بطلب صريح.
      const record = await findUpload(await recordKey(fileKey(file))), away = finished.find(item => item.record.key === record?.key);
      if (record && (record.done || away)) seen.push({ file, record, receipt: record.done?.receipt ?? away?.session.receipt_number ?? null });
      else if (record) known.set(record.material_id, [...known.get(record.material_id) ?? [], file]); else fresh.push(file);
    }
    for (const [materialId, same] of known) launchAll(same, materialId);
    setUploaded(seen); setFiles(fresh);
  }

  /** ملف تحقّق مثله وطلب صاحبه صراحةً مادة جديدة له: يُنسى سجله ويدخل النموذج. */
  async function anew(file: File, record: PendingUpload) {
    await forgetUpload(record.key);
    setUploaded(current => current.filter(item => item.record.key !== record.key));
    setFiles(current => current.some(item => fileKey(item) === fileKey(file)) ? current : [...current, file]);
  }

  /** ملف رفض الخادم جلسته لأن أصل مادته تحقّق من ملف آخر: يُنقل إلى نموذج مادة جديدة، ولا يُعاد إلى مادته. */
  function elsewhere(row: Row) {
    const file = row.file;
    if (!file) return;
    setRows(current => current.filter(item => item.key !== row.key));
    setFiles(current => current.some(item => fileKey(item) === row.key) ? current : [...current, file]);
    requestAnimationFrame(() => { const heading = document.getElementById("upload-material-title"); heading?.scrollIntoView({ block: "start" }); heading?.focus(); });
  }

  async function submit(dynamic: Values) {
    if (!files.length) { setFailure("files"); return; }
    const title = base.title.trim();
    // لا يُرسَل طلب بلا جواب صريح عن الحساسية، ولو وصل الإرسال من غير الزر
    const sensitivity = sensitivityFlags(base.sensitivity);
    const at = Date.now();
    if (need || !sensitivity || baseErrors(base, at).length) { setCheckedAt(at); return; }
    setBusy(true); setFailure(null);
    try {
      const material = await createMaterial<Material>({
        title, material_types: materialTypes.filter(type => base.types.includes(type)), tags: base.tags, governorate: base.governorate.trim(), city: base.city.trim(), ...(base.shot_at ? { shot_at: new Date(base.shot_at).toISOString() } : {}),
        priority: base.priority, sensitivity,
        display_name: base.mode === "pseudonym" ? { mode: "pseudonym", pseudonym: base.pseudonym.trim() } : { mode: base.mode },
        form_version: schema!.version, dynamic_fields: dynamic,
      }, createKey.current);
      launchAll(files, material.id);
      // أُرسلت: لا مسودة تبقى، والمكان يُذكَر للمادة التالية كما في تطبيقَي المراسل.
      rememberPlace(me.user_id, base.governorate.trim(), base.city.trim()); clearDraft();
      createKey.current = crypto.randomUUID(); setFiles([]); setCheckedAt(null); setBase({ ...initial, governorate: base.governorate.trim(), city: base.city.trim() });
    } catch (error) { setFailure(error instanceof BffError && error.status === 422 ? "invalid" : "create"); }
    finally { setBusy(false); }
  }

  if (!reporter) return <NoAccess locale={locale} me={me} title={u.title} denied={u.reporterOnly} />;
  const set = <K extends keyof Base>(key: K, value: Base[K]) => setBase(current => ({ ...current, [key]: value }));
  // الحقول الأساسية تُفحص مع الديناميكية في المحاولة نفسها: لكل حقل خاطئ رسالته تحته (خارج `label` كي لا تدخل في اسمه) و`aria-invalid`، والتركيز على أولها.
  const wrong = checkedAt === null ? [] : baseErrors(base, checkedAt), invalid = (field: BaseField) => wrong.includes(field);
  const error = (field: BaseField) => <span className="field-error" id={`upload-${field}-error`}>{invalid(field) && u.errors[field]}</span>;
  const marks = (field: BaseField) => ({ "aria-invalid": invalid(field), "aria-describedby": `upload-${field}-error` });
  const center = pairSessions(sessions ?? [], pending);
  return <><Heading locale={locale} />
    <section className="card upload-step upload-files" aria-labelledby="upload-files-title"><h2 id="upload-files-title"><span className="step-number" dir="ltr">1</span>{u.files}</h2>
      <label className="drop-zone"><Icon name="upload" size={28} /><strong id="upload-choose">{u.choose}</strong><small id="upload-files-help">{u.filesHelp}</small>
        <input ref={picker} type="file" multiple accept={cameraExtensions.join(",")} aria-labelledby="upload-choose" aria-describedby="upload-files-help" onChange={e => { void choose(e.target.files); e.target.value = ""; }} /></label>
      {rejected.map(name => <p key={name} className="notice error" role="alert">{fill(u.unsupported, name)}</p>)}
      {oversized.map(({ name, size }) => { const [before, rest] = u.tooLarge.split("{name}"), [middle, after] = rest.split("{size}");
        return <p key={name} className="notice error" role="alert" data-testid="upload-too-large">{before}<bdi>{name}</bdi>{middle}<bdi dir="ltr">{bytes(size, locale)}</bdi>{after}</p>; })}
      {files.length > 0 && <ul className="upload-selection">{files.map(file => <li key={fileKey(file)}><Icon name="film" size={16} /><bdi>{file.name}</bdi> <small className="muted"><bdi dir="ltr">{bytes(file.size, locale)}</bdi></small></li>)}</ul>}
      {restored && !files.length && !rows.length && <p className="notice" role="status" data-testid="upload-draft">{u.draftRestored}</p>}
      {uploaded.map(({ file, record, receipt }) => { const title = titles[record.material_id], [before, rest] = (title ? u.center.known : u.center.knownUntitled).split("{name}"), [middle, after = ""] = rest.split("{title}");
        return <div key={record.key} className="notice upload-known" role="status" data-testid="upload-known">
          <p>{before}<bdi>{file.name}</bdi>{middle}{title && <bdi>{title}</bdi>}{after}</p>
          {receipt && <p className="caption">{u.receipt}: <bdi dir="ltr" className="ref">{receipt}</bdi></p>}
          <div className="actions"><Link prefetch={false} className="button" href={`/${locale}/materials/${record.material_id}`}>{u.open}</Link><button type="button" className="secondary" onClick={() => void anew(file, record)}>{u.center.anyway}</button></div>
        </div>; })}
      <UploadCenter locale={locale} pairs={center.pairs.filter(pair => !rows.some(row => row.update.session?.id === pair.session.id || row.record === pair.record?.key))} orphans={center.orphans.filter(item => !rows.some(row => row.record === item.key))} finished={finished.filter(item => !rows.some(row => row.record === item.record.key))} titles={titles} changed={() => setRefresh(n => n + 1)} pick={() => picker.current?.click()} />
    </section>
    {ending && <p className="notice warn" role="alert" data-testid="session-ending">{u.sessionEnding.split("{time}")[0]}<bdi dir="ltr">{ending}</bdi>{u.sessionEnding.split("{time}")[1]}</p>}
    {rows.length > 0 && <section className="upload-rows" aria-live="polite" aria-label={u.progressTitle}>{rows.map(row => <UploadRow key={row.key} row={row} online={online} locale={locale} pick={() => picker.current?.click()} again={elsewhere} />)}</section>}
    {files.length > 0 && <section className="card form-card upload-step" aria-labelledby="upload-material-title"><h2 id="upload-material-title" tabIndex={-1}><span className="step-number" dir="ltr">2</span>{u.material}</h2>
      <fieldset className="upload-types"><legend>{u.types}</legend><small className="field-help">{u.typesHelp}</small>
        <div className="chip-row">{materialTypes.map(type => { const on = base.types.includes(type);
          return <button key={type} type="button" className="chip" aria-pressed={on} onClick={() => set("types", on ? base.types.filter(other => other !== type) : [...base.types, type])}>{m.types[type]}</button>; })}</div></fieldset>
      {formError ? <div role="alert"><p>{m.formMissing}</p><button onClick={() => setAttempt(n => n + 1)}>{m.retry}</button></div> : !schema ? <p role="status">{m.loading}</p> :
        <DynamicForm key={schema.version} schema={schema} type={base.types} permissions={me.permissions} locale={locale} onSubmit={dynamic => void submit(dynamic)} submitLabel={busy ? u.creating : u.start} disabled={busy || !!need} unavailable={webUnavailable} onAttempt={() => { const at = Date.now(); setCheckedAt(at); setFailure(null); return baseErrors(base, at).length === 0; }}>
          <div className="upload-base">
            <div className="upload-field"><label>{u.titleLabel}<input value={base.title} maxLength={80} required {...marks("title")} onChange={e => set("title", e.target.value)} /></label>{error("title")}</div>
            {/* اقتراح من جدول المحافظات (القيمة المرسلة اسمها العربي كما في الجدول)، والكتابة الحرة باقية: العقد نص. */}
            <div className="upload-field"><label>{m.governorate}<input value={base.governorate} maxLength={64} required list="upload-governorates" {...marks("governorate")} onChange={e => set("governorate", e.target.value)} /></label>{error("governorate")}
              <datalist id="upload-governorates">{Object.entries(m.governorates).map(([name, shown]) => <option key={name} value={name}>{shown === name ? undefined : shown}</option>)}</datalist></div>
            <div className="upload-field"><label>{u.city}<input value={base.city} maxLength={64} required {...marks("city")} onChange={e => set("city", e.target.value)} /></label>{error("city")}</div>
            <div className="upload-field"><label>{u.shotAt}<input type="datetime-local" value={base.shot_at} max={latest} {...marks("shot_at")} onChange={e => set("shot_at", e.target.value)} /></label>{error("shot_at")}</div>
            <label>{u.priority}<select value={base.priority} onChange={e => set("priority", e.target.value as Base["priority"])}>{states.priority.map(p => <option key={p} value={p}>{m.states.priority[p]}</option>)}</select></label>
            <fieldset className="upload-tags"><legend>{u.tags}</legend><small className="field-help">{u.tagsHelp}</small><TagEntry locale={locale} tags={base.tags} onChange={tags => set("tags", tags)} /></fieldset>
            <fieldset className="upload-question"><legend>{u.sensitivityQuestion}</legend><small className="field-help">{u.sensitivityHelp}</small>
              <Answer name="sensitivity" value={base.sensitivity.gate === null ? null : base.sensitivity.gate === "yes"} locale={locale} onChange={yes => set("sensitivity", answerSensitivity(base.sensitivity, yes ? "yes" : "no"))} />
              {base.sensitivity.gate === "yes" && sensitivityFlagNames.map(flag => <fieldset key={flag} className="upload-followup"><legend>{u.followups[flag]}</legend>
                <Answer name={`sensitivity-${flag}`} value={base.sensitivity[flag]} locale={locale} onChange={yes => set("sensitivity", answerFollowup(base.sensitivity, flag, yes))} /></fieldset>)}
            </fieldset>
            <label>{u.displayName}<select value={base.mode} onChange={e => set("mode", e.target.value as Base["mode"])}>{(["network", "pseudonym", "real_name"] as const).map(mode => <option key={mode} value={mode}>{u.displayModes[mode]}</option>)}</select></label>
            {base.mode === "pseudonym" && <div className="upload-field"><label>{u.pseudonym}<input value={base.pseudonym} maxLength={80} {...marks("pseudonym")} onChange={e => set("pseudonym", e.target.value)} /></label>{error("pseudonym")}</div>}
          </div>
        </DynamicForm>}
      {need && schema && !formError && <p className="field-hint" role="status" data-testid="upload-need">{u.need[need]}</p>}
      {failure && <p className="notice error" role="alert">{failure === "invalid" ? u.invalid : failure === "files" ? u.noFiles : u.createFailed}</p>}
    </section>}
  </>;
}

/** عنوان المادة داخل جملتها، معزول الاتجاه؛ ولا شيء إن لم يُعرف بعد. */
function inMaterial(template: string, title: string | null | undefined) {
  if (!title) return null;
  const [before, after] = template.split("{title}");
  return <>{before}<bdi>{title}</bdi>{after}</>;
}

/**
 * «رفعات لم تكتمل» (U2 المرحلة 4): بطاقة لكل ملف بمادته وحالته من الخادم. «يحتاج الملف»: الجلسة قائمة والمتصفح لا يحتفظ بالملف بعد
 * الإغلاق، فيُعاد اختياره ليكمل («استأنف») أو يُلغى. «جارٍ التحقق»: وصل كاملًا. «اكتمل»: تحقّق بعد أن غادر صاحبه الصفحة، فيُقرّه.
 * وجلسة بلا سجل محلي (جهاز آخر، أو تخزين ممسوح) لا تُستأنف هنا، لكن تُلغى.
 */
function UploadCenter({ locale, pairs, orphans, finished, titles, changed, pick }: { locale: Locale; pairs: { session: SessionView; record: PendingUpload | null }[]; orphans: PendingUpload[]; finished: { record: PendingUpload; session: SessionView }[]; titles: Record<string, string | null>; changed: () => void; pick: () => void }) {
  const u = messages[locale].upload, c = u.center, [busy, setBusy] = useState<string | null>(null), [failed, setFailed] = useState(false);
  if (!pairs.length && !orphans.length && !finished.length) return null;
  async function abort(id: string, record: PendingUpload | null) {
    setBusy(id); setFailed(false);
    try { await abortUpload(id); if (record) await forgetUpload(record.key); changed(); }
    catch { setFailed(true); } finally { setBusy(null); }
  }
  const material = (id: string) => { const line = inMaterial(c.inMaterial, titles[id]); return line && <p className="upload-material" data-testid="pending-material">{line}</p>; };
  const open = (id: string) => <Link prefetch={false} className="button secondary" href={`/${locale}/materials/${id}`}>{u.open}</Link>;
  // الخادم لا يعرف ما وصل أثناء النقل (العدّاد يتحدّث عند الاكتمال)، فالبطاقة لا تقول «0%» وهي لا تعرف: النسبة تظهر حين يعرفها الخادم وحدها.
  return <div className="upload-pending"><h3>{u.pending}</h3>{failed && <p className="notice error" role="alert">{u.abortFailed}</p>}<ul>
    {pairs.map(({ session: s, record }) => { const known = s.bytes_received > 0, pct = percent(s.bytes_received, s.size_bytes), resumable = !!record;
      if (s.state === "completed") return <li key={s.id} className="upload-card" data-testid="pending-upload" data-status="verifying" data-resumable="false">
        <div className="upload-card-head"><span className="badge state brand"><Icon name="shield" size={14} />{c.verifying}</span><small className="muted">{formatDate(s.created_at, locale)}</small></div>
        {material(s.material_id)}<p className="caption"><bdi dir="ltr">{bytes(s.size_bytes, locale)}</bdi></p><p className="upload-note">{u.stage.verifying}</p>
        <div className="actions">{open(s.material_id)}</div></li>;
      return <li key={s.id} className="upload-card" data-testid="pending-upload" data-status={resumable ? "needs-file" : "other-device"} data-resumable={resumable ? "true" : "false"}>
        <div className="upload-card-head"><span className="badge state warn"><Icon name="clock" size={14} />{resumable ? c.needsFile : known ? u.stage.incomplete.replace("{pct}", String(pct)) : u.stage.incompleteUnknown}</span><small className="muted">{formatDate(s.created_at, locale)}</small></div>
        {material(s.material_id)}
        {known && <span className="upload-bar" aria-hidden="true"><span style={{ inlineSize: `${pct}%` }} /></span>}
        <p className="caption"><bdi dir="ltr">{known ? `${bytes(s.bytes_received, locale)} / ${bytes(s.size_bytes, locale)}` : bytes(s.size_bytes, locale)}</bdi></p>
        <p className="upload-note">{resumable ? known ? u.reselect.replace("{pct}", String(pct)) : u.reselectUnknown : u.otherDevice}</p>
        <div className="actions">{resumable && <button type="button" onClick={pick}>{u.chooseSame}</button>}<button type="button" className="secondary" disabled={busy === s.id} onClick={() => void abort(s.id, record)}>{u.abort}</button></div>
      </li>; })}
    {orphans.map(item => <li key={item.key} className="upload-card" data-testid="pending-upload" data-status="needs-file" data-resumable="true">
      <div className="upload-card-head"><span className="badge state warn"><Icon name="clock" size={14} />{c.needsFile}</span><small className="muted">{formatDate(new Date(item.updated_at).toISOString(), locale)}</small></div>
      {material(item.material_id)}<p className="caption"><bdi dir="ltr">{bytes(item.create.size_bytes, locale)}</bdi></p><p className="upload-note">{u.pendingHelp}</p>
      <div className="actions"><button type="button" onClick={pick}>{u.chooseSame}</button><button type="button" className="secondary" onClick={() => void forgetUpload(item.key).then(changed)}>{u.forget}</button></div></li>)}
    {finished.map(({ record, session: s }) => <li key={record.key} className="upload-card" data-testid="pending-upload" data-status="done" data-resumable="false">
      <div className="upload-card-head"><span className="badge state ok"><Icon name="check" size={14} />{c.done}</span><small className="muted">{formatDate(s.created_at, locale)}</small></div>
      {material(s.material_id)}<p className="caption"><bdi dir="ltr">{bytes(s.size_bytes, locale)}</bdi></p><p className="upload-note">{c.doneAway}</p>
      {s.receipt_number && <p className="caption">{u.receipt}: <bdi dir="ltr" className="ref">{s.receipt_number}</bdi></p>}
      <div className="actions">{open(s.material_id)}<button type="button" className="secondary" onClick={() => void markDone(record.key, s.receipt_number ?? null).then(changed)}>{c.dismiss}</button></div></li>)}
  </ul></div>;
}

/** جواب «لا/نعم» بلا اختيار مسبق: `null` حتى يجيب المراسل. */
function Answer({ name, value, locale, onChange }: { name: string; value: boolean | null; locale: Locale; onChange: (yes: boolean) => void }) {
  const m = messages[locale];
  return <div className="answer-pair">{([false, true] as const).map(yes => <label key={String(yes)} className="check"><input type="radio" name={name} checked={value === yes} onChange={() => onChange(yes)} />{yes ? m.yes : m.no}</label>)}</div>;
}

function Heading({ locale }: { locale: Locale }) {
  const u = messages[locale].upload;
  return <div className="page-head"><div><h1>{u.title}</h1><p className="muted">{u.lead}</p></div></div>;
}

/** بطاقة الرفع (U2): اسم الملف وحجمه، والشريط، ثم سطر المرحلة بأيقونة وكلمة، ثم أفعالها. اسم الملف لصاحب الجلسة وحده ولا يُنقل إلى سجل. */
/** `again`: صفحة الرفع تأخذ الملف إلى نموذج مادة جديدة حين يرفض الخادم جلسته لمادته؛ وفي غيرها رابط إلى صفحة الرفع. */
export function UploadRow({ row, online, locale, pick, again }: { row: Row; online: boolean; locale: Locale; pick: () => void; again?: (row: Row) => void }) {
  const m = messages[locale], u = m.upload, { update, control } = row, { stage, tone, icon } = uploadStage(update, online);
  const receipt = update.session?.receipt_number, delivered = stage === "verified" && !!receipt;
  const value = update.phase === "hashing" ? update.hashed : update.sent, pct = percent(value, update.total), moving = ["hashing", "uploading", "paused"].includes(update.phase);
  const line = stage === "uploading" ? u.stage.progress.replace("{sent}", megabytes(update.sent, locale)).replace("{total}", megabytes(update.total, locale)).replace("{pct}", String(pct))
    : stage === "paused" ? u.stage.pausedAt.replace("{pct}", String(pct)) : stage === "failed" ? u.failure[update.failure ?? "rejected"] : u.stage[stage];
  return <article className={`upload-card ${update.phase}`} data-testid="upload-row" data-phase={update.phase} data-stage={stage}>
    <div className="upload-card-head"><strong><bdi>{row.name}</bdi></strong><small className="muted"><bdi dir="ltr">{bytes(update.total, locale)}</bdi></small>{update.resumed && <span className="badge">{u.resumed}</span>}</div>
    {moving ? <progress max={update.total} value={value} aria-label={fill(u.progress, row.name)} /> : <span className={`upload-bar ${tone}`} aria-hidden="true"><span style={{ inlineSize: update.phase === "failed" ? `${pct}%` : "100%" }} /></span>}
    {/* الإيصال بطاقة لا سطر (reporter-v2.md 06): ما وصل، ومتى، وبأي بصمة */}
    {delivered ? <div className="upload-receipt" data-testid="upload-receipt-card"><h3><Icon name="check" size={18} />{u.receiptTitle}</h3>
      <dl>
        <div><dt>{u.receipt}</dt><dd><bdi dir="ltr" className="ref" data-testid="upload-receipt">{receipt}</bdi></dd></div>
        {row.verifiedAt !== undefined && <div><dt>{u.receiptTime}</dt><dd>{formatDate(new Date(row.verifiedAt).toISOString(), locale)}</dd></div>}
        <div><dt>{u.receiptSize}</dt><dd><bdi dir="ltr">{bytes(update.total, locale)}</bdi></dd></div>
        {update.sha && <div><dt>{u.receiptHash}</dt><dd><bdi dir="ltr" className="ref">{update.sha.slice(0, 8)}</bdi></dd></div>}
      </dl></div>
      : <p className={`upload-stage ${tone}`}><Icon name={icon} size={16} /><span><strong className="visually-hidden">{u.phase[update.phase]}: </strong>{line}</span></p>}
    {stage === "uploading" && <p className="caption">{u.stage.keepOpen}</p>}
    {stage === "failed" && update.failure && ["checksum_mismatch", "network"].includes(update.failure) && <p className="caption">{u.stage.failedHint}</p>}
    {receipt && !delivered && <p className="caption">{u.receipt}: <bdi dir="ltr" className="ref" data-testid="upload-receipt">{receipt}</bdi></p>}
    <div className="actions">
      {update.phase === "uploading" && <button className="secondary" onClick={() => control?.pause()}>{u.pause}</button>}
      {update.phase === "paused" && <button onClick={() => control?.resume()}>{u.resume}</button>}
      {["hashing", "creating", "uploading", "paused"].includes(update.phase) && <button className="secondary" onClick={() => control?.cancel()}>{u.cancel}</button>}
      {update.phase === "failed" && update.failure === "new_material" ? again && row.file ? <button type="button" onClick={() => again(row)}>{u.newMaterial}</button> : <Link prefetch={false} className="button" href={`/${locale}/upload`}>{u.newMaterial}</Link>
        : update.phase === "failed" && update.failure !== "session_revoked" && <button type="button" onClick={pick}>{u.uploadAgain}</button>}
      {update.phase === "done" && <button type="button" className="secondary" onClick={pick}>{u.uploadAnother}</button>}
      {["processing", "done"].includes(update.phase) && <Link prefetch={false} className="button secondary" href={`/${locale}/materials/${row.materialId}`}>{u.open}</Link>}
    </div>
  </article>;
}

function bytes(value: number, locale: Locale) {
  const units = ["B", "KB", "MB", "GB", "TB"]; let index = 0, size = value;
  while (size >= 1024 && index < units.length - 1) { size /= 1024; index++; }
  return `${new Intl.NumberFormat(numberLocale(locale), { maximumFractionDigits: 1 }).format(size)} ${units[index]}`;
}
