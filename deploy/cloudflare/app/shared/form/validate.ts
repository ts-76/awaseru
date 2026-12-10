import { z } from "zod";
import { boundFieldId, catalogEntry } from "./catalog";
import {
  MAX_ANSWER_BYTES,
  MAX_DEPTH,
  MAX_ELEMENTS,
  MAX_EXTRA_FIELDS,
  MAX_FORM_BYTES,
} from "./limits";
import { maxAnswerBytes } from "./size";
import { formDefinitionSchema, type Field, type FormDefinition } from "./schema";
import { conditionParts, renderOrder } from "./visibility";

export type FormIssue = { path: string; message: string };
export type ValidateFormResult =
  | { ok: true; form: FormDefinition }
  | { ok: false; issues: FormIssue[] };

const japanese = z.locales.ja().localeError;

export function formatPath(path: readonly PropertyKey[]): string {
  let out = "";
  for (const key of path)
    out += typeof key === "number" ? `[${key}]` : `${out ? "." : ""}${String(key)}`;
  return out;
}

export function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length;
}

/** Finds an own `__proto__` key anywhere (zod records would drop it silently). */
function protoKeyPath(root: unknown): PropertyKey[] | undefined {
  const stack: [unknown, PropertyKey[]][] = [[root, []]];
  while (stack.length) {
    const [value, path] = stack.pop()!;
    if (value === null || typeof value !== "object") continue;
    for (const [key, child] of Object.entries(value)) {
      const at = [...path, Array.isArray(value) ? Number(key) : key];
      if (key === "__proto__") return at;
      stack.push([child, at]);
    }
  }
  return undefined;
}

export function primaryFieldId(form: FormDefinition): string {
  for (const [id, field] of Object.entries(form.fields))
    if (field.type === "perSlot.choice") return id;
  throw new Error("primary field missing");
}

/**
 * Validates an untrusted definition: structure, catalog, references, field
 * types, the render tree, the primary field, privacy of conditions, order of
 * conditions and size limits. Messages are Japanese and carry a path.
 */
export function validateForm(def: unknown): ValidateFormResult {
  let json: string | undefined;
  try {
    json = JSON.stringify(def);
  } catch {
    json = undefined;
  }
  if (json === undefined)
    return { ok: false, issues: [{ path: "", message: "定義はJSONにしてください。" }] };
  const inputSizeIssue = definitionSizeIssue(json);
  if (inputSizeIssue) return inputSizeIssue;
  const proto = protoKeyPath(def);
  if (proto)
    return {
      ok: false,
      issues: [{ path: formatPath(proto), message: "__proto__ というキーは使えません。" }],
    };
  const parsed = formDefinitionSchema.safeParse(def, { error: japanese });
  if (!parsed.success)
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => ({ path: formatPath(i.path), message: i.message })),
    };
  const parsedSizeIssue = definitionSizeIssue(JSON.stringify(parsed.data));
  if (parsedSizeIssue) return parsedSizeIssue;
  const issues = checkSemantics(parsed.data);
  return issues.length ? { ok: false, issues } : { ok: true, form: parsed.data };
}

function definitionSizeIssue(json: string): Extract<ValidateFormResult, { ok: false }> | undefined {
  const bytes = utf8Bytes(json);
  if (bytes <= MAX_FORM_BYTES) return undefined;
  return {
    ok: false,
    issues: [
      { path: "", message: `定義が大きすぎます（${bytes}バイト。上限${MAX_FORM_BYTES}バイト）。` },
    ],
  };
}

