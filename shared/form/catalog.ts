import { z } from "zod";

export const FIELD_TYPES = [
  "perSlot.choice",
  "singleChoice",
  "multiChoice",
  "text",
  "number",
  "boolean",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const FIELD_ID_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
export const ELEMENT_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;
export const BIND_PATTERN = /^\/[a-z][a-z0-9_]{0,31}$/;
/** `{"$computed":"/<computedId>"}` in `ComputedValue` (form version 2). */
export const COMPUTED_POINTER_PATTERN = BIND_PATTERN;

/** `{"$bindState":"/<fieldId>"}`: the only dynamic value a component may hold. */
export const bindingSchema = z
  .object({
    $bindState: z
      .string()
      .regex(BIND_PATTERN, '入力部品の value は {"$bindState":"/項目ID"} にしてください。'),
  })
  .strict();

const placeholder = z.string().max(100).optional();

/** `{"$computed":"/<computedId>"}`: the value a `ComputedValue` displays. */
export const computedPointerSchema = z
  .object({
    $computed: z
      .string()
      .regex(
        COMPUTED_POINTER_PATTERN,
        'ComputedValue の value は {"$computed":"/計算ID"} にしてください。',
      ),
  })
  .strict();

type CatalogEntry = {
  /**
   * container: has children; content: static text; input: binds exactly one
   * field; computed: shows one computed value (form version 2 only).
   */
  kind: "container" | "content" | "input" | "computed";
  props: z.ZodObject;
  /** Field types an input component accepts. */
  accepts?: readonly FieldType[];
  /** For text inputs: the field's `multiline` must equal this. */
  multiline?: boolean;
  description: string;
};

/**
 * Components a definition may use. Props are strict: any other key, including
 * json-render expressions such as `$template`, `$cond` or `on`, is rejected.
 */
export const CATALOG = {
  Stack: {
    kind: "container",
    props: z.object({}).strict(),
    description: "子要素を縦に並べる",
  },
  Section: {
    kind: "container",
    props: z
      .object({
        title: z.string().trim().min(1).max(60),
        description: z.string().max(300).optional(),
      })
      .strict(),
    description: "見出しと説明つきのまとまり",
  },
  Text: {
    kind: "content",
    props: z.object({ content: z.string().trim().min(1).max(500) }).strict(),
    description: "静的な文字（式は使えない）",
  },
  SlotChoiceButtons: {
    kind: "input",
    props: z.object({ value: bindingSchema }).strict(),
    accepts: ["perSlot.choice"],
    description: "候補ごとの選択ボタン",
  },
  SlotChoiceSelect: {
    kind: "input",
    props: z.object({ value: bindingSchema }).strict(),
    accepts: ["perSlot.choice"],
    description: "候補ごとのプルダウン",
  },
  RadioGroup: {
    kind: "input",
    props: z.object({ value: bindingSchema }).strict(),
    accepts: ["singleChoice"],
    description: "ラジオボタン",
  },
  Select: {
    kind: "input",
    props: z.object({ value: bindingSchema }).strict(),
    accepts: ["singleChoice"],
    description: "プルダウン",
  },
  ChoiceButtons: {
    kind: "input",
    props: z.object({ value: bindingSchema }).strict(),
    accepts: ["singleChoice"],
    description: "選択ボタン",
  },
  CheckboxGroup: {
    kind: "input",
    props: z.object({ value: bindingSchema }).strict(),
    accepts: ["multiChoice"],
    description: "複数選択のチェックボックス",
  },
  TextInput: {
    kind: "input",
    props: z.object({ value: bindingSchema, placeholder }).strict(),
    accepts: ["text"],
    multiline: false,
    description: "1行のテキスト（multiline: false の項目）",
  },
  TextArea: {
    kind: "input",
    props: z.object({ value: bindingSchema, placeholder }).strict(),
    accepts: ["text"],
    multiline: true,
    description: "複数行のテキスト（multiline: true の項目）",
  },
  NumberInput: {
    kind: "input",
    props: z.object({ value: bindingSchema, placeholder }).strict(),
    accepts: ["number"],
    description: "整数の入力",
  },
  Checkbox: {
    kind: "input",
    props: z.object({ value: bindingSchema }).strict(),
    accepts: ["boolean"],
    description: "チェック1つ",
  },
  ComputedValue: {
    kind: "computed",
    props: z
      .object({
        label: z.string().trim().min(1).max(60),
        value: computedPointerSchema,
        unit: z.string().max(8).optional(),
      })
      .strict(),
    description: "計算項目の結果を表示する（version 2 のみ）",
  },
} as const satisfies Record<string, CatalogEntry>;

export type ComponentType = keyof typeof CATALOG;
export const COMPONENT_TYPES = Object.keys(CATALOG) as ComponentType[];
/** Components of form version 1 (unchanged): everything but `ComputedValue`. */
export const V1_COMPONENT_TYPES = COMPONENT_TYPES.filter((t) => t !== "ComputedValue") as Exclude<
  ComponentType,
  "ComputedValue"
>[];

const catalogMap: ReadonlyMap<string, CatalogEntry> = new Map(Object.entries(CATALOG));

/** Looks a component up without touching inherited properties such as `constructor`. */
export function catalogEntry(type: string): CatalogEntry | undefined {
  return catalogMap.get(type);
}

/** Field ID bound by an input element's props, or undefined for other elements. */
export function boundFieldId(element: { type: string; props: unknown }): string | undefined {
  const entry = catalogEntry(element.type);
  if (entry?.kind !== "input") return undefined;
  const value = (element.props as { value?: { $bindState?: unknown } }).value;
  return typeof value?.$bindState === "string" ? value.$bindState.slice(1) : undefined;
}

/** Computed ID shown by a `ComputedValue` element, or undefined for other elements. */
export function displayedComputedId(element: { type: string; props: unknown }): string | undefined {
  if (catalogEntry(element.type)?.kind !== "computed") return undefined;
  const value = (element.props as { value?: { $computed?: unknown } }).value;
  return typeof value?.$computed === "string" ? value.$computed.slice(1) : undefined;
}
