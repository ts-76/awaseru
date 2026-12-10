import type { PublicPoll } from "../server/service";
import { MAX_SLOTS } from "../server/limits";
import {
  computeAll,
  computedEntries,
  computedLabel,
  computedScopes,
  computedElements,
  evaluateVisibility,
  fieldValueSchema,
  optionPrice,
  hasValue,
  primaryFieldId,
  type Field,
  type FormDefinition,
} from "../shared/form";
import {
  checkDraft,
  draftValues,
  organizerFieldIds,
  primaryAnswers,
  primaryField,
  publicDraft,
  reconcileDraft,
  usesMarkPicker,
  type Draft,
} from "./_answer-draft";

/**
 * WebMCP (https://webmachinelearning.github.io/webmcp/) lets an AI agent in the respondent's own
 * browser call tools this page registers. Tools only see the public poll and the public part of
 * the answer being typed (R16, R20): organizer-only fields, their values and their conditions
 * never reach the agent, and the agent cannot fill or submit them.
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

const STANDARD_LABELS: Record<string, string> = {
  yes: "○ 参加できる",
  maybe: "△ 調整できる",
  no: "× 参加できない",
};
/** The answer being typed on the page. `draft` may hold organizer-only values; tools project it. */
export type AnswerForm = { name: string; comment: string; draft: Draft };

/** Non-primary fields anyone with the link may read, in definition order. */
function publicFields(
  form: FormDefinition,
): [string, Exclude<Field, { type: "perSlot.choice" }>][] {
  return Object.entries(form.fields).filter(
    (e): e is [string, Exclude<Field, { type: "perSlot.choice" }>] =>
      e[1].visibility === "public" && e[1].type !== "perSlot.choice",
  );
}
/**
 * Whether the definition has fields or computed values only the organizer and
 * the respondent may read (a computed value is organizer-only only when it
 * depends on an organizer-only field, so the second check is a safeguard).
 */
export function hasOrganizerFields(form: FormDefinition) {
  return (
    organizerFieldIds(form).length > 0 ||
    [...computedScopes(form).values()].some((scope) => scope !== "public")
  );
}
/** Public computed values, live from the public part of the draft (R23, R16). */
function publicComputed(poll: PublicPoll, draft: Draft) {
  const form = poll.form;
  const scopes = computedScopes(form);
  const outcomes = computeAll(form, poll.slotIds, draftValues(form, publicDraft(form, draft)));
  const displays = computedElements(form);
  return computedEntries(form).flatMap(([id]) => {
    if (scopes.get(id) !== "public") return [];
    const outcome = outcomes.get(id);
    if (!outcome) return [];
    const props = form.ui.elements[displays.get(id) ?? ""]?.props as { unit?: string } | undefined;
    return [
      {
        id,
        label: computedLabel(form, id),
        ...(props?.unit ? { unit: props.unit } : {}),
        result:
          outcome.status === "ok"
            ? { status: "ok", value: outcome.value }
            : { status: outcome.status },
      },
    ];
  });
}
function optionLabels(form: FormDefinition) {
  const showMarks = usesMarkPicker(form);
  return Object.fromEntries(
    primaryField(form).options.map((o) => [
      o.value,
      showMarks ? STANDARD_LABELS[o.value]! : o.label,
    ]),
  );
}
/** Public fields shown for the public part of the draft (public conditions read public fields only). */
function shownPublicFields(poll: PublicPoll, draft: Draft) {
  return evaluateVisibility(
    poll.form,
    draftValues(poll.form, publicDraft(poll.form, draft)),
    poll.slotIds,
  ).fields;
}
function publicInput(poll: PublicPoll, draft: Draft) {
  const values = draftValues(poll.form, publicDraft(poll.form, draft));
  return Object.fromEntries(
    publicFields(poll.form).flatMap(([id]) =>
      Object.hasOwn(values, id) ? [[id, values[id]]] : [],
    ),
  );
}
function describeField(
  form: FormDefinition,
  id: string,
  field: Exclude<Field, { type: "perSlot.choice" }>,
) {
  const priced = (value: string) => {
    const price = optionPrice(form, id, value);
    return price === undefined ? {} : { price, currency: "JPY" };
  };
  return {
    id,
    label: field.label,
    ...(field.help ? { help: field.help } : {}),
    type: field.type,
    required: field.required,
    ...("options" in field
      ? { options: field.options.map((o) => ({ ...o, ...priced(o.value) })) }
      : {}),
    ...(field.type === "multiChoice"
      ? {
          minSelected: field.minSelected ?? 1,
          maxSelected: field.maxSelected ?? field.options.length,
        }
      : {}),
    ...(field.type === "number"
      ? { min: field.min ?? null, max: field.max ?? null, unit: field.unit ?? null }
      : {}),
    ...(field.type === "text" ? { maxLength: field.maxLength, multiline: field.multiline } : {}),
  };
}

