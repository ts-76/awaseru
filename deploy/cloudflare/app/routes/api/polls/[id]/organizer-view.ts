import { defineHandler } from "void";
import { bearer, execute } from "../../../../server/http";
/** Organizer view (organizer-only values included) for the management key holder. */
export const POST = defineHandler((c) => {
  c.header("Cache-Control", "no-store");
  return execute(c, (s) => s.organizerView(c.req.param("id")!, bearer(c)));
});
