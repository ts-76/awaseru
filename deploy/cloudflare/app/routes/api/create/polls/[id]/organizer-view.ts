import { defineHandler } from "void";
import { execute } from "../../../../../server/http";
/** Organizer view (organizer-only values included) for the signed-in owner. */
export const GET = defineHandler((c) => {
  c.header("Cache-Control", "no-store");
  return execute(c, (s) => s.ownerView(c.req.param("id")!));
});
