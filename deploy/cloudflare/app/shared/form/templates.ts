import type { Expr } from "./expr";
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

const yen = (fieldId: string): Expr => ({ selectedPrice: fieldId });
const orderTotal = {
  op: "add" as const,
  args: [
    yen("curry"),
    { op: "add" as const, args: [yen("spice"), yen("toppings")] as [Expr, Expr] },
  ] as [Expr, Expr],
};

/**
 * Curry lunch (R23, C8): the order is asked only from people with a ○, the
 * total adds the curry, the spice surcharge (5〜7辛 +100円) and the toppings,
 * and the optional party size splits it per person. Version 2, so it is edited
 * as JSON. The same definition is checked in as `docs/examples/curry-lunch-form.json`.
 */
export const CURRY_LUNCH_FORM: FormDefinition = {
  version: 2,
  fields: {
    attendance: {
      type: "perSlot.choice",
      label: "参加できますか",
      visibility: "public",
      required: true,
      options: [
        { value: "yes", label: "参加する", score: 1 },
        { value: "no", label: "参加しない", score: 0 },
      ],
    },
    curry: {
      type: "singleChoice",
      label: "カレーの種類",
      visibility: "public",
      required: true,
      options: [
        { value: "chicken", label: "チキンカレー" },
        { value: "keema", label: "キーマカレー" },
        { value: "vegetable", label: "野菜カレー" },
      ],
    },
    spice: {
      type: "singleChoice",
      label: "辛さ",
      visibility: "public",
      required: true,
      options: ["1", "2", "3", "4", "5", "6", "7"].map((v) => ({ value: v, label: `${v}辛` })),
    },
    toppings: {
      type: "multiChoice",
      label: "トッピング",
      visibility: "public",
      required: false,
      options: [
        { value: "cheese", label: "チーズ" },
        { value: "egg", label: "温玉" },
      ],
    },
    party_size: {
      type: "number",
      label: "割り勘する人数",
      visibility: "public",
      required: false,
      min: 1,
      max: 20,
      unit: "人",
    },
  },
  ui: {
    root: "form",
    elements: {
      form: { type: "Stack", props: {}, children: ["attendance", "order"] },
      attendance: { type: "SlotChoiceButtons", props: { value: bind("attendance") } },
      order: {
        type: "Section",
        props: { title: "注文内容" },
        children: ["curry", "spice", "toppings", "total", "party_size", "per_person"],
        visible: { $state: "/attendance", anySlot: "yes" },
      },
      curry: { type: "Select", props: { value: bind("curry") } },
      spice: { type: "Select", props: { value: bind("spice") } },
      toppings: { type: "CheckboxGroup", props: { value: bind("toppings") } },
      total: {
        type: "ComputedValue",
        props: { label: "合計", value: { $computed: "/total" }, unit: "円" },
      },
      party_size: { type: "NumberInput", props: { value: bind("party_size") } },
      per_person: {
        type: "ComputedValue",
        props: { label: "1人あたり", value: { $computed: "/per_person" }, unit: "円" },
      },
    },
  },
  pricing: {
    currency: "JPY",
    amounts: {
      curry: { chicken: 850, keema: 900, vegetable: 800 },
      spice: { "1": 0, "2": 0, "3": 0, "4": 0, "5": 100, "6": 100, "7": 100 },
      toppings: { cheese: 100, egg: 120 },
    },
  },
  computed: {
    total: { expr: orderTotal, decimalPlaces: 0 },
    per_person: {
      expr: { op: "divide", args: [orderTotal, { field: "party_size" }] },
      decimalPlaces: 0,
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
  {
    id: "curry-lunch",
    name: "カレーランチ（合計金額）",
    description: "注文と価格から合計・1人あたりを計算する（JSONで編集）",
    form: CURRY_LUNCH_FORM,
  },
];