export function answerContext(
  poll: PublicPoll,
  form: AnswerForm & { mode: "new" | "edit" },
  label: (start: string, end?: string) => string,
) {
  const primaryId = primaryFieldId(poll.form);
  const options = primaryField(poll.form).options.map((o) => o.value);
  const count = (slotId: string, value: string) =>
    poll.responses.filter((r) => {
      const primary = r.values[primaryId];
      return (
        primary !== null &&
        typeof primary === "object" &&
        !Array.isArray(primary) &&
        Object.hasOwn(primary, slotId) &&
        primary[slotId] === value
      );
    }).length;
  const answers = primaryAnswers(poll.form, form.draft);
  const shown = shownPublicFields(poll, form.draft);
  return {
    title: poll.title,
    description: poll.description,
    acceptingAnswers: poll.status === "open",
    status: poll.status,
    /** Pass as fill_answer_form / submit_answer `pollRevision` to refuse stale candidate numbers. */
    revision: poll.revision,
    timeZone: "Asia/Tokyo",
    respondentCount: poll.responses.length,
    finalizedCandidate:
      poll.status === "finalized" && poll.selectedSlot
        ? poll.slots.indexOf(poll.selectedSlot) + 1 || null
        : null,
    answerQuestion: primaryField(poll.form).label,
    answerValues: optionLabels(poll.form),
    candidates: poll.slots.map((start, i) => {
      const slotId = poll.slotIds[i]!;
      return {
        candidate: i + 1,
        slotId,
        start,
        end: poll.slotEnds?.[i] ?? null,
        label: label(start, poll.slotEnds?.[i]),
        counts: Object.fromEntries(options.map((v) => [v, count(slotId, v)])),
      };
    }),
    fields: publicFields(poll.form).map(([id, field]) => ({
      ...describeField(poll.form, id, field),
      shown: shown.get(id) ?? false,
    })),
    /** Results computed from the public input; organizer-only calculations are never listed. */
    ...(poll.form.version === 2 ? { computed: publicComputed(poll, form.draft) } : {}),
    submitOnScreenOnly: hasOrganizerFields(poll.form),
    form: {
      mode: form.mode,
      name: form.name,
      comment: form.comment,
      answers: poll.slotIds.map((slotId, i) => ({
        candidate: i + 1,
        answer: Object.hasOwn(answers, slotId) ? answers[slotId]! : null,
      })),
      values: publicInput(poll, form.draft),
    },
  };
}

function valueSchema(field: Exclude<Field, { type: "perSlot.choice" }>): object {
  const description = field.label + (field.help ? `：${field.help}` : "");
  switch (field.type) {
    case "singleChoice":
      return {
        type: ["string", "null"],
        enum: [...field.options.map((o) => o.value), null],
        description: `${description}（${field.options.map((o) => `${o.value}=${o.label}`).join("、")}）`,
      };
    case "multiChoice":
      return {
        type: ["array", "null"],
        items: { type: "string", enum: field.options.map((o) => o.value) },
        uniqueItems: true,
        maxItems: field.options.length,
        description: `${description}（${field.options.map((o) => `${o.value}=${o.label}`).join("、")}）`,
      };
    case "text":
      return { type: ["string", "null"], maxLength: field.maxLength, description };
    case "number":
      return {
        type: ["integer", "null"],
        ...(field.min !== undefined ? { minimum: field.min } : {}),
        ...(field.max !== undefined ? { maximum: field.max } : {}),
        description: description + (field.unit ? `（単位: ${field.unit}）` : ""),
      };
    case "boolean":
      return { type: ["boolean", "null"], description };
  }
}

