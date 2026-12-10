"use client";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { humanDuration, longDate, messages, plural, type Locale } from "@/lib/i18n";
import type { Material } from "@/lib/types";
import { governorateName } from "@/lib/format";
import { durationLabel } from "@/lib/my-materials";
import { cardModel, contentPath, hoverDelayMs, hoverPlays, inlinePlays, lockedStatus, step, type CardModel } from "@/lib/library";
import { MediaCheckBadge, photographer, stateTone, type StateTrack } from "./states";
import { MediaPreview } from "./media-preview";
import { Icon } from "./icon";

type Playback = { id: string; mode: "hover" | "inline" } | null;
const tracks: StateTrack[] = ["technical_state", "editorial_state", "rights_state"];
const fill = (text: string, values: Record<string, string | number>) => Object.entries(values).reduce((out, [key, value]) => out.replaceAll(`{${key}}`, String(value)), text);

/** هل يحوم المؤشّر بدقة (حاسوب) ولا يطلب صاحبه تقليل الحركة؟ يُقرأ في المتصفح ويتبع تغيّره (فأرة تُوصل بلوح). */
function useHoverDevice() {
  const [device, setDevice] = useState({ hover: false, reducedMotion: true });
  useEffect(() => {
    const hover = window.matchMedia("(hover: hover) and (pointer: fine)"), motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setDevice({ hover: hover.matches, reducedMotion: motion.matches }); sync();
    hover.addEventListener("change", sync); motion.addEventListener("change", sync);
    return () => { hover.removeEventListener("change", sync); motion.removeEventListener("change", sync); };
  }, []);
  return device;
}

/** يسأل الـBFF عن المشتق ببايت واحد بعد فشل العنصر: 403 و404 قرار وصول (قفل)، وغيرهما عطل عابر. */
async function locked(src: string) {
  try {
    const response = await fetch(src, { headers: { Range: "bytes=0-0" }, credentials: "same-origin", cache: "no-store" });
    void response.body?.cancel().catch(() => {});
    return lockedStatus(response.status);
  } catch { return false; }
}

type GridProps = {
  items: Material[]; locale: Locale; now: number; label: string; testId?: string;
  /** نسبة الرفع الجاري لمادة لم يصل ملفها (من لقطة غرفة الأخبار)، إن عُرفت. */
  progress?: (id: string) => number | null;
  /** أفعال البطاقة (الاستلام والتحويل في الوارد)؛ لا شيء في «موادي» والأرشيف. */
  actions?: (material: Material) => ReactNode;
  /** السطر الثانوي حين تريد الصفحة غيره (الأرشيف: تاريخ آخر تعديل بدل «منذ»). */
  meta?: (material: Material) => ReactNode;
};
export type LibraryCardState = Pick<CardProps, "device" | "playing" | "revealed" | "onHover" | "onPlay" | "onReveal" | "onQuick">;

/**
 * المكتبة المرئية (ADR 0124) لأي ترتيب تعرضه الصفحة: تشغيل واحد في الوقت نفسه (بالوقوف بالمؤشّر الدقيق، أو بزرّ التشغيل في المكان)، وما كُشف من
 * الحسّاسة في هذه الصفحة، والمعاينة السريعة بالمشغّل القائم بترتيب `items` (ما يراه صاحب الصفحة بالترتيب نفسه). يعيد حال كل بطاقة ونافذة المعاينة.
 */
