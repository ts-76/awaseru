import {
  CATALOG,
  MAX_ELEMENTS,
  MAX_EXTRA_FIELDS,
  STANDARD_FORM,
  boundFieldId,
  catalogEntry,
  conditionParts,
  validateForm,
  type ComponentType,
  type Condition,
  type ConditionOperator,
  type Element,
  type Field,
  type FieldType,
  type FormDefinition,
  type FormDefinitionV1,
  type FormIssue,
} from "../shared/form";

/**
 * The create page's visual builder (R21). It edits the shape
 * `Stack(root) > [input | Text | Section > [input | Text]]`, which covers every
 * template. A definition that converts to this shape and back unchanged can be
 * edited here; any other valid definition (deeper nesting, a conditional root,
 * future versions) stays JSON-only so nothing the author wrote is dropped.
 */
export type BuilderField = {
  kind: "field";
  elementId: string;
  fieldId: string;
  field: Field;
  component: ComponentType;
  placeholder?: string;
  visible?: Condition;
};
export type BuilderText = { kind: "text"; elementId: string; content: string; visible?: Condition };
export type BuilderItem = BuilderField | BuilderText;
export type BuilderSection = {
  kind: "section";
  elementId: string;
  title: string;
  description?: string;
  visible?: Condition;
  items: BuilderItem[];
};
export type BuilderBlock = BuilderItem | BuilderSection;
export type BuilderModel = {
  rootId: string;
  blocks: BuilderBlock[];
  /** Key order of `fields` / `ui.elements` in the source, kept on output. */
  fieldOrder: string[];
  elementOrder: string[];
};

export type ToModelResult = { ok: true; model: BuilderModel } | { ok: false; reason: string };

const own = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

function itemFrom(
  form: FormDefinition,
  id: string,
  element: Element,
): BuilderItem | { reason: string } {
  if (element.children?.length) return { reason: `要素「${id}」に子要素があります。` };
  if (element.type === "Text")
    return {
      kind: "text",
      elementId: id,
      content: element.props.content,
      visible: element.visible,
    };
  const fieldId = boundFieldId(element);
  const field = fieldId === undefined ? undefined : own(form.fields, fieldId);
  if (fieldId === undefined || !field)
    return { reason: `要素「${id}」（${element.type}）は組み立て画面で扱えません。` };
  const props = element.props as { value: unknown; placeholder?: string };
  const extra = Object.keys(props).filter((k) => k !== "value" && k !== "placeholder");
  if (extra.length)
    return { reason: `要素「${id}」に扱えない設定（${extra.join("・")}）があります。` };
  return {
    kind: "field",
    elementId: id,
    fieldId,
    field,
    component: element.type,
    placeholder: props.placeholder,
    visible: element.visible,
  };
}

/** A builder model of a validated definition, or why it must stay JSON-only. */
export function toModel(form: FormDefinition): ToModelResult {
  if ((form as { version: unknown }).version === 2)
    return {
      ok: false,
      reason:
        "計算項目（version 2）を含む定義は組み立て画面で扱えません。式・価格表・表示はJSONで編集し、下のプレビューで計算結果を確かめてください。",
    };
  if ((form as { version: unknown }).version !== 1)
    return { ok: false, reason: "version 1 以外の定義は組み立て画面で扱えません。" };
  const elements = form.ui.elements;
  const root = own(elements, form.ui.root);
  if (!root || root.type !== "Stack")
    return { ok: false, reason: "最上位の要素が Stack ではありません。" };
  if (root.visible) return { ok: false, reason: "最上位の要素に表示条件があります。" };
  const blocks: BuilderBlock[] = [];
  for (const id of root.children ?? []) {
    const element = own(elements, id);
    if (!element) return { ok: false, reason: `要素「${id}」がありません。` };
    if (element.type === "Section") {
      const items: BuilderItem[] = [];
      for (const childId of element.children ?? []) {
        const child = own(elements, childId);
        if (!child) return { ok: false, reason: `要素「${childId}」がありません。` };
        if (catalogEntry(child.type)?.kind === "container")
          return {
            ok: false,
            reason: `セクション「${element.props.title}」の中に ${child.type} が入れ子になっています。`,
          };
        const item = itemFrom(form, childId, child);
        if ("reason" in item) return { ok: false, reason: item.reason };
        items.push(item);
      }
      blocks.push({
        kind: "section",
        elementId: id,
        title: element.props.title,
        description: element.props.description,
        visible: element.visible,
        items,
      });
      continue;
    }
    if (element.type === "Stack")
      return { ok: false, reason: `Stack「${id}」が入れ子になっています。` };
    const item = itemFrom(form, id, element);
    if ("reason" in item) return { ok: false, reason: item.reason };
    blocks.push(item);
  }
  const model: BuilderModel = {
    rootId: form.ui.root,
    blocks,
    fieldOrder: Object.keys(form.fields),
    elementOrder: Object.keys(elements),
  };
  // Guard: only a lossless round trip may be edited visually.
  if (canonical(fromModel(model)) !== canonical(form))
    return { ok: false, reason: "組み立て画面で表すと定義の一部が変わってしまいます。" };
  return { ok: true, model };
}

