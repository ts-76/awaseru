import type { FormDefinition } from "./schema";

const bind = (fieldId: string) => ({ $bindState: `/${fieldId}` });

/**
 * The definition of polls without one (R17): ○△× per slot, scored 1/0/0 so the
 * "最多" slot is still the one with the most ○.
 */
export const STANDARD_FORM: FormDefinition = {
  version: 1,
  fields: {
    availability: {
      type: "perSlot.choice",
      label: "参加できますか",
      visibility: "public",
      required: true,
      options: [
        { value: "yes", label: "○", score: 1 },
        { value: "maybe", label: "△", score: 0 },
        { value: "no", label: "×", score: 0 },
      ],
    },
  },
  ui: {
    root: "root",
    elements: {
      root: { type: "Stack", props: {}, children: ["availability"] },
      availability: { type: "SlotChoiceButtons", props: { value: bind("availability") } },
    },
  },
};
export const STANDARD_PRIMARY_FIELD_ID = "availability";

const yesNo: FormDefinition = {
  version: 1,
  fields: {
    availability: {
      type: "perSlot.choice",
      label: "参加できますか",
      visibility: "public",
      required: true,
      options: [
        { value: "yes", label: "○", score: 1 },
        { value: "no", label: "×", score: 0 },
      ],
    },
  },
  ui: STANDARD_FORM.ui,
};

const fiveScale: FormDefinition = {
  version: 1,
  fields: {
    preference: {
      type: "perSlot.choice",
      label: "都合の良さ",
      help: "5がいちばん都合が良い",
      visibility: "public",
      required: true,
      options: [
        { value: "5", label: "5 最適", score: 5 },
        { value: "4", label: "4 良い", score: 4 },
        { value: "3", label: "3 普通", score: 3 },
        { value: "2", label: "2 やや難", score: 2 },
        { value: "1", label: "1 難しい", score: 1 },
      ],
    },
  },
  ui: {
    root: "root",
    elements: {
      root: { type: "Stack", props: {}, children: ["preference"] },
      preference: { type: "SlotChoiceSelect", props: { value: bind("preference") } },
    },
  },
};

const attendance: FormDefinition = {
  version: 1,
  fields: {
    availability: STANDARD_FORM.fields.availability!,
    guests: {
      type: "number",
      label: "参加人数（本人を含む）",
      visibility: "public",
      required: true,
      min: 1,
      max: 20,
      unit: "人",
    },
    dietary: {
      type: "text",
      label: "食事の配慮",
      help: "アレルギーなど。主催者だけが読めます。",
      visibility: "organizer",
      required: false,
      maxLength: 200,
      multiline: true,
    },
  },
  ui: {
    root: "root",
    elements: {
      root: { type: "Stack", props: {}, children: ["dates", "details"] },
      dates: { type: "Section", props: { title: "候補日" }, children: ["availability"] },
      availability: { type: "SlotChoiceButtons", props: { value: bind("availability") } },
      details: {
        type: "Section",
        props: { title: "参加の詳細", description: "○の候補がある方だけ入力してください。" },
        children: ["guests", "dietary"],
        visible: { $state: "/availability", anySlot: "yes" },
      },
      guests: { type: "NumberInput", props: { value: bind("guests") } },
      dietary: { type: "TextArea", props: { value: bind("dietary") } },
    },
  },
};

const format: FormDefinition = {
  version: 1,
  fields: {
    availability: STANDARD_FORM.fields.availability!,
    format: {
      type: "singleChoice",
      label: "参加形式",
      visibility: "public",
      required: true,
      options: [
        { value: "online", label: "オンライン" },
        { value: "venue", label: "会場" },
      ],
    },
  },
  ui: {
    root: "root",
    elements: {
      root: { type: "Stack", props: {}, children: ["dates", "how"] },
      dates: { type: "Section", props: { title: "候補日" }, children: ["availability"] },
      availability: { type: "SlotChoiceButtons", props: { value: bind("availability") } },
      how: { type: "Section", props: { title: "参加形式" }, children: ["format"] },
      format: { type: "ChoiceButtons", props: { value: bind("format") } },
    },
  },
};

export type FormTemplate = { id: string; name: string; description: string; form: FormDefinition };

/** Templates offered on the create page and to AI (all pass `validateForm`). */
export const FORM_TEMPLATES: readonly FormTemplate[] = [
  {
    id: "standard",
    name: "○△×",
    description: "候補ごとに ○・△・× で答える（標準）",
    form: STANDARD_FORM,
  },
  { id: "yes-no", name: "○×", description: "候補ごとに ○・× で答える", form: yesNo },
  {
    id: "five-scale",
    name: "5段階",
    description: "候補ごとに 5〜1 の都合の良さで答える",
    form: fiveScale,
  },
  {
    id: "attendance",
    name: "出欠＋人数＋食事の配慮",
    description: "○△×に加えて参加人数と食事の配慮（主催者のみ）を聞く",
    form: attendance,
  },
  {
    id: "format",
    name: "参加形式",
    description: "○△×に加えてオンライン・会場を聞く",
    form: format,
  },
];
