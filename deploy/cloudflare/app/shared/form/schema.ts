import { z } from "zod";
import {
  BIND_PATTERN,
  CATALOG,
  COMPONENT_TYPES,
  ELEMENT_ID_PATTERN,
  FIELD_ID_PATTERN,
  type ComponentType,
} from "./catalog";
import { MAX_ELEMENTS, NUMBER_LIMIT } from "./limits";

export const OPTION_VALUE_PATTERN = /^[a-z0-9_]{1,16}$/;

const FIELD_ID_MESSAGE = "項目IDは英小文字で始まる英小文字・数字・_ の32字以内にしてください。";
const ELEMENT_ID_MESSAGE = "要素IDは英字で始まる英数字・_・- の32字以内にしてください。";
const fieldId = z.string().regex(FIELD_ID_PATTERN, FIELD_ID_MESSAGE);
const elementId = z.string().regex(ELEMENT_ID_PATTERN, ELEMENT_ID_MESSAGE);
const optionValue = z
  .string()
  .regex(OPTION_VALUE_PATTERN, "選択肢の値は英小文字・数字・_ の16字以内にしてください。");
const label = (max: number) => z.string().trim().min(1).max(max);
const integer = z.number().int().min(-NUMBER_LIMIT).max(NUMBER_LIMIT);

const uniqueValues = <T extends { value: string }>(options: T[]) =>
  new Set(options.map((o) => o.value)).size === options.length;
const uniqueMessage = "選択肢の値が重複しています。";

const common = {
  label: label(60),
  help: z.string().max(200).optional(),
  visibility: z.enum(["public", "organizer"], {
    error:
      '公開範囲は "public"（リンクを知っている人）か "organizer"（主催者のみ）にしてください。',
  }),
};

export const perSlotChoiceSchema = z
  .object({
    type: z.literal("perSlot.choice"),
    ...common,
    required: z.boolean().default(true),
    options: z
      .array(
        z
          .object({ value: optionValue, label: label(8), score: z.number().int().min(-10).max(10) })
          .strict(),
      )
      .min(2)
      .max(7)
      .refine(uniqueValues, uniqueMessage),
  })
  .strict();
export const singleChoiceSchema = z
  .object({
    type: z.literal("singleChoice"),
    ...common,
    required: z.boolean().default(false),
    options: z
      .array(z.object({ value: optionValue, label: label(40) }).strict())
      .min(2)
      .max(20)
      .refine(uniqueValues, uniqueMessage),
  })
  .strict();
export const multiChoiceSchema = z
  .object({
    type: z.literal("multiChoice"),
    ...common,
    required: z.boolean().default(false),
    options: z
      .array(z.object({ value: optionValue, label: label(40) }).strict())
      .min(2)
      .max(20)
      .refine(uniqueValues, uniqueMessage),
    minSelected: z.number().int().min(1).max(20).optional(),
    maxSelected: z.number().int().min(1).max(20).optional(),
  })
  .strict()
  .superRefine((f, ctx) => {
    const n = f.options.length;
    if (
      (f.minSelected ?? 1) > n ||
      (f.maxSelected ?? n) > n ||
      (f.minSelected ?? 1) > (f.maxSelected ?? n)
    )
      ctx.addIssue({
        code: "custom",
        path: ["maxSelected"],
        message: "選択数の下限・上限は 1 ≦ minSelected ≦ maxSelected ≦ 選択肢の数 にしてください。",
      });
  });
export const textFieldSchema = z
  .object({
    type: z.literal("text"),
    ...common,
    required: z.boolean().default(false),
    maxLength: z.number().int().min(1).max(1000),
    multiline: z.boolean().default(false),
  })
  .strict();
export const numberFieldSchema = z
  .object({
    type: z.literal("number"),
    ...common,
    required: z.boolean().default(false),
    min: integer.optional(),
    max: integer.optional(),
    unit: z.string().max(8).optional(),
  })
  .strict()
  .refine((f) => f.min === undefined || f.max === undefined || f.min <= f.max, {
    path: ["max"],
    message: "max は min 以上にしてください。",
  });