function ordered<T>(entries: Map<string, T>, order: readonly string[]): Record<string, T> {
  const out: Record<string, T> = {};
  for (const key of order) if (entries.has(key)) out[key] = entries.get(key)!;
  for (const [key, value] of entries) if (!Object.hasOwn(out, key)) out[key] = value;
  return out;
}

function itemElement(item: BuilderItem): Record<string, unknown> {
  if (item.kind === "text")
    return {
      type: "Text",
      props: { content: item.content },
      ...(item.visible ? { visible: item.visible } : {}),
    };
  return {
    type: item.component,
    props: {
      value: { $bindState: `/${item.fieldId}` },
      ...(item.placeholder !== undefined ? { placeholder: item.placeholder } : {}),
    },
    ...(item.visible ? { visible: item.visible } : {}),
  };
}

/** The definition the builder shows; unvalidated, run it through `validateForm`. */
export function fromModel(model: BuilderModel): FormDefinition {
  const fields = new Map<string, Field>();
  const elements = new Map<string, unknown>();
  const children: string[] = [];
  elements.set(model.rootId, { type: "Stack", props: {}, children });
  const addItem = (item: BuilderItem) => {
    elements.set(item.elementId, itemElement(item));
    if (item.kind === "field") fields.set(item.fieldId, item.field);
  };
  for (const block of model.blocks) {
    children.push(block.elementId);
    if (block.kind !== "section") {
      addItem(block);
      continue;
    }
    elements.set(block.elementId, {
      type: "Section",
      props: {
        title: block.title,
        ...(block.description !== undefined ? { description: block.description } : {}),
      },
      ...(block.items.length ? { children: block.items.map((i) => i.elementId) } : {}),
      ...(block.visible ? { visible: block.visible } : {}),
    });
    block.items.forEach(addItem);
  }
  return {
    version: 1,
    fields: ordered(fields, model.fieldOrder),
    ui: {
      root: model.rootId,
      elements: ordered(elements, model.elementOrder) as FormDefinitionV1["ui"]["elements"],
    },
  };
}

/**
 * JSON with sorted object keys and empty `children` dropped, for comparing
 * definitions by meaning rather than key order.
 */
export function canonical(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v === null || typeof v !== "object") return v;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(v).sort()) {
      const child = (v as Record<string, unknown>)[key];
      if (child === undefined) continue;
      if (key === "children" && Array.isArray(child) && child.length === 0) continue;
      out[key] = norm(child);
    }
    return out;
  };
  return JSON.stringify(norm(value));
}

const STANDARD_CANONICAL = (() => {
  const checked = validateForm(STANDARD_FORM);
  if (!checked.ok) throw new Error("standard form invalid");
  return canonical(checked.form);
})();
/**
 * Whether a validated definition means the standard ○△× form. The create
 * request then omits `form`, so a plain poll keeps the original payload (and
 * idempotency hash) and is stored as NULL like before.
 */
export function isStandardForm(form: FormDefinition): boolean {
  return canonical(form) === STANDARD_CANONICAL;
}

// ---- Editing operations (pure; each returns a new model) ----