function checkSemantics(form: FormDefinition): FormIssue[] {
  const issues: FormIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });
  const fields = new Map<string, Field>(Object.entries(form.fields));
  const elements = new Map(Object.entries(form.ui.elements));

  // Fields and the primary field.
  const primaries = [...fields].filter(([, f]) => f.type === "perSlot.choice");
  if (primaries.length !== 1)
    add(
      "fields",
      `候補ごとに回答する主項目（perSlot.choice）はちょうど1つにしてください（現在${primaries.length}個）。`,
    );
  if (fields.size - primaries.length > MAX_EXTRA_FIELDS)
    add("fields", `主項目以外の項目は${MAX_EXTRA_FIELDS}個までです。`);
  for (const [id, field] of primaries) {
    if (field.visibility !== "public")
      add(
        `fields.${id}.visibility`,
        "主項目は「リンクを知っている人」（public）に公開してください。",
      );
    if (!field.required) add(`fields.${id}.required`, "主項目は必須（required: true）です。");
  }

  // Elements and the tree.
  if (elements.size > MAX_ELEMENTS) add("ui.elements", `要素は${MAX_ELEMENTS}個までです。`);
  if (!elements.has(form.ui.root)) {
    add("ui.root", `root の要素「${form.ui.root}」がありません。`);
    return issues;
  }
  const parents = new Map<string, string>();
  let treeOk = true;
  for (const [id, element] of elements) {
    (element.children ?? []).forEach((child, i) => {
      const path = `ui.elements.${id}.children[${i}]`;
      if (!elements.has(child)) {
        add(path, `子要素「${child}」がありません。`);
        treeOk = false;
      } else if (child === form.ui.root) {
        add(path, "root の要素は子にできません。");
        treeOk = false;
      } else if (parents.has(child)) {
        add(
          path,
          `要素「${child}」が複数の場所から参照されています。親はちょうど1つにしてください。`,
        );
        treeOk = false;
      } else parents.set(child, id);
    });
  }
  // Cycles among elements (only possible away from the root once parents are unique).
  const state = new Map<string, 1 | 2>();
  for (const start of elements.keys()) {
    if (state.has(start)) continue;
    const stack: [string, number][] = [[start, 0]];
    state.set(start, 1);
    while (stack.length) {
      const top = stack[stack.length - 1]!;
      const kids = elements.get(top[0])?.children ?? [];
      if (top[1] >= kids.length) {
        state.set(top[0], 2);
        stack.pop();
        continue;
      }
      const child = kids[top[1]++]!;
      if (!elements.has(child)) continue;
      const s = state.get(child);
      if (s === 1) {
        add(`ui.elements.${top[0]}.children`, `要素「${child}」を含む循環があります。`);
        treeOk = false;
      } else if (s === undefined) {
        state.set(child, 1);
        stack.push([child, 0]);
      }
    }
  }
  const order = renderOrder(form);
  const reached = new Set(order.map((n) => n.id));
  for (const id of elements.keys())
    if (!reached.has(id)) {
      add(`ui.elements.${id}`, `要素「${id}」は root から辿れません（孤立した要素）。`);
      treeOk = false;
    }
  for (const node of order)
    if (node.depth > MAX_DEPTH) {
      add(`ui.elements.${node.id}`, `入れ子が深すぎます（${MAX_DEPTH}段まで）。`);
      treeOk = false;
      break;
    }
  if (!treeOk) return issues;

  // Bindings: every field is bound by exactly one input element of a matching type.
  const position = new Map(order.map((n, i) => [n.id, i]));
  const parentOf = new Map(order.map((n) => [n.id, n.parent]));
  const boundBy = new Map<string, string>();
  for (const node of order) {
    const element = elements.get(node.id)!;
    const entry = catalogEntry(element.type)!;
    if (entry.kind !== "input") continue;
    const fieldId = boundFieldId(element)!;
    const path = `ui.elements.${node.id}.props.value`;
    const field = fields.get(fieldId);
    if (!field) {
      add(path, `項目「${fieldId}」がありません。`);
      continue;
    }
    if (!entry.accepts?.includes(field.type))
      add(
        path,
        `部品 ${element.type} は ${entry.accepts?.join("・")} の項目だけを表示できます（「${fieldId}」は ${field.type}）。`,
      );
    else if (
      field.type === "text" &&
      entry.multiline !== undefined &&
      entry.multiline !== field.multiline
    )
      add(
        path,
        `項目「${fieldId}」は multiline: ${field.multiline} なので ${field.multiline ? "TextArea" : "TextInput"} を使ってください。`,
      );
    if (boundBy.has(fieldId))
      add(path, `項目「${fieldId}」が複数の部品から参照されています。1回だけにしてください。`);
    else boundBy.set(fieldId, node.id);
  }
  for (const id of fields.keys())
    if (!boundBy.has(id)) add(`fields.${id}`, `項目「${id}」を表示する入力部品がありません。`);

  const ancestorsAndSelf = (id: string) => {
    const out: string[] = [];
    for (let cur: string | null | undefined = id; cur; cur = parentOf.get(cur)) out.push(cur);
    return out;
  };
  // Primary: never conditional.
  for (const [id] of primaries) {
    const at = boundBy.get(id);
    if (at)
      for (const el of ancestorsAndSelf(at))
        if (elements.get(el)!.visible)
          add(
            `ui.elements.${el}.visible`,
            "主項目の入力部品とその親要素には表示条件（visible）を付けられません。",
          );
  }
  // Elements that render a public field may only depend on public fields.
  const showsPublic = new Set<string>();
  for (const [id, at] of boundBy)
    if (fields.get(id)!.visibility === "public")
      for (const el of ancestorsAndSelf(at)) showsPublic.add(el);

  for (const node of order) {
    const element = elements.get(node.id)!;
    if (!element.visible) continue;
    const path = `ui.elements.${node.id}.visible`;
    const { fieldId, operator, operand } = conditionParts(element.visible);
    const field = fields.get(fieldId);
    if (!field) {
      add(path, `条件の項目「${fieldId}」がありません。`);
      continue;
    }
    const at = boundBy.get(fieldId);
    if (at === undefined || position.get(at)! >= position.get(node.id)!)
      add(path, `条件の項目「${fieldId}」は、この要素より前に表示される項目にしてください。`);
    if (showsPublic.has(node.id) && field.visibility !== "public")
      add(path, `公開項目を含む要素の条件に、主催者のみの項目「${fieldId}」は使えません。`);
    const message = operandIssue(field, operator, operand);
    if (message) add(path, message);
  }

  const answerBytes = maxAnswerBytes(form);
  if (answerBytes > MAX_ANSWER_BYTES)
    add(
      "fields",
      `回答1件の最大サイズが上限を超えます（約${answerBytes}バイト。上限${MAX_ANSWER_BYTES}バイト）。文字数の上限や項目を減らしてください。`,
    );
  return issues;
}

function operandIssue(
  field: Field,
  operator: string,
  operand: string | number | boolean | string[],
): string | undefined {
  const options = "options" in field ? new Set(field.options.map((o) => o.value)) : undefined;
  const notOption = (v: unknown) => `「${String(v)}」は項目の選択肢にありません。`;
  switch (operator) {
    case "anySlot":
      if (field.type !== "perSlot.choice")
        return "anySlot は主項目（perSlot.choice）にだけ使えます。";
      return options!.has(operand as string) ? undefined : notOption(operand);
    case "in":
      if (field.type !== "singleChoice" && field.type !== "multiChoice")
        return "in は singleChoice・multiChoice の項目にだけ使えます。";
      for (const v of operand as string[]) if (!options!.has(v)) return notOption(v);
      return undefined;
    default:
      if (field.type === "singleChoice")
        return typeof operand === "string" && options!.has(operand)
          ? undefined
          : notOption(operand);
      if (field.type === "boolean")
        return typeof operand === "boolean"
          ? undefined
          : "boolean の項目には true か false を比べてください。";
      if (field.type === "number")
        return typeof operand === "number" ? undefined : "number の項目には整数を比べてください。";
      return `${operator} は singleChoice・boolean・number の項目にだけ使えます。`;
  }
}