export function useLibrary(items: Material[], locale: Locale, now: number): { card: (material: Material) => LibraryCardState; dialog: ReactNode } {
  const device = useHoverDevice(), [playing, setPlaying] = useState<Playback>(null), [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set());
  const [quick, setQuick] = useState<string | null>(null), opener = useRef<HTMLElement | null>(null);
  const reveal = useCallback((id: string) => setRevealed(old => new Set(old).add(id)), []);
  // المادة التي فُتحت إن خرجت من العرض (تحديث) لا تُرسم المعاينة، ولا تقفز إلى غيرها.
  const index = quick ? items.findIndex(item => item.id === quick) : -1;
  const close = useCallback(() => { setQuick(null); opener.current?.focus(); opener.current = null; }, []);
  const card = (material: Material): LibraryCardState => ({
    device, playing: playing?.id === material.id ? playing.mode : null, revealed: revealed.has(material.id),
    onHover: start => setPlaying(current => start ? (current?.mode === "inline" ? current : { id: material.id, mode: "hover" }) : current?.id === material.id && current.mode === "hover" ? null : current),
    onPlay: start => setPlaying(current => start ? { id: material.id, mode: "inline" } : current?.id === material.id ? null : current),
    onReveal: () => reveal(material.id),
    onQuick: trigger => { opener.current = trigger; setPlaying(null); setQuick(material.id); },
  });
  const dialog = index >= 0 ? <QuickPreview items={items} index={index} locale={locale} now={now} revealed={revealed} onReveal={reveal} onMove={next => setQuick(items[next].id)} onClose={close} /> : null;
  return { card, dialog };
}

/** الشبكة نفسها: بطاقة لكل مادة بترتيبها، والمعاينة السريعة بالترتيب نفسه. الحسّاسة تحت غطاء حتى تُكشف بنقرة صريحة، ولا تُطلب صورتها قبل ذلك. */
export function LibraryGrid({ items, locale, now, label, testId, progress, actions, meta }: GridProps) {
  const library = useLibrary(items, locale, now);
  return <>
    <ul className="library-grid" aria-label={label} data-testid="library-grid">{items.map(material => <MaterialCard key={material.id} material={material} locale={locale} now={now} testId={testId}
      {...library.card(material)} progress={progress?.(material.id) ?? null} actions={actions?.(material)} meta={meta?.(material)} />)}</ul>
    {library.dialog}
  </>;
}

/** هياكل الشبكة أثناء التحميل الأول، بمقاس البطاقة نفسه فلا تقفز الصفحة. */
export function LibrarySkeleton({ count = 8, testId }: { count?: number; testId?: string }) {
  return <ul className="library-grid" aria-hidden="true" data-testid={testId}>{Array.from({ length: count }, (_, i) => <li key={i} className="library-card skeleton-card"><span className="skeleton media" /><span className="library-body"><span className="skeleton line wide" /><span className="skeleton line" /></span></li>)}</ul>;
}

type CardProps = {
  material: Material; locale: Locale; now: number; device: { hover: boolean; reducedMotion: boolean }; playing: "hover" | "inline" | null; revealed: boolean; progress?: number | null;
  /** `material-row` في الوارد، و`mine-row` في «موادي»، و`archive-card` في الأرشيف. */
  testId?: string; actions?: ReactNode; meta?: ReactNode; footer?: ReactNode;
  /** مادة من تغطية مفتوحة في «موادي»: تتبع غلافها في الشبكة. */
  nested?: boolean;
  onHover: (start: boolean) => void; onPlay: (start: boolean) => void; onReveal: () => void; onQuick: (trigger: HTMLElement) => void;
};

/**
 * بطاقة المادة (`Media card` في الويب): الملصق بشارة المدة و«N ملفات» ووسم العاجل والحساسية، ثم العنوان بسطرين، وسطر «اسم العرض · المحافظة ·
 * النوع · منذ»، والحالات الثلاث رقائق منفصلة في صف واحد. رقم الإيصال في وضع القائمة وحده. لا إحداثيات ولا جهاز ولا اسم مصدر.
 */
