"use client";
import { useEffect, useRef, useState } from "react";
import { browserApi } from "@/lib/browser-api";
import { messages, type Locale } from "@/lib/i18n";
import type { Material, ProductionDecision, ProductionRejectReason } from "@/lib/types";
import { cleanNote, noteMax, productionDetails, rejectReasons, type ProductionCondition, type SafeDetail, type SafeDraft } from "@/lib/production-policy";
import { useMutation } from "@/lib/use-mutation";
import { ActionStatus } from "./action-status";
import { Icon } from "./icon";

export type DecisionRefusal = { code: "production_not_allowed"; failed: ProductionCondition[] } | { code: "production_state_conflict" };
type Props = { locale: Locale; material: Material; draft: SafeDraft; decision: ProductionDecision["decision"]; onClose: () => void; onDecided: (detail: SafeDetail) => void; onRefused: (refusal: DecisionRefusal) => void };


/**
 * القرار على مسودة جاهزة (ADR 0127): الاعتماد تأكيدٌ يقول إن لا شيء يُنشر والمسار التحريري كما هو (يصير الفيديو نسخة المادة المُنتَجة، ADR 0104)؛
 * والرفض بسبب من القائمة إلزامي وملاحظة اختيارية تبقى على المسودة وحدها.
 */
export function ProductionDecisionDialog({ locale, material, draft, decision, onClose, onDecided, onRefused }: Props) {
  const m = messages[locale], p = m.production, t = p.decision, mutation = useMutation(), dialog = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState<ProductionRejectReason | null>(null), [note, setNote] = useState("");
  // الملاحظة سطر واحد بقاعدة العقد: فواصل الأسطر مسافات، ولا محارف تحكّم ولا اتجاه؛ والعدّاد يعدّ ما سيُرسل.
  const sent = cleanNote(note), length = Array.from(sent).length, approve = decision === "approve", over = length > noteMax, ready = approve || (reason !== null && !over);
  useEffect(() => { if (dialog.current && !dialog.current.open) dialog.current.showModal(); }, []);
  const close = () => { dialog.current?.close(); onClose(); };

  async function submit() {
    if (!ready) return;
    const body: ProductionDecision = approve ? { decision: "approve" } : { decision: "reject", reason: reason!, ...(sent ? { note: sent } : {}) };
    let decided: SafeDetail | undefined, error: { code?: unknown; details?: unknown } | undefined;
    const ok = await mutation.run(JSON.stringify([material.id, draft.id, body]), async header => {
      const result = await browserApi().POST("/materials/{id}/production-drafts/{production_id}/decision", { params: { path: { id: material.id, production_id: draft.id }, header }, body });
      decided = result.data as SafeDetail | undefined; error = result.error as typeof error; return result;
    });
    if (ok && decided) { onDecided(decided); close(); return; }
    if (error?.code === "production_state_conflict") { onRefused({ code: "production_state_conflict" }); close(); return; }
    if (error?.code === "production_not_allowed") { onRefused({ code: "production_not_allowed", failed: productionDetails(error.details).failed }); close(); }
  }

  return <dialog ref={dialog} className="modal render-dialog production-dialog decision" aria-labelledby="production-decision-title" data-testid="production-decision-dialog" onCancel={e => { e.preventDefault(); close(); }}>
    <form noValidate onSubmit={e => { e.preventDefault(); void submit(); }}>
      <header className="render-head">
        <span className="sheet-handle" aria-hidden="true" />
        <div><h2 id="production-decision-title">{approve ? t.approveTitle : t.rejectTitle}</h2><p className="muted">{p.templates[draft.template]}</p></div>
        <button type="button" className="icon-button sheet-close" aria-label={t.close} onClick={close}><Icon name="x" /></button>
      </header>
      <div className="render-body">
        <div className="render-fields">
          {approve ? <p className="render-note"><Icon name="check" size={18} /><span>{t.approveText}</span></p> : <>
            <fieldset className="production-reasons"><legend>{t.reasonLegend}</legend>
              <div className="label-options">{rejectReasons.map(value => <label key={value} className={`label-option${reason === value ? " selected" : ""}`}>
                <input type="radio" name="production-reason" value={value} required checked={reason === value} onChange={() => { mutation.clearStatus(); setReason(value); }} />{p.rejectReasons[value]}</label>)}</div>
            </fieldset>
            <div className="production-note">
              <label htmlFor="production-note">{t.note}</label>
              <p id="production-note-hint" className="field-hint">{t.noteHint}</p>
              <textarea id="production-note" rows={3} dir="auto" value={note} aria-invalid={over} aria-describedby="production-note-hint production-note-count" onChange={e => { mutation.clearStatus(); setNote(e.target.value); }} />
              <span id="production-note-count" className={`line-count${over ? " over" : ""}`} dir="ltr">{t.noteCount.replace("{count}", String(length))}</span>
            </div>
          </>}
        </div>
      </div>
      {mutation.status !== 0 && mutation.status !== 200 && <ActionStatus status={mutation.status} locale={locale} />}
      <footer className="render-foot">
        <p className="muted">{m.production.rule}</p>
        <button type="button" className="secondary" disabled={mutation.busy} onClick={close}>{t.cancel}</button>
        <button type="submit" className={approve ? undefined : "danger"} disabled={!ready || mutation.busy}>{approve ? t.approveSubmit : t.rejectSubmit}</button>
      </footer>
    </form>
  </dialog>;
}
