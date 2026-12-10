import type { Candidate } from "./_candidate-picker";
import type { FormDefinition } from "../shared/form";

/**
 * The `/api/create` body. `form` is left out for the standard ○△× form so a
 * plain poll sends exactly what the page sent before forms existed (same
 * idempotency payload, stored as NULL).
 */
export function createBody(input: {
  title: string;
  description: string;
  slots: Candidate[];
  form: FormDefinition | undefined;
  adminKey: string;
  idempotencyKey: string;
}) {
  return {
    title: input.title,
    description: input.description,
    slots: input.slots.map((v) => v.start + ":00+09:00"),
    slotEnds: input.slots.map((v) => v.end + ":00+09:00"),
    ...(input.form === undefined ? {} : { form: input.form }),
    adminKey: input.adminKey,
    idempotencyKey: input.idempotencyKey,
  };
}
