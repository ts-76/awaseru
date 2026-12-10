import type { AnswerValues, FormDefinition } from "./schema";
import { primaryFieldId } from "./validate";
import { ownValue } from "./visibility";

export type OptionCount = { value: string; label: string; count: number };
export type SlotSummary = {
  slotId: string;
  /** People per option, in the definition's order. */
  counts: OptionCount[];
  /** Sum of option scores over people who answered this slot. */
  score: number;
  answered: number;
  unanswered: number;
  /** Highest score among slots and at least one person chose the top option. */
  best: boolean;
};
export type FieldSummary =
  | { fieldId: string; label: string; type: "singleChoice" | "multiChoice"; counts: OptionCount[] }
  | { fieldId: string; label: string; type: "number"; count: number; sum: number }
  | { fieldId: string; label: string; type: "text"; values: string[] }
  | { fieldId: string; label: string; type: "boolean"; count: number; checked: number };
export type FormSummary = { primary: SlotSummary[]; fields: FieldSummary[] };

/**
 * Totals for the current slots. Pass values already read with
 * `readStoredAnswer` (deleted slots and hidden fields removed). Unanswered
 * slots and fields are not counted. Only `public` non-primary fields are
 * summarised. The top option is the one with the highest score (first on a tie).
 */
export function summarize(
  form: FormDefinition,
  slotIds: readonly string[],
  responses: readonly AnswerValues[],
): FormSummary {
  const primaryId = primaryFieldId(form);
  const primary = form.fields[primaryId]!;
  if (primary.type !== "perSlot.choice") throw new Error("primary field missing");
  const scores = new Map(primary.options.map((o) => [o.value, o.score]));
  const top = primary.options.reduce((best, o) => (o.score > best.score ? o : best)).value;
  const slots = slotIds.map((slotId) => {
    const counts = new Map(primary.options.map((o) => [o.value, 0]));
    let score = 0,
      answered = 0;
    for (const values of responses) {
      const answer = ownValue(ownValue(values, primaryId), slotId);
      if (typeof answer !== "string" || !counts.has(answer)) continue;
      counts.set(answer, counts.get(answer)! + 1);
      score += scores.get(answer)!;
      answered++;
    }
    return {
      slotId,
      counts: primary.options.map((o) => ({
        value: o.value,
        label: o.label,
        count: counts.get(o.value)!,
      })),
      score,
      answered,
      unanswered: responses.length - answered,
      best: false,
      topCount: counts.get(top)!,
    };
  });
  const maxScore = Math.max(...slots.map((s) => s.score));
  const primarySummary: SlotSummary[] = slots.map(({ topCount, ...s }) => ({
    ...s,
    best: s.score === maxScore && topCount > 0,
  }));

  const fields: FieldSummary[] = [];
  for (const [fieldId, field] of Object.entries(form.fields)) {
    if (field.visibility !== "public" || field.type === "perSlot.choice") continue;
    const values = responses
      .map((r) => ownValue(r, fieldId))
      .filter((v) => v !== undefined && v !== null);
    const base = { fieldId, label: field.label };
    switch (field.type) {
      case "singleChoice":
      case "multiChoice": {
        const counts = new Map(field.options.map((o) => [o.value, 0]));
        for (const v of values)
          for (const choice of Array.isArray(v) ? v : [v])
            if (typeof choice === "string" && counts.has(choice))
              counts.set(choice, counts.get(choice)! + 1);
        fields.push({
          ...base,
          type: field.type,
          counts: field.options.map((o) => ({
            value: o.value,
            label: o.label,
            count: counts.get(o.value)!,
          })),
        });
        break;
      }
      case "number": {
        const numbers = values.filter((v): v is number => typeof v === "number");
        fields.push({
          ...base,
          type: "number",
          count: numbers.length,
          sum: numbers.reduce((a, b) => a + b, 0),
        });
        break;
      }
      case "text":
        fields.push({
          ...base,
          type: "text",
          values: values.filter((v): v is string => typeof v === "string" && v !== ""),
        });
        break;
      case "boolean": {
        const booleans = values.filter((v): v is boolean => typeof v === "boolean");
        fields.push({
          ...base,
          type: "boolean",
          count: booleans.length,
          checked: booleans.filter(Boolean).length,
        });
        break;
      }
    }
  }
  return { primary: primarySummary, fields };
}
