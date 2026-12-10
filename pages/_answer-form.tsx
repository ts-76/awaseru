import { useId, type ReactNode } from "react";
import {
  boundFieldId,
  computeAll,
  computedErrorCause,
  displayedComputedId,
  evaluateVisibility,
  formatComputedValue,
  optionPrice,
  type ComputedOutcome,
  hasValue,
  primaryFieldId,
  type Element,
  type Field,
  type FormDefinition,
} from "../shared/form";
import { AnswerPicker } from "./_answer-picker";
import { dayLabel } from "./_candidate-picker";
import { dateLabel } from "./_ui";
import {
  draftValues,
  primaryAnswers,
  primaryField,
  primaryList,
  usesMarkPicker,
  withPrimaryList,
  type Draft,
} from "./_answer-draft";

export type SlotView = { id: string; start: string; end?: string };
type Update = (update: (draft: Draft) => Draft) => void;

/**
 * Renders a validated answer form definition (R17) as inputs bound to `draft`.
 * The participant page uses it for answering and editing; the create page can
 * reuse it as the preview. Only catalog components are drawn, every text is a
 * React text node, and elements hidden by `visible` are not rendered (their
 * draft values stay but are not sent).
 */
export function AnswerFields({
  form,
  slots,
  draft,
  onChange,
  showMissing,
  disabled = false,
}: {
  form: FormDefinition;
  slots: SlotView[];
  draft: Draft;
  /** Receives an updater so rapid taps each build on the latest draft. */
  onChange: Update;
  showMissing: boolean;
  disabled?: boolean;
}) {
  const prefix = useId();
  const slotIds = slots.map((s) => s.id);
  const values = draftValues(form, draft);
  const shown = evaluateVisibility(form, values, slotIds).elements;
  // Same calculation as the server (R23), live from what is typed.
  const computed = computeAll(form, slotIds, values);
  const missing = (id: string, field: Field) =>
    showMissing &&
    field.required &&
    (!hasValue(field, values[id], slotIds) || (field.type === "boolean" && values[id] !== true));
  const setField = (id: string, value: unknown) =>
    onChange((d) => {
      const next = { ...d };
      if (value === undefined) delete next[id];
      else next[id] = value;
      return next;
    });

  function render(elementId: string): ReactNode {
    const element = form.ui.elements[elementId];
    if (!element || !shown.get(elementId)) return null;
    const kids = () => (element.children ?? []).map((id) => render(id));
    switch (element.type) {
      case "Stack":
        return (
          <div className="form-stack" key={elementId}>
            {kids()}
          </div>
        );
      case "Section":
        return (
          <section className="form-section" key={elementId}>
            <h3>{element.props.title}</h3>
            {element.props.description && (
              <p className="form-section-description">{element.props.description}</p>
            )}
            {kids()}
          </section>
        );
      case "Text":
        return (
          <p className="form-text" key={elementId}>
            {element.props.content}
          </p>
        );
      case "ComputedValue": {
        const computedId = displayedComputedId(element);
        return (
          <ComputedOutput
            key={elementId}
            label={element.props.label}
            unit={element.props.unit}
            outcome={computedId === undefined ? undefined : computed.get(computedId)}
          />
        );
      }
      default: {
        const fieldId = boundFieldId(element);
        const field = fieldId === undefined ? undefined : form.fields[fieldId];
        if (fieldId === undefined || !field) return null;
        return (
          <FieldInput
            key={elementId}
            id={`${prefix}-${elementId}`}
            element={element}
            fieldId={fieldId}
            field={field}
            form={form}
            slots={slots}
            draft={draft}
            onChange={onChange}
            setField={setField}
            missing={missing(fieldId, field)}
            showMissing={showMissing}
            disabled={disabled}
          />
        );
      }
    }
  }
  return <div className="answer-fields">{render(form.ui.root)}</div>;
}

/**
 * A computed value on the respondent's own screen: the rounded result, "not
 * yet computed" while an optional input is blank, or the error with its cause
 * (the respondent may read every result of their own answer).
 */
export function ComputedOutput({
  label,
  unit,
  outcome,
}: {
  label: string;
  unit?: string;
  outcome: ComputedOutcome | undefined;
}) {
  if (!outcome) return null;
  return (
    <div className="computed-value" data-status={outcome.status}>
      <span className="computed-label">{label}</span>
      <output aria-live="polite">
        {outcome.status === "ok" ? (
          <>
            <strong>{formatComputedValue(outcome.value)}</strong>
            {unit && <span className="field-unit">{unit}</span>}
          </>
        ) : outcome.status === "error" ? (
          <span className="computed-error">
            計算できません（{computedErrorCause(outcome.cause)}）
          </span>
        ) : (
          <span className="computed-pending">入力すると計算します</span>
        )}
      </output>
    </div>
  );
}

/** Option label with its price when the field has a price table (labels are public). */
function optionText(
  form: FormDefinition,
  fieldId: string,
  option: { value: string; label: string },
) {
  const price = optionPrice(form, fieldId, option.value);
  return price === undefined
    ? option.label
    : `${option.label}（${price.toLocaleString("ja-JP")}円）`;
}

