import type { AnswerValues, FormDefinition } from "./schema";
import { ownValue } from "./visibility";

/** Who reads the values: anyone with the link, the organizer, or the respondent. */
export type Viewer = "public" | "organizer" | "self";

/**
 * Values a viewer may read (R20). The public sees only `public` fields; the
 * organizer and the respondent see every field. Unknown keys are dropped.
 */
export function redactValues(
  form: FormDefinition,
  values: AnswerValues,
  viewer: Viewer,
): AnswerValues {
  const out: AnswerValues = {};
  for (const [id, field] of Object.entries(form.fields)) {
    if (viewer === "public" && field.visibility !== "public") continue;
    const value = ownValue(values, id);
    if (value !== undefined) out[id] = value as AnswerValues[string];
  }
  return out;
}

/** Field IDs readable by the public (the order of the definition). */
export function publicFieldIds(form: FormDefinition): string[] {
  return Object.entries(form.fields)
    .filter(([, f]) => f.visibility === "public")
    .map(([id]) => id);
}
