import { defineHandler } from "void";
import { execute, bearer } from "../../../../../server/http";
export const PATCH = defineHandler((c) =>
  execute(c, async (s) => {
    const input = await c.req.json();
    const saved = await s.update(c.req.param("id")!, c.req.param("responseId")!, input, bearer(c));
    return input !== null && typeof input === "object" && Object.hasOwn(input, "answers")
      ? saved.poll
      : saved;
  }),
);
