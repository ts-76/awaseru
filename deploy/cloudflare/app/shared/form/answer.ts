import { z } from "zod";
import type { AnswerValues, Field, FormDefinition } from "./schema";
import { primaryFieldId } from "./validate";
import { evaluateVisibility, hasValue, renderOrder } from "./visibility";
import { boundFieldId } from "./catalog";
import { NUMBER_LIMIT } from "./limits";

const japanese = z.locales.ja().localeError;
const name = (field: Field) => `「${field.label}」`;
// Control characters are matched on purpose: they are rejected in text answers.
// oxlint-disable-next-line no-control-regex
const SINGLE_LINE_CONTROL = /[\u0000-\u001f\u007f]/;
// oxlint-disable-next-line no-control-regex
const MULTI_LINE_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const LONE_SURROGATE = /\p{Cs}/u;

type Enum = [string, ...string[]];

/** Message for a required field left unanswered. */
export function requiredMessage(field: Field): string {
  switch (field.type) {
    case "perSlot.choice":
      return `${name(field)}はすべての候補に回答してください。`;
    case "boolean":
      return `${name(field)}にチェックしてください。`;
    case "text":
    case "number":
      return `${name(field)}を入力してください。`;
    default:
      return `${name(field)}を選んでください。`;
  }
}
const optionValues = (field: { options: { value: string }[] }) =>
  field.options.map((o) => o.value) as Enum;

/** Fields whose input element or one of its ancestors carries `visible`. */
export function conditionalFieldIds(form: FormDefinition): Set<string> {
  const conditional = new Set<string>();
  const inherited = new Map<string, boolean>();
  for (const node of renderOrder(form)) {
    const element = form.ui.elements[node.id]!;
    const c =
      Boolean(element.visible) || (node.parent !== null && inherited.get(node.parent) === true);
    inherited.set(node.id, c);
    const fieldId = boundFieldId(element);
    if (fieldId !== undefined && c) conditional.add(fieldId);
  }
  return conditional;
}

/** Value schema of one field (types, options and limits; not `required`). */
export function fieldValueSchema(field: Field, slotIds: readonly string[]): z.ZodType {
  const n = name(field);
  const or = (message: string) => (iss: { input?: unknown }) =>
    iss.input === undefined || iss.input === null ? requiredMessage(field) : message;
  switch (field.type) {
    case "perSlot.choice": {
      const values = optionValues(field);
      const slot = z.enum(values, {
        error: or(`${n}は ${values.join("・")} から選んでください。`),
      });
      return z.strictObject(Object.fromEntries(slotIds.map((id) => [id, slot])), {
        error: (iss) =>
          iss.code === "unrecognized_keys"
            ? `${n}に存在しない候補（${iss.keys.join("・")}）があります。候補が変わった可能性があるため、再読み込みしてください。`
            : iss.code === "invalid_type"
              ? or(`${n}は候補IDごとの選択にしてください。`)(iss)
              : undefined,
      });
    }
    case "singleChoice": {
      const values = optionValues(field);
      return z.enum(values, { error: or(`${n}は ${values.join("・")} から選んでください。`) });
    }
    case "multiChoice": {
      const values = optionValues(field);
      const min = field.minSelected ?? 1,
        max = field.maxSelected ?? values.length;
      return z
        .array(
          z.enum(values, { error: () => `${n}は ${values.join("・")} から選んでください。` }),
          {
            error: or(`${n}は選択肢の配列にしてください。`),
          },
        )
        .max(values.length, `${n}の選択が多すぎます。`)
        .refine((v) => new Set(v).size === v.length, `${n}で同じ選択肢が重複しています。`)
        .refine(
          (v) => v.length === 0 || (v.length >= min && v.length <= max),
          min === max ? `${n}は${min}個選んでください。` : `${n}は${min}〜${max}個選んでください。`,
        );
    }
    case "text":
      return z
        .string({ error: or(`${n}は文字列にしてください。`) })
        .trim()
        .max(field.maxLength, `${n}は${field.maxLength}字以内にしてください。`)
        .refine(
          (v) => !(field.multiline ? MULTI_LINE_CONTROL : SINGLE_LINE_CONTROL).test(v),
          field.multiline ? `${n}に制御文字は使えません。` : `${n}に改行や制御文字は使えません。`,
        )
        .refine((v) => !LONE_SURROGATE.test(v), `${n}に不正な文字が含まれています。`);
    case "number": {
      const min = field.min ?? -NUMBER_LIMIT,
        max = field.max ?? NUMBER_LIMIT;
      const range = `${n}は${min}〜${max}の整数にしてください。`;
      return z
        .number({ error: or(range) })
        .int(range)
        .min(min, range)
        .max(max, range);
    }
    case "boolean":
      return z.boolean({ error: or(`${n}は true か false にしてください。`) });
  }
}