/** Input schema of fill_answer_form / submit_answer for this poll's definition (public fields only). */
export function fillInputSchema(form: FormDefinition) {
  const options = primaryField(form).options;
  const labels = optionLabels(form);
  const fields = publicFields(form);
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 40, description: "回答者の名前（1〜40字）" },
      comment: { type: "string", maxLength: 200, description: "主催者へのコメント（200字まで）" },
      pollRevision: {
        type: "integer",
        minimum: 0,
        description:
          "get_poll_for_answer の revision。候補番号を使う場合は指定してください。候補が変わっていたら入力せずにエラーを返します。",
      },
      answers: {
        type: "array",
        minItems: 1,
        maxItems: MAX_SLOTS,
        description: "候補ごとの回答。指定しなかった候補は現在の入力のまま残ります。",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["answer"],
          properties: {
            candidate: {
              type: "integer",
              minimum: 1,
              description: "get_poll_for_answer の candidates[].candidate の番号",
            },
            slotId: {
              type: "string",
              description:
                "get_poll_for_answer の candidates[].slotId（candidate の代わりに指定可）",
            },
            answer: {
              type: "string",
              enum: options.map((o) => o.value),
              description: options.map((o) => `${o.value}=${labels[o.value]}`).join("、"),
            },
          },
        },
      },
      ...(fields.length
        ? {
            values: {
              type: "object",
              additionalProperties: false,
              description: "候補以外の回答項目。null で入力を消します。",
              properties: Object.fromEntries(fields.map(([id, f]) => [id, valueSchema(f)])),
            },
          }
        : {}),
    },
  };
}

const STALE =
  "候補が変わりました。get_poll_for_answer で最新の候補と revision を確認してから入力してください。";

/** Validates an agent's fill request against the current form; throws without changing it. */
export function applyAnswerFill(poll: PublicPoll, current: AnswerForm, input: unknown) {
  if (poll.status !== "open") throw new Error("この日程調整は回答を受け付けていません。");
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("入力はオブジェクトで指定してください。");
  const { name, comment, answers, values, pollRevision, ...rest } = input as Record<
    string,
    unknown
  >;
  if (Object.keys(rest).length)
    throw new Error(`使えない項目です: ${Object.keys(rest).join(", ")}`);
  if (name === undefined && comment === undefined && answers === undefined && values === undefined)
    throw new Error("name・comment・answers・values のいずれかを指定してください。");
  if (pollRevision !== undefined && pollRevision !== poll.revision) throw new Error(STALE);
  const form = poll.form;
  const primaryId = primaryFieldId(form);
  const next: AnswerForm = {
    ...current,
    draft: reconcileDraft(form, poll.slotIds, current.draft),
  };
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
    const count = poll.slotIds.length;
    if (!Array.isArray(answers) || !answers.length || answers.length > count)
      throw new Error(`answers は1〜${count}件で指定してください。`);
    const options = primaryField(form).options.map((o) => o.value);
    const renumbered = poll.slotIds.some((id, index) => id !== `s${index}`);
    const primary = { ...primaryAnswers(form, next.draft) };
    const seen = new Set<string>();
    for (const item of answers as unknown[]) {
      const { candidate, slotId, answer, ...extra } = (item ?? {}) as Record<string, unknown>;
      if (Object.keys(extra).length)
        throw new Error(`使えない項目です: ${Object.keys(extra).join(", ")}`);
      let id: string | undefined;
      if (candidate !== undefined) {
        // Older callers can still use bare indexes while the original ordering is unambiguous.
        if (renumbered && pollRevision === undefined && slotId === undefined)
          throw new Error(STALE);
        if (!Number.isInteger(candidate) || (candidate as number) < 1)
          throw new Error("candidate は1以上の整数で指定してください。");
        const n = candidate as number;
        if (n > count) throw new Error(`候補 ${n} はありません。`);
        id = poll.slotIds[n - 1];
      }
      if (slotId !== undefined) {
        if (typeof slotId !== "string" || !poll.slotIds.includes(slotId)) throw new Error(STALE);
        if (id !== undefined && id !== slotId) throw new Error(STALE);
        id = slotId;
      }
      if (id === undefined) throw new Error("candidate か slotId で候補を指定してください。");
      const n = poll.slotIds.indexOf(id) + 1;
      if (seen.has(id)) throw new Error(`候補 ${n} が重複しています。`);
      if (typeof answer !== "string" || !options.includes(answer))
        throw new Error(`answer は ${options.join("・")} のいずれかで指定してください。`);
      seen.add(id);
      primary[id] = answer;
    }
    next.draft = { ...next.draft, [primaryId]: primary };
  }
  if (values !== undefined) {
    if (!values || typeof values !== "object" || Array.isArray(values))
      throw new Error("values は項目IDごとのオブジェクトで指定してください。");
    const allowed = new Map(publicFields(form));
    const draft = { ...next.draft };
    for (const [id, value] of Object.entries(values)) {
      const field = allowed.get(id);
      // Organizer-only and unknown fields get the same answer, so nothing about them leaks.
      if (!field) throw new Error(`入力できない項目です: ${id}`);
      if (value === null) {
        delete draft[id];
        continue;
      }
      const parsed = fieldValueSchema(field, poll.slotIds).safeParse(value);
      if (!parsed.success) throw new Error(parsed.error.issues.map((i) => i.message).join(" / "));
      if (!hasValue(field, parsed.data, poll.slotIds)) delete draft[id];
      else draft[id] = field.type === "number" ? String(parsed.data) : parsed.data;
    }
    next.draft = draft;
  }
  const answered = primaryAnswers(form, next.draft);
  const shown = shownPublicFields(poll, next.draft);
  const publicValues = publicInput(poll, next.draft);
  return {
    form: next,
    unansweredCandidates: poll.slotIds.flatMap((id, i) =>
      Object.hasOwn(answered, id) ? [] : [i + 1],
    ),
    missingFields: publicFields(form).flatMap(([id, field]) =>
      field.required && shown.get(id) && !Object.hasOwn(publicValues, id) ? [id] : [],
    ),
  };
}