function FieldLabel({ field }: { field: Field }) {
  return (
    <>
      {field.label}
      {field.visibility === "organizer" && <span className="scope-badge">主催者のみ</span>}
    </>
  );
}
function MissingLabel({ show }: { show: boolean }) {
  return show ? <span className="missing-label">未回答</span> : null;
}

function FieldInput({
  id,
  element,
  fieldId,
  field,
  form,
  slots,
  draft,
  onChange,
  setField,
  missing,
  showMissing,
  disabled,
}: {
  id: string;
  element: Element;
  fieldId: string;
  field: Field;
  form: FormDefinition;
  slots: SlotView[];
  draft: Draft;
  onChange: Update;
  setField: (id: string, value: unknown) => void;
  missing: boolean;
  showMissing: boolean;
  disabled: boolean;
}) {
  const raw = Object.hasOwn(draft, fieldId) ? draft[fieldId] : undefined;
  const helpId = field.help ? `${id}-help` : undefined;
  const help = field.help ? (
    <p className="field-help" id={helpId}>
      {field.help}
    </p>
  ) : null;
  const placeholder = (element.props as { placeholder?: string }).placeholder;
  const flag = missing || undefined;
  switch (field.type) {
    case "perSlot.choice":
      return (
        <SlotChoices
          form={form}
          slots={slots}
          draft={draft}
          onChange={onChange}
          showMissing={showMissing}
          select={element.type === "SlotChoiceSelect"}
          disabled={disabled}
        />
      );
    case "singleChoice": {
      const value = typeof raw === "string" ? raw : "";
      if (element.type === "Select")
        return (
          <label className="field" data-missing={flag}>
            <span>
              <FieldLabel field={field} />
              <MissingLabel show={missing} />
            </span>
            <select
              value={value}
              required={field.required}
              disabled={disabled}
              aria-describedby={helpId}
              onChange={(e) => setField(fieldId, e.target.value || undefined)}
            >
              <option value="">選んでください</option>
              {field.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {optionText(form, fieldId, o)}
                </option>
              ))}
            </select>
            {help}
          </label>
        );
      if (element.type === "ChoiceButtons")
        return (
          <fieldset className="form-field" data-missing={flag} aria-describedby={helpId}>
            <legend>
              <FieldLabel field={field} />
              <MissingLabel show={missing} />
            </legend>
            {help}
            <div className="choices text-choices" role="group">
              {field.options.map((o) => (
                <button
                  type="button"
                  key={o.value}
                  disabled={disabled}
                  aria-pressed={value === o.value}
                  className={value === o.value ? "chosen" : ""}
                  onClick={() =>
                    // Pressing the chosen option again clears an optional answer.
                    setField(fieldId, value === o.value && !field.required ? undefined : o.value)
                  }
                >
                  {optionText(form, fieldId, o)}
                </button>
              ))}
            </div>
          </fieldset>
        );
      return (
        <fieldset className="form-field" data-missing={flag} aria-describedby={helpId}>
          <legend>
            <FieldLabel field={field} />
            <MissingLabel show={missing} />
          </legend>
          {help}
          <div className="option-list">
            {field.options.map((o) => (
              <label key={o.value} className="option">
                <input
                  type="radio"
                  name={id}
                  value={o.value}
                  required={field.required}
                  disabled={disabled}
                  checked={value === o.value}
                  onChange={() => setField(fieldId, o.value)}
                />
                {optionText(form, fieldId, o)}
              </label>
            ))}
          </div>
        </fieldset>
      );
    }
    case "multiChoice": {
      const value = Array.isArray(raw) ? (raw as string[]) : [];
      const min = field.minSelected,
        max = field.maxSelected;
      return (
        <fieldset className="form-field" data-missing={flag} aria-describedby={helpId}>
          <legend>
            <FieldLabel field={field} />
            {(min !== undefined || max !== undefined) && (
              <span className="field-unit">
                {min === max ? `${min}個` : `${min ?? 1}〜${max ?? field.options.length}個`}
              </span>
            )}
            <MissingLabel show={missing} />
          </legend>
          {help}
          <div className="option-list">
            {field.options.map((o) => (
              <label key={o.value} className="option">
                <input
                  type="checkbox"
                  value={o.value}
                  disabled={disabled}
                  checked={value.includes(o.value)}
                  onChange={(e) =>
                    onChange((d) => {
                      const current = Array.isArray(d[fieldId]) ? (d[fieldId] as string[]) : [];
                      const next = e.target.checked
                        ? field.options
                            .map((x) => x.value)
                            .filter((v) => v === o.value || current.includes(v))
                        : current.filter((v) => v !== o.value);
                      const out = { ...d };
                      if (next.length) out[fieldId] = next;
                      else delete out[fieldId];
                      return out;
                    })
                  }
                />
                {optionText(form, fieldId, o)}
              </label>
            ))}
          </div>
        </fieldset>
      );
    }
    case "text": {
      const value = typeof raw === "string" ? raw : "";
      const common = {
        value,
        maxLength: field.maxLength,
        required: field.required,
        disabled,
        placeholder,
        "aria-describedby": helpId,
      };
      return (
        <label className="field" data-missing={flag}>
          <span>
            <FieldLabel field={field} />
            <MissingLabel show={missing} />
          </span>
          {field.multiline ? (
            <textarea {...common} rows={3} onChange={(e) => setField(fieldId, e.target.value)} />
          ) : (
            <input {...common} onChange={(e) => setField(fieldId, e.target.value)} />
          )}
          {help}
        </label>
      );
    }
    case "number": {
      const value = typeof raw === "string" ? raw : typeof raw === "number" ? String(raw) : "";
      return (
        <label className="field" data-missing={flag}>
          <span>
            <FieldLabel field={field} />
            <MissingLabel show={missing} />
          </span>
          <span className="number-input">
            <input
              type="number"
              inputMode="numeric"
              step={1}
              min={field.min}
              max={field.max}
              value={value}
              required={field.required}
              disabled={disabled}
              placeholder={placeholder}
              aria-describedby={helpId}
              onChange={(e) => setField(fieldId, e.target.value)}
            />
            {field.unit && <span className="field-unit">{field.unit}</span>}
          </span>
          {help}
        </label>
      );
    }
    case "boolean":
      return (
        <div className="form-field" data-missing={flag}>
          <label className="option">
            <input
              type="checkbox"
              required={field.required}
              disabled={disabled}
              checked={raw === true}
              aria-describedby={helpId}
              onChange={(e) => setField(fieldId, e.target.checked)}
            />
            <span>
              <FieldLabel field={field} />
              <MissingLabel show={missing} />
            </span>
          </label>
          {help}
        </div>
      );
  }
}

