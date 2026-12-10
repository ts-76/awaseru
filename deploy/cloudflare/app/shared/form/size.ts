import { MAX_SLOT_ID_LENGTH, MAX_SLOTS, NUMBER_LIMIT } from "./limits";
import type { Field, FormDefinition } from "./schema";

/**
 * Text answers may not contain control characters (other than tab/newline in
 * multiline fields) or lone surrogates, so each UTF-16 unit costs at most 3
 * UTF-8 bytes in `JSON.stringify` output (`"`, `\`, `\n` take 2).
 */
const BYTES_PER_UNIT = 3;
const quoted = (n: number) => n + 2;

function fieldValueBytes(field: Field): number {
  switch (field.type) {
    case "perSlot.choice": {
      const option = Math.max(...field.options.map((o) => o.value.length));
      // {"slotId":"value",…}
      return 2 + MAX_SLOTS * (quoted(MAX_SLOT_ID_LENGTH) + 1 + quoted(option) + 1);
    }
    case "singleChoice":
      return quoted(Math.max(...field.options.map((o) => o.value.length)));
    case "multiChoice": {
      const lengths = field.options.map((o) => o.value.length).sort((a, b) => b - a);
      const picked = lengths.slice(0, field.maxSelected ?? lengths.length);
      return 2 + picked.reduce((sum, n) => sum + quoted(n) + 1, 0);
    }
    case "text":
      return quoted(field.maxLength * BYTES_PER_UNIT);
    case "number":
      return Math.max(
        String(field.min ?? -NUMBER_LIMIT).length,
        String(field.max ?? NUMBER_LIMIT).length,
      );
    case "boolean":
      return 5;
  }
}

/** Upper bound of UTF-8 bytes of one stored answer `{"v":2,"values":{…}}`. */
export function maxAnswerBytes(form: FormDefinition): number {
  let total = '{"v":2,"values":{}}'.length;
  for (const [id, field] of Object.entries(form.fields))
    total += quoted(id.length) + 1 + fieldValueBytes(field) + 1;
  return total;
}
