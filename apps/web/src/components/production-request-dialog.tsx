"use client";
import { useEffect, useRef, useState } from "react";
import { browserApi } from "@/lib/browser-api";
import { messages, type Locale } from "@/lib/i18n";
import type { Material } from "@/lib/types";
import { draftRequest, durationBounds, flagged, formSeconds, initialForm, productionDetails, productionTemplates, switchTemplate, type DraftForm, type ProductionCondition, type SafeDraft } from "@/lib/production-policy";
import { useMutation } from "@/lib/use-mutation";
import { ActionStatus } from "./action-status";
import { Icon } from "./icon";
import { fill } from "./render-dialog";

export type ProductionRefusal = { code: "production_not_allowed"; failed: ProductionCondition[] } | { code: "production_limit_reached" };
type Props = { locale: Locale; material: Material; from?: SafeDraft; onClose: () => void; onCreated: (draft: SafeDraft) => void; onRefused: (refusal: ProductionRefusal) => void };

/**
 * «أنتج مسودة» و«أعد الإنتاج» (ADR 0127): القالب والمدة المستهدفة وحدهما، بحدّي القالب. لا قص ولا ترتيب ولا اختيار مقاطع («لا محرر»): التجميع
 * بقواعد ثابتة من الأصل. إعادة الإنتاج تُفتح بقالب المسودة ومدتها وترسل معرّفها (`regenerate_of`).
 */
export function ProductionRequestDialog({ locale, material, from, onClose, onCreated, onRefused }: Props) {
  const m = messages[locale], p = m.production, t = p.dialog, mutation = useMutation(), dialog = useRef<HTMLDialogElement>(null);
  const [form, setForm] = useState<DraftForm>(() => initialForm(from));
  const bounds = durationBounds[form.template], seconds = formSeconds(form), invalid = form.seconds.trim() !== "" && seconds === null;
  useEffect(() => { if (dialog.current && !dialog.current.open) dialog.current.showModal(); }, []);
  const close = () => { dialog.current?.close(); onClose(); };
  const update = (next: DraftForm) => { mutation.clearStatus(); setForm(next); };

  async function submit() {
    const body = draftRequest(form, from?.id);
    if (!body) return;
    let created: SafeDraft | undefined, error: { code?: unknown; details?: unknown } | undefined;
    const ok = await mutation.run(JSON.stringify([material.id, body]), async header => {
      const result = await browserApi().POST("/materials/{id}/production-drafts", { params: { path: { id: material.id }, header }, body });
      created = result.data as SafeDraft | undefined; error = result.error as typeof error; return result;
    });
    if (ok && created) { onCreated(created); close(); return; }
    if (error?.code === "production_not_allowed") { onRefused({ code: "production_not_allowed", failed: productionDetails(error.details).failed }); close(); return; }
    if (error?.code === "production_limit_reached") { onRefused({ code: "production_limit_reached" }); close(); }
  }

  const range = { min: String(bounds.min), max: String(bounds.max) };
  return <dialog ref={dialog} className="modal render-dialog production-dialog" aria-labelledby="production-request-title" aria-describedby="production-request-subtitle" data-testid="production-request-dialog" onCancel={e => { e.preventDefault(); close(); }}>
    <form noValidate onSubmit={e => { e.preventDefault(); void submit(); }}>
      <header className="render-head">
        <span className="sheet-handle" aria-hidden="true" />
        <div><h2 id="production-request-title">{from ? t.regenerateTitle : t.title}</h2>
          <p id="production-request-subtitle" className="muted">{fill(t.subtitle, { title: material.title })}</p></div>
        <button type="button" className="icon-button sheet-close" aria-label={t.close} onClick={close}><Icon name="x" /></button>
      </header>
      <div className="render-body">
        <div className="render-fields">
          <fieldset className="render-templates"><legend>{t.templateLegend}</legend>
            <div className="template-options">{productionTemplates.map(template => <label key={template} className={`template-option${form.template === template ? " selected" : ""}`}>
              <input className="visually-hidden" type="radio" name="production-template" value={template} checked={form.template === template} onChange={() => update(switchTemplate(form, template))} />
              <span className={`aspect-shape ${template === "vertical_story" ? "vertical" : "horizontal"}`} aria-hidden="true" />
              <span className="template-text"><strong>{p.templates[template]}</strong><small>{p.templates[`${template}Caption`]}</small></span></label>)}</div>
            {form.template === "vertical_story" && <p className="field-hint" data-testid="vertical-help">{p.verticalHelp}</p>}
          </fieldset>
          <div className="production-duration">
            <label htmlFor="production-seconds">{fill(t.duration, range)}</label>
            <p id="production-seconds-hint" className="field-hint">{t.durationHint}</p>
            <input id="production-seconds" type="number" inputMode="numeric" dir="ltr" min={bounds.min} max={bounds.max} step={1} value={form.seconds} aria-invalid={invalid}
              aria-describedby={`production-seconds-hint${invalid ? " production-seconds-error" : ""}`} onChange={e => update({ ...form, seconds: e.target.value })} />
            {invalid && <p id="production-seconds-error" className="field-error"><Icon name="alert" size={16} /><span>{fill(t.durationError, range)}</span></p>}
          </div>
          <p className="render-note"><Icon name="alert" size={18} /><span>{t.note}{flagged(material) && <> {t.sensitive}</>}</span></p>
        </div>
      </div>
      {mutation.status !== 0 && mutation.status !== 200 && <ActionStatus status={mutation.status} locale={locale} />}
      <footer className="render-foot">
        <p className="muted">{t.footer}</p>
        <button type="button" className="secondary" disabled={mutation.busy} onClick={close}>{t.cancel}</button>
        <button type="submit" disabled={seconds === null || mutation.busy}>{t.submit}</button>
      </footer>
    </form>
  </dialog>;
}
