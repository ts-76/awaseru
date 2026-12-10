import { defineHandler } from "void";
import { execute } from "../../../../../server/http";
/** Slot add/delete for the signed-in owner. Returns the organizer view. */
export const PUT = defineHandler((c) => {
  c.header("Cache-Control", "no-store");
  return execute(c, async (s) => s.ownerSlots(c.req.param("id")!, await c.req.json()));
});