export const booleanFieldSchema = z
  .object({ type: z.literal("boolean"), ...common, required: z.boolean().default(false) })
  .strict();

export const fieldSchema = z.discriminatedUnion(
  "type",
  [
    perSlotChoiceSchema,
    singleChoiceSchema,
    multiChoiceSchema,
    textFieldSchema,
    numberFieldSchema,
    booleanFieldSchema,
  ],
  {
    error: (iss) =>
      iss.code === "invalid_union"
        ? "項目の type は perSlot.choice・singleChoice・multiChoice・text・number・boolean のいずれかにしてください。"
        : undefined,
  },
);

const statePointer = z.string().regex(BIND_PATTERN, '条件の $state は "/項目ID" にしてください。');
const scalar = z.union([z.string().max(16), z.boolean(), integer]);
export const conditionSchema = z.union(
  [
    z.object({ $state: statePointer, eq: scalar }).strict(),
    z.object({ $state: statePointer, neq: scalar }).strict(),
    z.object({ $state: statePointer, in: z.array(optionValue).min(1).max(20) }).strict(),
    z.object({ $state: statePointer, anySlot: optionValue }).strict(),
  ],
  {
    error: (iss) =>
      iss.code === "invalid_union"
        ? 'visible は {"$state":"/項目ID"} に eq・neq・in・anySlot のどれか1つを付けた形にしてください。'
        : undefined,
  },
);

const children = z.array(elementId).max(MAX_ELEMENTS);
function elementSchemaFor<T extends ComponentType>(type: T) {
  const entry = CATALOG[type];
  return z
    .object({
      type: z.literal(type),
      props: entry.props as (typeof CATALOG)[T]["props"],
      children: entry.kind === "container" ? children.optional() : children.max(0).optional(),
      visible: conditionSchema.optional(),
    })
    .strict();
}
type ElementSchemas = {
  [K in ComponentType]: ReturnType<typeof elementSchemaFor<K>>;
}[ComponentType];
export const elementSchema = z.discriminatedUnion(
  "type",
  COMPONENT_TYPES.map((t) => elementSchemaFor(t)) as unknown as [
    ElementSchemas,
    ...ElementSchemas[],
  ],
  {
    error: (iss) =>
      iss.code === "invalid_union"
        ? `カタログにない部品です。使える部品: ${COMPONENT_TYPES.join("・")}`
        : undefined,
  },
);

export const formDefinitionSchema = z
  .object({
    version: z.literal(1, { error: "version は 1 にしてください。" }),
    fields: z.record(fieldId, fieldSchema, {
      error: (iss) => (iss.code === "invalid_key" ? FIELD_ID_MESSAGE : undefined),
    }),
    ui: z
      .object({
        root: elementId,
        elements: z.record(elementId, elementSchema, {
          error: (iss) => (iss.code === "invalid_key" ? ELEMENT_ID_MESSAGE : undefined),
        }),
      })
      .strict(),
  })
  .strict();

export type FormDefinition = z.output<typeof formDefinitionSchema>;
export type FormDefinitionInput = z.input<typeof formDefinitionSchema>;
export type Field = z.output<typeof fieldSchema>;
export type PerSlotChoiceField = z.output<typeof perSlotChoiceSchema>;
export type SingleChoiceField = z.output<typeof singleChoiceSchema>;
export type MultiChoiceField = z.output<typeof multiChoiceSchema>;
export type TextField = z.output<typeof textFieldSchema>;
export type NumberField = z.output<typeof numberFieldSchema>;
export type BooleanField = z.output<typeof booleanFieldSchema>;
export type Element = z.output<typeof elementSchema>;
export type Condition = z.output<typeof conditionSchema>;

/** One stored value: the primary field holds `{ slotId: optionValue }`. */
export type AnswerValue = string | string[] | number | boolean | Record<string, string>;
export type AnswerValues = Record<string, AnswerValue>;