/**
 * Zod schema of `values` for the given definition and current slot IDs (built
 * from data, never with eval). The primary field must answer every slot.
 * Required fields that are always shown are required here; required fields
 * behind a condition are optional here and checked by `normalizeAnswer`.
 * Unanswered optional fields may be omitted or null.
 */
export function answerSchema(form: FormDefinition, slotIds: readonly string[]) {
  const conditional = conditionalFieldIds(form);
  const shape = Object.fromEntries(
    Object.entries(form.fields).map(([id, field]) => {
      const schema = fieldValueSchema(field, slotIds);
      const describe = (s: z.ZodType) =>
        s.describe(field.label + (field.help ? `：${field.help}` : ""));
      if (field.type === "perSlot.choice" || (field.required && !conditional.has(id)))
        return [id, describe(schema)];
      return [id, describe(schema.nullable().optional())];
    }),
  );
  return z.strictObject(shape, {
    error: (iss) =>
      iss.code === "unrecognized_keys"
        ? `定義にない項目です: ${iss.keys.join("・")}`
        : iss.code === "invalid_type"
          ? "回答（values）は項目IDごとのオブジェクトにしてください。"
          : undefined,
  });
}

/** JSON Schema of `values` for MCP tool descriptions. */
export function answerJsonSchema(form: FormDefinition, slotIds: readonly string[]) {
  return z.toJSONSchema(answerSchema(form, slotIds), { io: "input", unrepresentable: "any" });
}

export type NormalizeResult = { ok: true; values: AnswerValues } | { ok: false; errors: string[] };

/**
 * Validates `values` against the definition (R19): types and options, every
 * slot answered on the primary field, no unknown fields, trimmed text (empty
 * means unanswered), required fields among the shown ones (a required boolean
 * must be checked). Values of hidden fields are dropped, never stored or
 * checked. Returns the values to store, in the definition's order.
 */
export function normalizeAnswer(
  form: FormDefinition,
  slotIds: readonly string[],
  input: unknown,
): NormalizeResult {
  // Hidden fields are dropped before type checks, so a stale value left in a
  // hidden input never blocks the answer. Keys not in the definition stay and
  // are rejected by the strict schema.
  let visible = input;
  if (input !== null && typeof input === "object" && !Array.isArray(input)) {
    const shown = evaluateVisibility(form, input, slotIds).fields;
    visible = Object.fromEntries(
      Object.entries(input).filter(([id]) => shown.get(id) ?? !Object.hasOwn(form.fields, id)),
    );
  }
  const parsed = answerSchema(form, slotIds).safeParse(visible, { error: japanese });
  if (!parsed.success)
    return { ok: false, errors: [...new Set(parsed.error.issues.map((i) => i.message))] };
  const data = parsed.data as Record<string, unknown>;
  const answered = new Map<string, unknown>();
  for (const [id, field] of Object.entries(form.fields)) {
    const value = Object.hasOwn(data, id) ? data[id] : undefined;
    if (hasValue(field, value, slotIds)) answered.set(id, value);
  }
  const visibility = evaluateVisibility(form, Object.fromEntries(answered), slotIds);
  const errors: string[] = [];
  const values: AnswerValues = {};
  for (const [id, field] of Object.entries(form.fields)) {
    if (!visibility.fields.get(id)) continue;
    const value = answered.get(id);
    if (field.required && (value === undefined || (field.type === "boolean" && value !== true))) {
      errors.push(requiredMessage(field));
      continue;
    }
    if (value !== undefined) values[id] = value as AnswerValues[string];
  }
  return errors.length ? { ok: false, errors } : { ok: true, values };
}

/**
 * Reads the legacy `answers` array as the primary field's values, in the
 * current slot order. The result still has to pass `normalizeAnswer`.
 */
export function legacyAnswersToValues(
  form: FormDefinition,
  slotIds: readonly string[],
  answers: unknown,
): NormalizeResult {
  if (!Array.isArray(answers) || answers.length !== slotIds.length)
    return { ok: false, errors: ["すべての候補に回答してください。"] };
  const primary = primaryFieldId(form);
  return {
    ok: true,
    values: { [primary]: Object.fromEntries(slotIds.map((id, i) => [id, answers[i] as string])) },
  };
}
