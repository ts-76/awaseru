import { defineHandler } from "void";
import { bearer, execute } from "../../../../../../server/http";
/** The respondent's own answer in full, authorized by its edit key (Bearer). */
export const POST = defineHandler((c) => {
  c.header("Cache-Control", "no-store");
  return execute(c, (s) => s.readOwn(c.req.param("id")!, c.req.param("responseId")!, bearer(c)));
});