export function allFields(model: BuilderModel): BuilderField[] {
  return allItems(model).filter((i): i is BuilderField => i.kind === "field");
}
/** Items and sections in render order. */
export function renderList(model: BuilderModel): (BuilderItem | BuilderSection)[] {
  return model.blocks.flatMap((b) => (b.kind === "section" ? [b, ...b.items] : [b]));
}
function allItems(model: BuilderModel): BuilderItem[] {
  return model.blocks.flatMap((b) => (b.kind === "section" ? b.items : [b]));
}
export function elementCount(model: BuilderModel): number {
  return 1 + renderList(model).length;
}
export function canAddField(model: BuilderModel): boolean {
  return allFields(model).length - 1 < MAX_EXTRA_FIELDS && elementCount(model) < MAX_ELEMENTS;
}
export function canAddElement(model: BuilderModel): boolean {
  return elementCount(model) < MAX_ELEMENTS;
}

function usedIds(model: BuilderModel): Set<string> {
  const ids = new Set<string>([model.rootId]);
  for (const node of renderList(model)) {
    ids.add(node.elementId);
    if (node.kind === "field") ids.add(node.fieldId);
  }
  return ids;
}
/** A fresh ID valid both as a field ID and an element ID. */
export function freshId(model: BuilderModel, prefix: string): string {
  const used = usedIds(model);
  for (let n = 1; ; n++) if (!used.has(`${prefix}${n}`)) return `${prefix}${n}`;
}

export const ADDABLE_TYPES: { type: Exclude<FieldType, "perSlot.choice">; name: string }[] = [
  { type: "singleChoice", name: "ひとつ選ぶ" },
  { type: "multiChoice", name: "複数選ぶ" },
  { type: "text", name: "テキスト" },
  { type: "number", name: "数値" },
  { type: "boolean", name: "チェック" },
];
export const TYPE_NAMES: Record<FieldType, string> = {
  "perSlot.choice": "候補ごとの回答",
  singleChoice: "ひとつ選ぶ",
  multiChoice: "複数選ぶ",
  text: "テキスト",
  number: "数値",
  boolean: "チェック",
};
export const COMPONENT_NAMES: Record<ComponentType, string> = {
  Stack: "縦並び",
  Section: "セクション",
  Text: "文章",
  SlotChoiceButtons: "ボタン",
  SlotChoiceSelect: "プルダウン",
  RadioGroup: "ラジオボタン",
  Select: "プルダウン",
  ChoiceButtons: "ボタン",
  CheckboxGroup: "チェックボックス",
  TextInput: "1行",
  TextArea: "複数行",
  NumberInput: "数値入力",
  Checkbox: "チェック",
  ComputedValue: "計算結果",
};

/** Components that can show a field of this type (text: by `multiline`). */
export function componentsFor(field: Field): ComponentType[] {
  return (Object.keys(CATALOG) as ComponentType[]).filter((type) => {
    const entry = CATALOG[type] as { accepts?: readonly FieldType[]; multiline?: boolean };
    if (!entry.accepts?.includes(field.type)) return false;
    return field.type !== "text" || entry.multiline === field.multiline;
  });
}

function newField(type: Exclude<FieldType, "perSlot.choice">): Field {
  const base = { label: "新しい項目", visibility: "public" as const, required: false };
  const options = () => [
    { value: "o1", label: "選択肢1" },
    { value: "o2", label: "選択肢2" },
  ];
  switch (type) {
    case "singleChoice":
      return { type, ...base, options: options() };
    case "multiChoice":
      return { type, ...base, options: options() };
    case "text":
      return { type, ...base, maxLength: 200, multiline: false };
    case "number":
      return { type, ...base };
    case "boolean":
      return { type, ...base };
  }
}

function mapBlocks(
  model: BuilderModel,
  update: (blocks: BuilderBlock[]) => BuilderBlock[],
): BuilderModel {
  return { ...model, blocks: update(model.blocks) };
}