function SlotChoices({
  form,
  slots,
  draft,
  onChange,
  showMissing,
  select,
  disabled,
}: {
  form: FormDefinition;
  slots: SlotView[];
  draft: Draft;
  onChange: Update;
  showMissing: boolean;
  select: boolean;
  disabled: boolean;
}) {
  const field = primaryField(form);
  const fieldId = primaryFieldId(form);
  const slotIds = slots.map((s) => s.id);
  if (usesMarkPicker(form))
    return (
      <AnswerPicker
        choices={field.options.map((o) => o.value as "yes" | "maybe" | "no")}
        slots={slots.map((s) => s.start)}
        slotEnds={slots.every((s) => s.end) ? slots.map((s) => s.end!) : undefined}
        answers={primaryList(form, slotIds, draft)}
        onChange={(update) =>
          onChange((d) => withPrimaryList(form, slotIds, d, update(primaryList(form, slotIds, d))))
        }
        showMissing={showMissing}
      />
    );
  const answers = primaryAnswers(form, draft);
  const answered = slotIds.filter((id) => Object.hasOwn(answers, id)).length;
  const set = (slotId: string, value: string) =>
    onChange((d) => {
      const current = primaryAnswers(form, d);
      const next = { ...current };
      if (value) next[slotId] = value;
      else delete next[slotId];
      return { ...d, [fieldId]: next };
    });
  return (
    <fieldset className="answer-options">
      <legend>
        {field.label} <span className="field-unit">日本時間</span>
      </legend>
      {field.help && <p className="field-help">{field.help}</p>}
      <div className="answer-list">
        {slots.map((s, i) => {
          const day = s.start.slice(0, 10);
          const label = dateLabel(s.start, s.end);
          const value = Object.hasOwn(answers, s.id) ? answers[s.id]! : "";
          const missing = showMissing && !value;
          return (
            <div key={s.id}>
              {(i === 0 || slots[i - 1]!.start.slice(0, 10) !== day) && (
                <h3 className="answer-list-date">{dayLabel(day)}</h3>
              )}
              <div
                className="answer-option-row custom-choice-row"
                data-missing={missing || undefined}
              >
                <span>
                  {s.start.slice(11, 16)}
                  {s.end && "–" + s.end.slice(11, 16)}
                  {missing && <span className="missing-label">未回答</span>}
                </span>
                {select ? (
                  <select
                    aria-label={`${label} ${field.label}`}
                    value={value}
                    disabled={disabled}
                    onChange={(e) => set(s.id, e.target.value)}
                  >
                    <option value="">未回答</option>
                    {field.options.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="choices text-choices" role="group" aria-label={label}>
                    {field.options.map((o) => (
                      <button
                        type="button"
                        key={o.value}
                        disabled={disabled}
                        aria-label={`${label} ${o.label}`}
                        aria-pressed={value === o.value}
                        className={value === o.value ? "chosen" : ""}
                        onClick={() => set(s.id, o.value)}
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <div className="answer-progress">
        <span role="status">
          回答済み <strong>{answered}</strong> / {slots.length}
        </span>
      </div>
    </fieldset>
  );
}
