"use client";
import { useState } from "react";
import { browserApi } from "@/lib/browser-api";
import { messages, type Locale } from "@/lib/i18n";
import type { Material } from "@/lib/types";
import { hasRole } from "@/lib/review";
import { fill } from "@/lib/admin-text";
import { sensitivityEditors, sensitivityFlags, sensitivityState, type SensitivityFlag } from "@/lib/sensitivity";
import { assignableStates } from "@/lib/assignment-policy";
import { useMutation } from "@/lib/use-mutation";
import { useUser } from "./session-boundary";
import { ActionStatus } from "./action-status";
import { ConfirmDialog } from "./admin-parts";
import { Icon } from "./icon";

export type SensitivityNotice = "saved" | "stale" | "";
type Draft = { gate: "none" | "some" | null; flags: SensitivityFlag[] };

/**
 * سطر الحساسية في تفاصيل المادة (W2) وتحديدها من المكتب (ADR 0126، قرار المالك 2026-12-11): المادة تصل بلا سؤال الحساسية فتقرأ «لم تُحدَّد
 * بعد»، وتعامَل كحساسة عند النشر ولا تُعرض للبيع حتى تُحدَّد. المشرف في نطاقه ورئيس التحرير ومدير النظام يحدّدونها أو يغيّرونها: «لا شيء من
 * ذلك» أو الأعلام التي فيها، بتأكيد يقول أثره، على `PATCH /materials/{id}` بإصدار الصف (If-Match) ومفتاح منع التكرار. 412: تغيّرت المادة.
 */
export function MaterialSensitivity({ locale, material, tag, notice, setNotice, editing, release, reload }: { locale: Locale; material: Material; tag: string | null; notice: SensitivityNotice; setNotice: (notice: SensitivityNotice) => void; editing: () => void; release: () => void; reload: () => void }) {
  const m = messages[locale], w = m.shell.material, t = w.sensitivityEditor, me = useUser(), mutation = useMutation(), editor = hasRole(me, ...sensitivityEditors);
  const state = sensitivityState(material.sensitivity), [draft, setDraft] = useState<Draft | null>(null), [confirming, setConfirming] = useState(false);
  const names = (flags: readonly SensitivityFlag[]) => flags.map(flag => m.upload[flag]).join(m.shell.listSeparator);
  const valid = !!draft && (draft.gate === "none" || (draft.gate === "some" && draft.flags.length > 0));
  const approved = (assignableStates as readonly string[]).includes(material.editorial_state);
  function start() {
    editing(); mutation.clearStatus(); setNotice("");
    setDraft(state.known ? { gate: state.flags.length ? "some" : "none", flags: [...state.flags] } : { gate: null, flags: [] });
  }
  async function save() {
    if (!draft || !valid || !tag) return;
    const sensitivity = Object.fromEntries(sensitivityFlags.map(flag => [flag, draft.gate === "some" && draft.flags.includes(flag)])) as Record<SensitivityFlag, boolean>;
    const box: { status?: number } = {};
    const ok = await mutation.run(JSON.stringify([material.id, tag, sensitivity]), async header => {
      const result = await browserApi().PATCH("/materials/{id}", { params: { path: { id: material.id }, header: { ...header, "If-Match": tag } }, body: { sensitivity } });
      box.status = result.response.status; return result;
    });
    setConfirming(false);
    if (ok) { setDraft(null); setNotice("saved"); reload(); }
    else if (box.status === 412) { setDraft(null); setNotice("stale"); mutation.clearStatus(); reload(); }
  }
  const line = state.known ? state.flags.length ? <>{names(state.flags)} — {w.sensitiveRule}</> : w.notSensitive
    : state.notStated ? <>{w.notStated} — {w.notStatedRule}</> : <>{w.sensitivityUnknown} — {w.unknownRule}</>;
  return <section className="material-sensitivity" aria-labelledby="sensitivity-title" data-testid="material-sensitivity">
    <h2 id="sensitivity-title" className="visually-hidden">{t.title}</h2>
    <p className={`sensitivity-line${!state.known ? state.notStated ? " not-stated" : " unknown" : state.flags.length ? " flagged" : ""}`} data-testid="sensitivity-line" data-state={state.known ? state.flags.length ? "flagged" : "none" : state.notStated ? "not-stated" : "unknown"}>
      <Icon name={state.known ? "shield" : "alert"} size={18} /><span><strong>{w.sensitivity}: </strong>{line}</span>
      {editor && !draft && <button type="button" className="quiet small" data-testid="edit-sensitivity" disabled={!tag} onClick={start}>{state.known ? t.change : t.state}</button>}</p>
    {notice === "saved" && !draft && <p className="caption" role="status">{t.saved}</p>}
    {notice === "stale" && !draft && <p className="notice attention" role="alert" data-testid="sensitivity-stale">{t.stale}</p>}
    {draft && <form className="card sensitivity-editor" data-testid="sensitivity-editor" onSubmit={event => { event.preventDefault(); if (valid) { mutation.clearStatus(); setConfirming(true); } }}>
      <fieldset><legend>{t.question}</legend>
        <label className="check"><input type="radio" name="sensitivity-gate" checked={draft.gate === "none"} onChange={() => setDraft({ gate: "none", flags: [] })} />{t.none}</label>
        <label className="check"><input type="radio" name="sensitivity-gate" checked={draft.gate === "some"} onChange={() => setDraft(d => ({ gate: "some", flags: d?.flags ?? [] }))} />{t.some}</label>
        {draft.gate === "some" && <div className="sensitivity-flags">{sensitivityFlags.map(flag => { const on = draft.flags.includes(flag);
          return <label key={flag} className="check"><input type="checkbox" checked={on} onChange={() => setDraft(d => d && ({ gate: "some", flags: sensitivityFlags.filter(f => f === flag ? !on : d.flags.includes(f)) }))} />{t.flags[flag]}</label>; })}</div>}
        {draft.gate === "some" && !draft.flags.length && <small className="field-hint error" role="status">{t.pickFlag}</small>}
      </fieldset>
      {mutation.status === 403 || mutation.status === 404 ? <p className="notice error" role="alert">{t.scope}</p> : mutation.status !== 0 && mutation.status !== 200 && mutation.status !== 412 && <ActionStatus status={mutation.status} locale={locale} />}
      <div className="actions"><button type="submit" disabled={!valid || mutation.busy}>{t.save}</button><button type="button" className="secondary" disabled={mutation.busy} onClick={() => { setDraft(null); mutation.clearStatus(); release(); }}>{t.cancel}</button></div>
    </form>}
    {confirming && draft && <ConfirmDialog locale={locale} testId="confirm-sensitivity" title={t.save} confirm={t.save} busy={mutation.busy} status={0} onConfirm={() => void save()} onCancel={() => setConfirming(false)}>
      <p>{draft.gate === "some" ? fill(t.effectFlags, { flags: names(draft.flags) }) : t.effectNone}</p>
      {approved && <p className="notice attention">{t.effectApproved}</p>}
    </ConfirmDialog>}
  </section>;
}