export const SUBMIT_ON_SCREEN =
  "この回答フォームには主催者だけが読める項目があるため、AIアシスタントからは送信できません。回答者が画面で内容を確認して送信してください。";

/**
 * Checks the form before the agent saves it. Forms with organizer-only fields
 * are never saved by the agent, whatever is typed, so the agent can neither
 * use nor remove private answers (e.g. by hiding them through a condition)
 * and the refusal reveals nothing about them. Other errors are the shared
 * answer check (R19) on public fields only.
 */
export function checkAgentSubmit(poll: PublicPoll, form: AnswerForm) {
  if (poll.status !== "open") throw new Error("この日程調整は回答を受け付けていません。");
  if (hasOrganizerFields(poll.form)) throw new Error(SUBMIT_ON_SCREEN);
  if (!form.name.trim()) throw new Error("名前を入力してください。");
  const result = checkDraft(poll.form, poll.slotIds, form.draft);
  if (!result.ok) throw new Error(result.errors.join(" / "));
  return result.values;
}

/** A saved answer as the agent may read it (public fields, by candidate number). */
export function agentResponse(poll: PublicPoll, responseId: string) {
  const r = poll.responses.find((v) => v.id === responseId);
  if (!r) return null;
  const primary = r.values[primaryFieldId(poll.form)];
  const answers =
    primary && typeof primary === "object" && !Array.isArray(primary)
      ? (primary as Record<string, string>)
      : {};
  return {
    name: r.name,
    comment: r.comment,
    answers: poll.slotIds.map((slotId, i) => ({
      candidate: i + 1,
      answer: Object.hasOwn(answers, slotId) ? answers[slotId]! : null,
    })),
    values: Object.fromEntries(
      publicFields(poll.form).flatMap(([id]) =>
        Object.hasOwn(r.values, id) ? [[id, r.values[id]]] : [],
      ),
    ),
    ...(r.computed
      ? {
          // Only public calculations, even if a view carried more.
          computed: Object.fromEntries(
            [...computedScopes(poll.form)].flatMap(([id, scope]) =>
              scope === "public" && r.computed && Object.hasOwn(r.computed, id)
                ? [[id, r.computed[id]]]
                : [],
            ),
          ),
        }
      : {}),
  };
}