export function MaterialCard({ material, locale, now, device, playing, revealed, progress = null, testId = "material-row", actions, meta, footer, nested, onHover, onPlay, onReveal, onQuick }: CardProps) {
  const m = messages[locale], w = m.shell.inbox, l = w.library, model = cardModel(material), urgent = material.priority === "urgent";
  const [poster, setPoster] = useState<"ok" | "locked" | "broken">("ok"), [video, setVideo] = useState<"ok" | "locked" | "failed">("ok");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; clearTimeout(timer.current); }; }, []);
  const concealed = model.sensitive && !revealed, title = material.title, href = `/${locale}/materials/${material.id}`;
  const posterSrc = model.poster ? contentPath(material.id, model.poster.id) : null, clipSrc = model.clip ? contentPath(material.id, model.clip.id) : null;
  const ready = model.status === "ready" && poster !== "locked" && video !== "locked", active = !!playing && !!clipSrc && ready && video === "ok" && !concealed;
  const canHover = hoverPlays(device, model) && ready && video === "ok", canPlay = inlinePlays(model, revealed) && ready && !!clipSrc;
  const type = material.material_types[0] ? (m.types as Record<string, string>)[material.material_types[0]] : null;
  const since = now ? w.since.replace("{time}", humanDuration(now - Date.parse(material.created_at), locale)) : longDate(material.created_at, locale);
  return <li data-testid={testId} className={`library-card${urgent ? " urgent" : ""}${nested ? " in-cover" : ""}`} data-status={model.status} data-sensitive={model.sensitive ? (concealed ? "concealed" : "revealed") : undefined}>
    <div className="library-media" data-testid="card-media"
      onPointerEnter={event => { if (event.pointerType !== "mouse" || !canHover) return; clearTimeout(timer.current); timer.current = setTimeout(() => onHover(true), hoverDelayMs); }}
      onPointerLeave={() => { clearTimeout(timer.current); onHover(false); }}>
      {concealed ? <Veil locale={locale} model={model} title={title} onReveal={onReveal} />
        : model.status !== "ready" ? <Status locale={locale} status={model.status} progress={progress} />
        : !ready ? <span className="library-status locked" data-testid="card-locked"><Icon name="lock" size={22} /><span>{l.locked}</span></span>
        : <>{posterSrc && poster === "ok" ? <Image unoptimized src={posterSrc} alt="" width={320} height={180} loading="lazy" data-testid="card-poster" onError={() => void locked(posterSrc).then(lock => { if (alive.current) setPoster(lock ? "locked" : "broken"); })} />
            : <span className="library-icon" aria-hidden="true"><Icon name={model.photos ? "preview" : "film"} size={28} /></span>}
          {/* `muted` خاصية يضعها React عند الإنشاء وحده: ما يرفعه صاحب التشغيل من صوت يبقى مع إعادة الرسم كل ثانية. */}
          {active && <video key={playing} className={`library-video ${playing}`} data-testid="card-video" data-mode={playing} src={clipSrc!} muted autoPlay playsInline preload="none" loop={playing === "hover"} controls={playing === "inline"}
            controlsList="nodownload noremoteplayback noplaybackrate" disablePictureInPicture disableRemotePlayback aria-label={`${m.preview}: ${title}`}
            onError={() => { onPlay(false); void locked(clipSrc!).then(lock => { if (alive.current) setVideo(lock ? "locked" : "failed"); }); }} />}
          {active && <span className="watermark short">{m.watermarkShort}</span>}</>}
      {/* الملصق كله زرّ المعاينة السريعة؛ والتشغيل في المكان زرّ فوقه (اللمس ولوحة المفاتيح)، والإيقاف حين يجري. */}
      {!(active && playing === "inline") && <button type="button" className="library-open" data-testid="quick-open" aria-label={fill(l.quickView, { title })} onClick={event => onQuick(event.currentTarget)} />}
      {canPlay && !(active && playing === "inline") && <button type="button" className="library-play" data-testid="card-play" aria-label={fill(l.play, { title })} onClick={() => { setVideo("ok"); onPlay(true); }}><Icon name="play" size={22} /></button>}
      {active && playing === "inline" && <button type="button" className="library-stop" data-testid="card-stop" aria-label={l.stop} onClick={() => onPlay(false)}><Icon name="x" size={18} /></button>}
      {video === "failed" && !active && <p className="library-note" role="status">{l.playFailed}</p>}
      <span className="library-tags">
        {material.priority !== "normal" && <span className={`priority-pill ${material.priority}`}>{urgent && <Icon name="bolt" size={12} />}{m.states.priority[material.priority]}</span>}
        {model.sensitive && <span className="badge sensitive" data-testid="card-sensitive"><Icon name="shield" size={12} />{m.mine.sensitive}</span>}
        {model.status === "ready" && <MediaCheckBadge material={material} locale={locale} />}
      </span>
      {model.originals > 1 && <span className="library-files">{plural(model.originals, w.files, locale)}</span>}
      {model.duration && <span className="library-duration" dir="ltr" data-testid="card-duration">{durationLabel(model.duration)}</span>}
    </div>
    <div className="library-body">
      <p className="library-title"><Link className="material-link" prefetch={false} href={href}>{title}</Link></p>
      <p className="library-meta">{meta ?? <><span>{photographer(material, locale)}</span><span>{governorateName(material.governorate, m.governorates)}</span>{type && <span>{type}</span>}<span>{since}</span></>}</p>
      <StateChips material={material} locale={locale} check={false} />
      {footer}
      {actions && <div className="library-actions">{actions}</div>}
    </div>
  </li>;
}

