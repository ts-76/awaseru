import {
  computeAll,
  computedErrors,
  normalizeAnswer,
  primaryFieldId,
  type AnswerValues,
  type Field,
  type FormDefinition,
  type NormalizeResult,
  type PerSlotChoiceField,
} from "../shared/form";

/**
 * What the answer form holds while the respondent types, keyed by field ID.
 * The primary field holds `{ slotId: optionValue }`; numbers are kept as typed
 * (a string) so a half-typed "-" is not lost; an untouched optional checkbox is
 * absent (unanswered), not false. Values of fields hidden by a condition stay
 * here so showing the field again restores them, but they are never sent (R19).
 */
export type Draft = Record<string, unknown>;

const own = (record: unknown, key: string): unknown =>
  record !== null &&
  typeof record === "object" &&
  !Array.isArray(record) &&
  Object.hasOwn(record, key)
    ? (record as Record<string, unknown>)[key]
    : undefined;

/** The primary field's answers per slot ID (only answered slots). */
export function primaryAnswers(form: FormDefinition, draft: Draft): Record<string, string> {
  const value = own(draft, primaryFieldId(form));
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== "",
    ),
  );
}

/** The primary answers aligned with `slotIds` (`""` for an unanswered slot). */
export function primaryList(form: FormDefinition, slotIds: readonly string[], draft: Draft) {
  const answers = primaryAnswers(form, draft);
  return slotIds.map((id) => (Object.hasOwn(answers, id) ? answers[id]! : ""));
}

/** Writes positional primary answers (e.g. from the calendar picker) back by slot ID. */
export function withPrimaryList(
  form: FormDefinition,
  slotIds: readonly string[],
  draft: Draft,
  list: readonly string[],
): Draft {
  return {
    ...draft,
    [primaryFieldId(form)]: Object.fromEntries(
      slotIds.flatMap((id, i) => (list[i] ? [[id, list[i]]] : [])),
    ),
  };
}

/**
 * Keeps the draft for the current slots after a reload or a 409: answers on
 * slots that still exist stay, answers on deleted slots are dropped, and new
 * slots start unanswered. Other fields are kept as typed.
 */
export function reconcileDraft(
  form: FormDefinition,
  slotIds: readonly string[],
  draft: Draft,
): Draft {
  const answers = primaryAnswers(form, draft);
  return {
    ...draft,
    [primaryFieldId(form)]: Object.fromEntries(
      slotIds.flatMap((id) => (Object.hasOwn(answers, id) ? [[id, answers[id]!]] : [])),
    ),
  };
}

/** Draft of a saved answer (numbers back to text for the input). */
export function draftFromValues(form: FormDefinition, values: AnswerValues): Draft {
  const draft: Draft = {};
  for (const [id, field] of Object.entries(form.fields)) {
    const value = own(values, id);
    if (value === undefined || value === null) continue;
    draft[id] = field.type === "number" && typeof value === "number" ? String(value) : value;
  }
  return draft;
}

const INTEGER = /^-?\d+$/;
/** Converts one draft value to what the API receives; undefined means unanswered. */
function sendable(field: Field, value: unknown): unknown {
  switch (field.type) {
    case "perSlot.choice":
      return value;
    case "singleChoice":
      return typeof value === "string" && value !== "" ? value : undefined;
    case "multiChoice":
      return Array.isArray(value) && value.length ? value : undefined;
    case "text":
      return typeof value === "string" && value.trim() !== "" ? value : undefined;
    case "number": {
      if (typeof value === "number") return value;
      if (typeof value !== "string" || value.trim() === "") return undefined;
      const text = value.trim().normalize("NFKC");
      // Not an integer: kept as text so the shared check reports it instead of dropping it.
      return INTEGER.test(text) ? Number(text) : text;
    }
    case "boolean":
      return typeof value === "boolean" ? value : undefined;
  }
}

/** The draft as `values` (unanswered fields omitted); not yet checked. */
export function draftValues(form: FormDefinition, draft: Draft): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [id, field] of Object.entries(form.fields)) {
    const value = field.type === "perSlot.choice" ? primaryAnswers(form, draft) : own(draft, id);
    const converted = sendable(field, value);
    if (converted !== undefined) out[id] = converted;
  }
  return out;
}

/**
 * The current draft is checked with the same normalization and arithmetic
 * rules as submission (R19, R23). On success only the raw answer values
 * are sent to the server, which checks them again.
 */
export function checkDraft(
  form: FormDefinition,
  slotIds: readonly string[],
  draft: Draft,
): NormalizeResult {
  const checked = normalizeAnswer(form, slotIds, draftValues(form, draft));
  if (!checked.ok || form.version === 1) return checked;
  const errors = computedErrors(form, computeAll(form, slotIds, checked.values));
  return errors.length ? { ok: false, errors } : checked;
}

/** Fields only the organizer and the respondent may read (R20). */
export function organizerFieldIds(form: FormDefinition): string[] {
  return Object.entries(form.fields)
    .filter(([, f]) => f.visibility === "organizer")
    .map(([id]) => id);
}

/** The draft without organizer-only fields, for anything outside the respondent's own screen. */
export function publicDraft(form: FormDefinition, draft: Draft): Draft {
  const out: Draft = {};
  for (const [id, field] of Object.entries(form.fields))
    if (field.visibility === "public" && Object.hasOwn(draft, id)) out[id] = draft[id];
  return out;
}

export function primaryField(form: FormDefinition): PerSlotChoiceField {
  return form.fields[primaryFieldId(form)] as PerSlotChoiceField;
}

const MARKS = new Map([
  ["yes", "○"],
  ["maybe", "△"],
  ["no", "×"],
]);
/**
 * Whether the primary field can use the ○△× calendar picker: its options are
 * the standard marks and its component is the button one. Other labels and
 * choices (e.g. a 1–5 scale) use the per-slot list.
 */
export function usesMarkPicker(form: FormDefinition): boolean {
  const field = primaryField(form);
  const elementType = Object.values(form.ui.elements).find(
    (e) =>
      (e.type === "SlotChoiceButtons" || e.type === "SlotChoiceSelect") &&
      (e.props as { value?: { $bindState?: string } }).value?.$bindState ===
        `/${primaryFieldId(form)}`,
  )?.type;
  return (
    elementType === "SlotChoiceButtons" &&
    field.options.every((o) => MARKS.get(o.value) === o.label)
  );
}