/** Appends a field at the top level or at the end of a section. */
export function addField(
  model: BuilderModel,
  type: Exclude<FieldType, "perSlot.choice">,
  sectionId?: string,
): BuilderModel {
  const id = freshId(model, "q");
  const field = newField(type);
  const item: BuilderField = {
    kind: "field",
    elementId: id,
    fieldId: id,
    field,
    component: componentsFor(field)[0]!,
  };
  return insertItem(model, item, sectionId);
}
export function addText(model: BuilderModel, sectionId?: string): BuilderModel {
  return insertItem(
    model,
    { kind: "text", elementId: freshId(model, "note"), content: "お知らせ" },
    sectionId,
  );
}
export function addSection(model: BuilderModel): BuilderModel {
  const section: BuilderSection = {
    kind: "section",
    elementId: freshId(model, "section"),
    title: "新しいセクション",
    items: [],
  };
  return mapBlocks(model, (blocks) => [...blocks, section]);
}
function insertItem(model: BuilderModel, item: BuilderItem, sectionId?: string): BuilderModel {
  if (sectionId === undefined) return mapBlocks(model, (blocks) => [...blocks, item]);
  return mapBlocks(model, (blocks) =>
    blocks.map((b) =>
      b.kind === "section" && b.elementId === sectionId ? { ...b, items: [...b.items, item] } : b,
    ),
  );
}

/** Replaces one block or item (matched by element ID) with `update(node)`. */
export function updateNode<T extends BuilderBlock>(
  model: BuilderModel,
  elementId: string,
  update: (node: T) => T,
): BuilderModel {
  return mapBlocks(model, (blocks) =>
    blocks.map((b) => {
      if (b.elementId === elementId) return update(b as T);
      if (b.kind !== "section") return b;
      return {
        ...b,
        items: b.items.map((i) =>
          i.elementId === elementId ? (update(i as T) as BuilderItem) : i,
        ),
      };
    }),
  );
}

/** Removes a block or item; the primary field cannot be removed. */
export function removeNode(model: BuilderModel, elementId: string): BuilderModel {
  const target = renderList(model).find((n) => n.elementId === elementId);
  if (!target) return model;
  if (target.kind === "field" && target.field.type === "perSlot.choice") return model;
  if (
    target.kind === "section" &&
    target.items.some((i) => i.kind === "field" && i.field.type === "perSlot.choice")
  )
    return model;
  return mapBlocks(model, (blocks) =>
    blocks
      .filter((b) => b.elementId !== elementId)
      .map((b) =>
        b.kind === "section"
          ? { ...b, items: b.items.filter((i) => i.elementId !== elementId) }
          : b,
      ),
  );
}

const swap = <T>(list: T[], index: number, delta: -1 | 1): T[] => {
  const to = index + delta;
  if (index < 0 || to < 0 || to >= list.length) return list;
  const next = [...list];
  [next[index], next[to]] = [next[to]!, next[index]!];
  return next;
};
/** Moves a block or an item one step within its own list. */
export function moveNode(model: BuilderModel, elementId: string, delta: -1 | 1): BuilderModel {
  const top = model.blocks.findIndex((b) => b.elementId === elementId);
  if (top >= 0) return mapBlocks(model, (blocks) => swap(blocks, top, delta));
  return mapBlocks(model, (blocks) =>
    blocks.map((b) => {
      if (b.kind !== "section") return b;
      const i = b.items.findIndex((x) => x.elementId === elementId);
      return i < 0 ? b : { ...b, items: swap(b.items, i, delta) };
    }),
  );
}
/** Which list an item sits in: a section's element ID, or undefined for the top level. */
export function containerOf(model: BuilderModel, elementId: string): string | undefined {
  for (const b of model.blocks)
    if (b.kind === "section" && b.items.some((i) => i.elementId === elementId)) return b.elementId;
  return undefined;
}
/** Moves an item to the end of another section or of the top level. */
export function relocate(
  model: BuilderModel,
  elementId: string,
  sectionId: string | undefined,
): BuilderModel {
  const item = allItems(model).find((i) => i.elementId === elementId);
  if (!item || containerOf(model, elementId) === sectionId) return model;
  const without = mapBlocks(model, (blocks) =>
    blocks
      .filter((b) => b.elementId !== elementId)
      .map((b) =>
        b.kind === "section"
          ? { ...b, items: b.items.filter((i) => i.elementId !== elementId) }
          : b,
      ),
  );
  return insertItem(without, item, sectionId);
}

