import { fieldValueSchema } from "./answer";
import type { AnswerValues, FormDefinition } from "./schema";
import { primaryFieldId } from "./validate";
import { evaluateVisibility, hasValue, ownValue } from "./visibility";

/** Slot IDs of a poll whose `slot_ids` is NULL: the creation positions `s0…s{n-1}`. */
export function legacySlotIds(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `s${i}`);
}

/** Current slot IDs from the stored `slot_ids` (NULL → positions). */
export function resolveSlotIds(storedSlotIds: string | null, slotCount: number): string[] {
  return storedSlotIds === null
    ? legacySlotIds(slotCount)
    : (JSON.parse(storedSlotIds) as string[]);
}

/** Stored form of `responses.answers` for new and edited answers. */
export function encodeAnswer(values: AnswerValues): string {
  return JSON.stringify({ v: 2, values });
}

/**
 * Raw values of a stored answer. v2 rows hold `{"v":2,"values":…}`; legacy rows
 * hold the position array, read as `{ s{i}: a[i] }` on the primary field (slot
 * IDs are the creation positions). Rows are never rewritten here.
 */
export function decodeStoredValues(raw: string, primaryFieldId: string): AnswerValues {
  const parsed: unknown = JSON.parse(raw);
  if (Array.isArray(parsed))
    return {
      [primaryFieldId]: Object.fromEntries(parsed.map((answer, i) => [`s${i}`, String(answer)])),
    };
  if (
    parsed !== null &&
    typeof parsed === "object" &&
    ownValue(parsed, "v") === 2 &&
    typeof ownValue(parsed, "values") === "object" &&
    ownValue(parsed, "values") !== null
  )
    return ownValue(parsed, "values") as AnswerValues;
  throw new Error("保存された回答の形式を読み取れません。");
}

/**
 * Values as shown and counted now: drops fields not in the definition, values
 * that no longer fit their field, answers on deleted slots, and values whose
 * field became hidden (e.g. an `anySlot` condition that relied on a deleted
 * slot). New slots stay unanswered (absent).
 */
export function currentValues(
  form: FormDefinition,
  slotIds: readonly string[],
  stored: AnswerValues,
): AnswerValues {
  const kept: AnswerValues = {};
  for (const [id, field] of Object.entries(form.fields)) {
    const value = ownValue(stored, id);
    if (field.type === "perSlot.choice") {
      const options = new Set(field.options.map((o) => o.value));
      kept[id] = Object.fromEntries(
        slotIds.flatMap((slotId) => {
          const answer = ownValue(value, slotId);
          return typeof answer === "string" && options.has(answer) ? [[slotId, answer]] : [];
        }),
      );
      continue;
    }
    const parsed = fieldValueSchema(field, slotIds).safeParse(value);
    if (parsed.success && hasValue(field, parsed.data, slotIds))
      kept[id] = parsed.data as AnswerValues[string];
  }
  const visibility = evaluateVisibility(form, kept, slotIds);
  const out: AnswerValues = {};
  for (const [id, value] of Object.entries(kept)) if (visibility.fields.get(id)) out[id] = value;
  return out;
}

/** Reads a stored row into the values for the current slots. */
export function readStoredAnswer(
  form: FormDefinition,
  slotIds: readonly string[],
  raw: string,
): AnswerValues {
  return currentValues(form, slotIds, decodeStoredValues(raw, primaryFieldId(form)));
}

/** Current slots without an answer on the primary field ("未回答"). */
export function unansweredSlotIds(
  form: FormDefinition,
  slotIds: readonly string[],
  values: AnswerValues,
): string[] {
  const primary = ownValue(values, primaryFieldId(form));
  return slotIds.filter((id) => typeof ownValue(primary, id) !== "string");
}