/**
 * الحالات الثلاث رقائق مدمجة في صف واحد: أيقونة وكلمة بنغمة الحالة، كلٌّ على مساره. «ملف غير صالح» بجانب الفنية لا بدلها؛ وفي البطاقة
 * (`check` مطفأ) يقوله الملصق، فلا يدفع الرقائق الثلاث عن صفّها.
 */
export function StateChips({ material, locale, check = true }: { material: Material; locale: Locale; check?: boolean }) {
  const m = messages[locale], names: Record<StateTrack, string> = { technical_state: m.technical, editorial_state: m.editorial, rights_state: m.rights };
  return <ul className="library-states" aria-label={m.shell.inbox.states}>{tracks.map(track => {
    const labels = m.states[track] as Record<string, string>, value = material[track], { tone, icon } = stateTone(track, value), word = labels[value] ?? m.notAvailable;
    return <li key={track}><span className="visually-hidden">{names[track]}: </span><span className={`badge state ${tone}`} data-track={track} data-state={value} title={`${names[track]}: ${word}`}><Icon name={icon} size={14} /><span className="state-word">{word}</span></span>
      {check && track === "technical_state" && <MediaCheckBadge material={material} locale={locale} />}</li>;
  })}</ul>;
}

/** غطاء المادة الحسّاسة: لا تُطلب صورتها قبل الكشف (فشل مغلق، ADR 0105 §5)، والوسم وأعلامه بكلمات، والكشف بنقرة صريحة. */
function Veil({ locale, model, title, onReveal }: { locale: Locale; model: CardModel; title: string; onReveal: () => void }) {
  const m = messages[locale], l = m.shell.inbox.library, flags = model.flags ? model.flags.map(flag => m.upload[flag]).join(m.shell.listSeparator) : l.sensitivityUnknown;
  return <span className="library-veil" data-testid="card-veil"><Icon name="shield" size={22} /><small>{flags}</small>
    <button type="button" className="secondary small library-reveal" data-testid="card-reveal" aria-label={fill(l.revealOf, { title })} onClick={onReveal}>{l.reveal}</button></span>;
}

/** المادة بلا ما يُعرض بعد: الحالة بكلمة وأيقونة، و«فشل الاستلام» و«ملف غير صالح» بالأحمر، والرفع الجاري بنسبته. */
function Status({ locale, status, progress }: { locale: Locale; status: Exclude<CardModel["status"], "ready">; progress: number | null }) {
  const m = messages[locale], l = m.shell.inbox.library, danger = status === "failed" || status === "invalid";
  const word = status === "failed" ? m.states.technical_state.failed : status === "invalid" ? m.mediaInvalid.badge : status === "awaiting" ? l.awaiting : status === "unseen" ? l.unseen : l.preparing;
  return <span className={`library-status${danger ? " danger" : ""}`} data-testid="card-status" data-status={status}>
    <Icon name={danger ? "alert" : status === "awaiting" ? "upload" : status === "unseen" ? "preview" : "clock"} size={22} /><span>{word}</span>
    {status === "awaiting" && progress !== null && <><progress max={100} value={progress} aria-label={fill(l.uploading, { pct: progress })} /><small dir="ltr" data-testid="card-progress">{progress}%</small></>}
  </span>;
}

