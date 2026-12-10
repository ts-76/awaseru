import { defineHandler } from "void";
import { bearer, execute } from "../../../../server/http";
/** Slot add/delete with the management key (Bearer). Returns the organizer view. */
export const PUT = defineHandler((c) => {
  c.header("Cache-Control", "no-store");
  return execute(c, async (s) => s.slots(c.req.param("id")!, await c.req.json(), bearer(c)));
});
