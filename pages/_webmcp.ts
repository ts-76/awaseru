import type { PublicPoll } from "../server/service";
import { MAX_SLOTS } from "../server/limits";

/**
 * WebMCP (https://webmachinelearning.github.io/webmcp/) lets an AI agent in the respondent's own
 * browser call tools this page registers. Tools only read the public poll and fill the answer
 * form; saving stays on the page's submit button so the respondent checks every answer first.
 */
type ToolAnnotations = {
  readOnlyHint?: boolean;
  untrustedContentHint?: boolean;
  consequentialHint?: boolean;
};
export type WebMcpTool = {
  name: string;
  title?: string;
  description: string;
  inputSchema: object;
  annotations?: ToolAnnotations;
  execute: (input: Record<string, unknown>) => Promise<unknown>;
};
type ModelContext = {
  registerTool(tool: WebMcpTool, options?: { signal?: AbortSignal }): unknown;
  /** Early browser previews unregistered by name instead of by signal. */
  unregisterTool?(name: string): unknown;
};

function modelContext(): ModelContext | null {
  const scope = globalThis as {
    document?: { modelContext?: ModelContext };
    navigator?: { modelContext?: ModelContext };
  };
  const context = scope.document?.modelContext ?? scope.navigator?.modelContext;
  return context && typeof context.registerTool === "function" ? context : null;
}

/** Registers tools until `signal` aborts. Without WebMCP support the page is unchanged. */
export function registerWebMcpTools(tools: WebMcpTool[], signal: AbortSignal) {
  const context = modelContext();
  if (!context || signal.aborted) return false;
  for (const tool of tools) {
    try {
      const pending = context.registerTool(tool, { signal });
      if (pending instanceof Promise) pending.catch(() => {});
    } catch {
      /* An agent integration failure must not break answering by hand. */
    }
  }
  signal.addEventListener(
    "abort",
    () => {
      for (const tool of tools) {
        try {
          const pending = context.unregisterTool?.(tool.name);
          if (pending instanceof Promise) pending.catch(() => {});
        } catch {
          /* Already removed by the abort signal. */
        }
      }
    },
    { once: true },
  );
  return true;
}

export const answerValues = ["yes", "maybe", "no"] as const;
export type AnswerValue = (typeof answerValues)[number];
export type AnswerForm = { name: string; comment: string; answers: string[] };

export function answerContext(
  poll: PublicPoll,
  form: AnswerForm & { mode: "new" | "edit" },
  label: (start: string, end?: string) => string,
) {
  const count = (i: number, value: AnswerValue) =>
    poll.responses.filter((r) => r.answers[i] === value).length;
  return {
    title: poll.title,
    description: poll.description,
    acceptingAnswers: poll.status === "open",
    status: poll.status,
    timeZone: "Asia/Tokyo",
    respondentCount: poll.responses.length,
    finalizedCandidate:
      poll.status === "finalized" && poll.selectedSlot
        ? poll.slots.indexOf(poll.selectedSlot) + 1 || null
        : null,
    answerValues: { yes: "○ 参加できる", maybe: "△ 調整できる", no: "× 参加できない" },
    candidates: poll.slots.map((start, i) => ({
      candidate: i + 1,
      start,
      end: poll.slotEnds?.[i] ?? null,
      label: label(start, poll.slotEnds?.[i]),
      counts: { yes: count(i, "yes"), maybe: count(i, "maybe"), no: count(i, "no") },
    })),
    form: {
      mode: form.mode,
      name: form.name,
      comment: form.comment,
      answers: poll.slots.map((_, i) => ({ candidate: i + 1, answer: form.answers[i] || null })),
    },
  };
}

export const fillInputSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 40, description: "回答者の名前（1〜40字）" },
    comment: { type: "string", maxLength: 200, description: "主催者へのコメント（200字まで）" },
    answers: {
      type: "array",
      minItems: 1,
      maxItems: MAX_SLOTS,
      description: "候補ごとの回答。指定しなかった候補は現在の入力のまま残ります。",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["candidate", "answer"],
        properties: {
          candidate: {
            type: "integer",
            minimum: 1,
            description: "get_poll_for_answer の candidates[].candidate の番号",
          },
          answer: {
            type: "string",
            enum: [...answerValues],
            description: "yes=○参加できる、maybe=△調整できる、no=×参加できない",
          },
        },
      },
    },
  },
};

/** Validates an agent's fill request against the current form; throws without changing it. */
export function applyAnswerFill(poll: PublicPoll, current: AnswerForm, input: unknown) {
  if (poll.status !== "open") throw new Error("この日程調整は回答を受け付けていません。");
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("入力はオブジェクトで指定してください。");
  const { name, comment, answers, ...rest } = input as Record<string, unknown>;
  if (Object.keys(rest).length)
    throw new Error(`使えない項目です: ${Object.keys(rest).join(", ")}`);
  if (name === undefined && comment === undefined && answers === undefined)
    throw new Error("name・comment・answers のいずれかを指定してください。");
  const next = { ...current, answers: poll.slots.map((_, i) => current.answers[i] || "") };
  if (name !== undefined) {
    if (typeof name !== "string" || !name.trim() || name.trim().length > 40)
      throw new Error("名前は1〜40字で指定してください。");
    next.name = name.trim();
  }
  if (comment !== undefined) {
    if (typeof comment !== "string" || comment.trim().length > 200)
      throw new Error("コメントは200字までで指定してください。");
    next.comment = comment.trim();
  }
  if (answers !== undefined) {
    if (!Array.isArray(answers) || !answers.length || answers.length > poll.slots.length)
      throw new Error(`answers は1〜${poll.slots.length}件で指定してください。`);
    const seen = new Set<number>();
    for (const item of answers as unknown[]) {
      const { candidate, answer } = (item ?? {}) as { candidate?: unknown; answer?: unknown };
      if (!Number.isInteger(candidate) || (candidate as number) < 1)
        throw new Error("candidate は1以上の整数で指定してください。");
      const n = candidate as number;
      if (n > poll.slots.length) throw new Error(`候補 ${n} はありません。`);
      if (seen.has(n)) throw new Error(`候補 ${n} が重複しています。`);
      if (!answerValues.includes(answer as AnswerValue))
        throw new Error("answer は yes・maybe・no のいずれかで指定してください。");
      seen.add(n);
      next.answers[n - 1] = answer as AnswerValue;
    }
  }
  return {
    form: next,
    unansweredCandidates: next.answers.flatMap((a, i) => (a ? [] : [i + 1])),
  };
}
