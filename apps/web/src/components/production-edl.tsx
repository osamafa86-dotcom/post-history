import { messages, type Locale } from "@/lib/i18n";
import { edlTime, secondsText, type SafeEdl } from "@/lib/production-policy";
import { ScrollRegion } from "./scroll-region";

/**
 * قائمة القص (ADR 0127): كل مقطع من الأصل بنوعه وتوقيتيه على الأصل ومدته ولماذا اختير، بترتيبه في المسودة؛ والمستبعد بسببه في قائمة تُطوى.
 * للقراءة وحدها: لا قص ولا ترتيب ولا خط زمني («لا محرر»). التوقيتات أرقام لاتينية معزولة الاتجاه.
 */
export function EdlTable({ locale, edl }: { locale: Locale; edl: SafeEdl }) {
  const p = messages[locale].production, e = p.edl, span = (from: number, to: number) => <bdi dir="ltr" className="timecode">{edlTime(from)}–{edlTime(to)}</bdi>;
  const seconds = (ms: number) => p.seconds.replace("{s}", secondsText(ms));
  return <section className="edl" aria-labelledby="edl-title" data-testid="production-edl">
    <h4 id="edl-title">{e.title}</h4>
    <p className="caption">{e.caption}</p>
    {edl.clips.length ? <ScrollRegion label={e.title} className="table-scroll edl-scroll">
      <table className="edl-table">
        <thead><tr><th scope="col" className="num">{e.number}</th><th scope="col">{e.role}</th><th scope="col">{e.range}</th><th scope="col" className="num">{e.duration}</th><th scope="col">{e.why}</th></tr></thead>
        <tbody>{edl.clips.map((clip, i) => <tr key={`${clip.index}-${clip.in_ms}`} data-testid="edl-clip" data-role={clip.role}>
          <td className="num">{i + 1}</td>
          <td><span className={`clip-role ${clip.role}`}>{p.roles[clip.role]}</span></td>
          <td>{span(clip.in_ms, clip.out_ms)}</td>
          <td className="num"><bdi dir="ltr">{seconds(clip.out_ms - clip.in_ms)}</bdi></td>
          <td>{clip.reasons.map(reason => p.reasons[reason]).join(messages[locale].shell.listSeparator)}{clip.quality_note && <small className="edl-note">{e.qualityNote}</small>}</td>
        </tr>)}</tbody>
      </table>
    </ScrollRegion> : <p className="muted">{e.noClips}</p>}
    {edl.notes.length > 0 && <ul className="edl-notes caption" data-testid="edl-notes">{edl.notes.map(note => <li key={note} data-note={note}>{e.notes[note]}</li>)}</ul>}
    {edl.excluded.length > 0 && <details className="edl-excluded" data-testid="edl-excluded">
      <summary>{e.excluded.replace("{n}", String(edl.excluded.length))}</summary>
      <ul>{edl.excluded.map((item, i) => <li key={`${item.in_ms}-${i}`} data-testid="edl-excluded-row" data-reason={item.reason ?? "other"}>{span(item.in_ms, item.out_ms)}<span>{p.exclusions[item.reason ?? "other"]}</span></li>)}</ul>
    </details>}
  </section>;
}