type QuickProps = { items: Material[]; index: number; locale: Locale; now: number; revealed: ReadonlySet<string>; onReveal: (id: string) => void; onMove: (index: number) => void; onClose: () => void };
/**
 * المعاينة السريعة: نافذة بالمشغّل القائم (`MediaPreview`) فوق الصفحة، والسابقة والتالية بترتيب العرض (وبالأسهم: التالية إلى اليسار في العربية)،
 * وEsc يغلقها ويعيد التركيز إلى البطاقة، ورابط صفحة المادة. الحسّاسة تحت غطائها هنا أيضًا حتى تُكشف.
 */
function QuickPreview({ items, index, locale, now, revealed, onReveal, onMove, onClose }: QuickProps) {
  const m = messages[locale], w = m.shell.inbox, l = w.library, dialog = useRef<HTMLDialogElement>(null), material = items[index], model = cardModel(material);
  const previous = index > 0 ? items[index - 1] : null, next = index < items.length - 1 ? items[index + 1] : null, concealed = model.sensitive && !revealed.has(material.id);
  useEffect(() => { const node = dialog.current; if (node && !node.open) node.showModal(); }, []);
  // النافذة تُغلق قبل إعادة التركيز: ما خارج نافذة مفتوحة خامل لا يقبل التركيز.
  const close = () => { dialog.current?.close(); onClose(); };
  const type = material.material_types[0] ? (m.types as Record<string, string>)[material.material_types[0]] : null;
  function keys(event: React.KeyboardEvent<HTMLDialogElement>) {
    // أسهم المشغّل وحقوله له: يقدّم المقطع ولا يقلب المادة.
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || (event.target as Element).closest?.(".material-player, input, select, textarea")) return;
    const to = step(event.key, locale === "ar", index, items.length);
    if (to !== null) { event.preventDefault(); onMove(to); }
  }
  return <dialog ref={dialog} className="modal quick-preview" aria-labelledby="quick-title" aria-describedby="quick-keys" data-testid="quick-preview" onKeyDown={keys} onCancel={event => { event.preventDefault(); close(); }}>
    <header className="quick-head">
      <div className="quick-heading"><p className="caption muted" data-testid="quick-position" dir="auto">{fill(l.position, { n: index + 1, total: items.length })}</p>
        <h2 id="quick-title"><bdi>{material.title}</bdi></h2>
        <p className="library-meta"><span>{photographer(material, locale)}</span><span>{governorateName(material.governorate, m.governorates)}</span>{type && <span>{type}</span>}<span>{now ? w.since.replace("{time}", humanDuration(now - Date.parse(material.created_at), locale)) : longDate(material.created_at, locale)}</span></p></div>
      <button type="button" className="icon-button" data-testid="quick-close" aria-label={l.close} onClick={close}><Icon name="x" /></button>
    </header>
    <div className="quick-stage">{concealed ? <span className="library-media quick-veil"><Veil locale={locale} model={model} title={material.title} onReveal={() => onReveal(material.id)} /></span> : <MediaPreview key={material.id} locale={locale} material={material} />}</div>
    <div className="quick-states"><StateChips material={material} locale={locale} />{model.sensitive && <span className="badge sensitive"><Icon name="shield" size={12} />{m.mine.sensitive}</span>}</div>
    <footer className="quick-foot">
      <button type="button" className="secondary quick-prev" data-testid="quick-previous" disabled={!previous} aria-label={previous ? fill(l.previousOf, { title: previous.title }) : l.previous} onClick={() => onMove(index - 1)}><Icon name="chevron" size={18} />{l.previous}</button>
      <Link prefetch={false} className="button" href={`/${locale}/materials/${material.id}`}>{l.openMaterial}</Link>
      <button type="button" className="secondary quick-next" data-testid="quick-next" disabled={!next} aria-label={next ? fill(l.nextOf, { title: next.title }) : l.next} onClick={() => onMove(index + 1)}>{l.next}<Icon name="chevron" size={18} /></button>
    </footer>
    <p id="quick-keys" className="caption muted quick-keys">{l.keys}</p>
  </dialog>;
}
