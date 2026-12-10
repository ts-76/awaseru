import { MAX_SLOTS } from "../../server/limits";

export { MAX_SLOTS };
/** UTF-8 bytes of `JSON.stringify(definition)`. */
export const MAX_FORM_BYTES = 16 * 1024;
export const MAX_ELEMENTS = 60;
/** Fields besides the one primary (perSlot.choice) field. */
export const MAX_EXTRA_FIELDS = 20;
/** Elements on the path from `ui.root` to the deepest element, both included. */
export const MAX_DEPTH = 4;
/** Worst-case UTF-8 bytes of one stored answer (`{"v":2,"values":{…}}`). */
export const MAX_ANSWER_BYTES = 8 * 1024;
/** Request body limit shared by `/api/*` and `/mcp`. */
export const MAX_REQUEST_BYTES = 32768;
/** Longest slot ID: legacy `s0…s29` or `k` + 10 random characters, with headroom. */
export const MAX_SLOT_ID_LENGTH = 16;
export const SLOT_ID_PATTERN = /^[a-z][A-Za-z0-9_-]{0,15}$/;
export const NUMBER_LIMIT = 1_000_000;