// ---- Conditions ----

export const OPERATOR_NAMES: Record<ConditionOperator, string> = {
  eq: "が次と等しい",
  neq: "が次と等しくない",
  in: "で次のどれかを選んだ",
  anySlot: "でどれかの候補に次を選んだ",
};
export function operatorsFor(field: Field): ConditionOperator[] {
  switch (field.type) {
    case "perSlot.choice":
      return ["anySlot"];
    case "singleChoice":
      return ["eq", "neq", "in"];
    case "multiChoice":
      return ["in"];
    case "number":
    case "boolean":
      return ["eq", "neq"];
    case "text":
      return [];
  }
}
/** A valid starting condition on `field` (first option, true, or 0). */
export function defaultCondition(fieldId: string, field: Field): Condition | undefined {
  const $state = `/${fieldId}`;
  switch (field.type) {
    case "perSlot.choice":
      return { $state, anySlot: field.options[0]!.value };
    case "singleChoice":
      return { $state, eq: field.options[0]!.value };
    case "multiChoice":
      return { $state, in: [field.options[0]!.value] };
    case "number":
      return { $state, eq: field.min ?? 0 };
    case "boolean":
      return { $state, eq: true };
    case "text":
      return undefined;
  }
}
/** Builds a condition from its parts (operand coerced to the operator's shape). */
export function makeCondition(
  fieldId: string,
  operator: ConditionOperator,
  operand: string | number | boolean | string[],
): Condition {
  const $state = `/${fieldId}`;
  switch (operator) {
    case "in":
      return { $state, in: Array.isArray(operand) ? operand : [String(operand)] };
    case "anySlot":
      return { $state, anySlot: String(Array.isArray(operand) ? operand[0] : operand) };
    case "eq":
      return { $state, eq: Array.isArray(operand) ? operand[0]! : operand };
    case "neq":
      return { $state, neq: Array.isArray(operand) ? operand[0]! : operand };
  }
}
export { conditionParts };

/** Whether a block or item renders a public field (itself or inside a section). */
function showsPublic(node: BuilderItem | BuilderSection): boolean {
  if (node.kind === "field") return node.field.visibility === "public";
  if (node.kind === "section")
    return node.items.some((i) => i.kind === "field" && i.field.visibility === "public");
  return false;
}
/**
 * Fields a condition on this element may reference, matching `validateForm`:
 * fields rendered before it, only public ones when it shows a public field, and
 * only types that have an operator. The primary field and its section cannot
 * be conditional at all (empty list).
 */
export function conditionTargets(model: BuilderModel, elementId: string): BuilderField[] {
  const list = renderList(model);
  const index = list.findIndex((n) => n.elementId === elementId);
  const node = list[index];
  if (!node) return [];
  const holdsPrimary = (n: BuilderItem | BuilderSection) =>
    (n.kind === "field" && n.field.type === "perSlot.choice") ||
    (n.kind === "section" &&
      n.items.some((i) => i.kind === "field" && i.field.type === "perSlot.choice"));
  if (holdsPrimary(node)) return [];
  const publicOnly = showsPublic(node);
  return list
    .slice(0, index)
    .filter((n): n is BuilderField => n.kind === "field")
    .filter((n) => operatorsFor(n.field).length > 0)
    .filter((n) => !publicOnly || n.field.visibility === "public");
}

// ---- Issues per builder node ----

/** Issues whose path points at this element or at the field it binds. */
export function issuesFor(
  issues: readonly FormIssue[],
  node: BuilderItem | BuilderSection,
): FormIssue[] {
  const prefixes = [`ui.elements.${node.elementId}`];
  if (node.kind === "field") prefixes.push(`fields.${node.fieldId}`);
  return issues.filter((i) =>
    prefixes.some((p) => i.path === p || i.path.startsWith(`${p}.`) || i.path.startsWith(`${p}[`)),
  );
}

/** Next unused option value `o1`, `o2`, … for a field's options. */
export function freshOptionValue(options: readonly { value: string }[]): string {
  const used = new Set(options.map((o) => o.value));
  for (let n = 1; ; n++) if (!used.has(`o${n}`)) return `o${n}`;
}
