import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createSchema } from "../server/rules";
import {
  AI_PROMPT_EXAMPLE,
  CATALOG,
  COMPONENT_TYPES,
  FORM_TEMPLATES,
  MAX_ANSWER_BYTES,
  MAX_DEPTH,
  MAX_ELEMENTS,
  MAX_EXTRA_FIELDS,
  MAX_FORM_BYTES,
  STANDARD_FORM,
  aiFormPrompt,
  AI_PROMPT_COMPUTED_EXAMPLE,
  validateForm,
  type FormDefinition,
} from "../shared/form";
import {
  addField,
  addSection,
  addText,
  canAddField,
  canonical,
  conditionTargets,
  fromModel,
  isStandardForm,
  issuesFor,
  moveNode,
  relocate,
  removeNode,
  renderList,
  toModel,
  updateNode,
  type BuilderField,
  type BuilderModel,
} from "../pages/_form-builder-model";
import {
  FormBuilder,
  choiceOf,
  evaluateJson,
  evaluateModel,
  templateSource,
} from "../pages/_form-builder";
import { createBody } from "../pages/_create-body";

const valid = (def: unknown): FormDefinition => {
  const checked = validateForm(def);
  if (!checked.ok) throw new Error(JSON.stringify(checked.issues));
  return checked.form;
};
const modelOf = (def: unknown): BuilderModel => {
  const result = toModel(valid(def));
  if (!result.ok) throw new Error(result.reason);
  return result.model;
};
const bind = (id: string) => ({ $bindState: `/${id}` });

/** Uses every builder-editable detail: ids differing from fields, all conditions, props, help. */
const rich = {
  version: 1,
  fields: {
    // Field order differs from render order on purpose.
    memo: {
      type: "text",
      label: "連絡事項",
      help: "主催者だけが読めます",
      visibility: "organizer",
      required: false,
      maxLength: 300,
      multiline: true,
    },
    slots: {
      type: "perSlot.choice",
      label: "都合",
      visibility: "public",
      required: true,
      options: [
        { value: "ok", label: "可", score: 2 },
        { value: "if_needed", label: "調整", score: 1 },
        { value: "ng", label: "不可", score: -1 },
      ],
    },
    mode: {
      type: "singleChoice",
      label: "参加形式",
      visibility: "public",
      required: true,
      options: [
        { value: "online", label: "オンライン" },
        { value: "venue", label: "会場" },
      ],
    },
    food: {
      type: "multiChoice",
      label: "食事",
      visibility: "public",
      required: false,
      options: [
        { value: "meat", label: "肉" },
        { value: "fish", label: "魚" },
        { value: "veg", label: "野菜" },
      ],
      minSelected: 1,
      maxSelected: 2,
    },
    guests: {
      type: "number",
      label: "人数",
      visibility: "public",
      required: false,
      min: 1,
      max: 9,
      unit: "人",
    },
    agree: { type: "boolean", label: "同意する", visibility: "public", required: true },
  },
  ui: {
    root: "page",
    elements: {
      page: { type: "Stack", props: {}, children: ["intro", "dates", "how", "extra"] },
      intro: { type: "Text", props: { content: "回答をお願いします" } },
      dates: {
        type: "Section",
        props: { title: "候補日", description: "" },
        children: ["slot-input"],
      },
      "slot-input": { type: "SlotChoiceSelect", props: { value: bind("slots") } },
      how: {
        type: "Section",
        props: { title: "参加の詳細" },
        children: ["mode-input", "food-input", "venue-note"],
        visible: { $state: "/slots", anySlot: "ok" },
      },
      "mode-input": { type: "RadioGroup", props: { value: bind("mode") } },
      "food-input": {
        type: "CheckboxGroup",
        props: { value: bind("food") },
        visible: { $state: "/mode", eq: "venue" },
      },
      "venue-note": {
        type: "Text",
        props: { content: "会場は後日連絡します" },
        visible: { $state: "/food", in: ["meat", "fish"] },
      },
      extra: {
        type: "Section",
        props: { title: "その他" },
        children: ["guests-input", "agree-input", "memo-input"],
      },
      "guests-input": {
        type: "NumberInput",
        props: { value: bind("guests"), placeholder: "" },
        visible: { $state: "/mode", neq: "online" },
      },
      "agree-input": { type: "Checkbox", props: { value: bind("agree") } },
      "memo-input": {
        type: "TextArea",
        props: { value: bind("memo"), placeholder: "例：遅れて参加" },
        visible: { $state: "/agree", eq: true },
      },
    },
  },
};

describe("組み立て ⇔ 定義の変換（往復で情報を落とさない）", () => {
  it.each(FORM_TEMPLATES.filter((t) => t.form.version === 1).map((t) => [t.id, t.form] as const))(
    "テンプレート %s は組み立てで開け、同じJSONに戻る",
    (_id, form) => {
      const checked = valid(form);
      const result = toModel(checked);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(JSON.stringify(fromModel(result.model))).toBe(JSON.stringify(checked));
    },
  );
  it("全条件・説明・placeholder・別名の要素ID・項目の並び順を保ったまま往復する", () => {
    const checked = valid(rich);
    const model = modelOf(rich);
    const back = fromModel(model);
    // Byte-identical, including key order of fields and elements and empty strings.
    expect(JSON.stringify(back)).toBe(JSON.stringify(checked));
    expect(validateForm(back)).toEqual({ ok: true, form: checked });
    // Editing one label changes only that label.
    const edited = fromModel(
      updateNode<BuilderField>(model, "mode-input", (f) => ({
        ...f,
        field: { ...f.field, label: "形式" },
      })),
    );
    expect({ ...edited, fields: { ...edited.fields, mode: checked.fields.mode } }).toEqual(checked);
  });
  it("組み立てで表せない有効な定義はJSONだけで編集する（理由つき）", () => {
    const nestedSection = {
      ...STANDARD_FORM,
      ui: {
        root: "root",
        elements: {
          root: { type: "Stack", props: {}, children: ["outer"] },
          outer: { type: "Section", props: { title: "外" }, children: ["inner"] },
          inner: { type: "Section", props: { title: "内" }, children: ["availability"] },
          availability: { type: "SlotChoiceButtons", props: { value: bind("availability") } },
        },
      },
    };
    const nestedStack = {
      ...STANDARD_FORM,
      ui: {
        root: "root",
        elements: {
          root: { type: "Stack", props: {}, children: ["group"] },
          group: { type: "Stack", props: {}, children: ["availability"] },
          availability: { type: "SlotChoiceButtons", props: { value: bind("availability") } },
        },
      },
    };
    const sectionRoot = {
      ...STANDARD_FORM,
      ui: {
        root: "root",
        elements: {
          root: { type: "Section", props: { title: "回答" }, children: ["availability"] },
          availability: { type: "SlotChoiceButtons", props: { value: bind("availability") } },
        },
      },
    };
    for (const def of [nestedSection, nestedStack, sectionRoot]) {
      const result = toModel(valid(def));
      expect(result.ok).toBe(false);
      const evaluated = evaluateJson(JSON.stringify(def));
      expect(evaluated.kind).toBe("valid");
      if (evaluated.kind === "valid") expect(evaluated.jsonOnly).toMatch(/./);
      // JSON-only definitions are still created as written.
      const choice = choiceOf(evaluated);
      expect(choice.ok && choice.form).toEqual(def);
    }
  });
  it("計算項目のテンプレート（カレーランチ）はJSONで開き、そのまま作成できる", () => {
    const { source, applied } = templateSource("curry-lunch");
    expect(source.mode).toBe("json");
    if (source.mode !== "json") return;
    const evaluated = evaluateJson(source.text);
    expect(evaluated.kind).toBe("valid");
    if (evaluated.kind !== "valid") return;
    expect(evaluated.jsonOnly).toContain("計算項目");
    expect(canonical(evaluated.form)).toBe(applied);
    expect(choiceOf(evaluated)).toMatchObject({ ok: true, form: JSON.parse(source.text) });
    expect(templateSource("attendance").source.mode).toBe("builder");
  });
  it("version 1 以外は組み立てで開かない（v2 の計算項目などはJSONで扱う）", () => {
    const v2 = { ...valid(STANDARD_FORM), version: 2 } as unknown as FormDefinition;
    expect(toModel(v2)).toMatchObject({ ok: false });
  });
});

describe("JSONと組み立ては同じ validateForm で判定する", () => {
  const cases: [string, string][] = [
    ["壊れたJSON", "{ version: 1"],
    [
      "カタログ外の部品",
      JSON.stringify({
        ...STANDARD_FORM,
        ui: { root: "r", elements: { r: { type: "Html", props: {} } } },
      }),
    ],
    [
      "参照切れ",
      JSON.stringify({ ...STANDARD_FORM, ui: { ...STANDARD_FORM.ui, root: "missing" } }),
    ],
    ["正しい定義", JSON.stringify(rich)],
  ];
  it.each(cases)("%s", (_name, text) => {
    const evaluated = evaluateJson(text);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      expect(evaluated).toMatchObject({ kind: "invalid", issues: [{ path: "" }] });
      return;
    }
    const checked = validateForm(parsed);
    if (checked.ok) expect(evaluated).toMatchObject({ kind: "valid", form: checked.form });
    else expect(evaluated).toEqual({ kind: "invalid", issues: checked.issues });
  });
  it("組み立ての結果も validateForm の結果そのもの", () => {
    const model = modelOf(rich);
    const broken = updateNode<BuilderField>(model, "mode-input", (f) => ({
      ...f,
      field: { ...f.field, label: "" },
    }));
    const evaluated = evaluateModel(broken);
    expect(evaluated).toEqual({
      kind: "invalid",
      issues: (validateForm(fromModel(broken)) as { issues: unknown }).issues,
    });
    expect(choiceOf(evaluated).ok).toBe(false);
  });
});

describe("作成リクエスト（標準フォームの互換）", () => {
  const base = {
    title: "集まり",
    description: "",
    slots: [{ start: "2026-12-20T19:00", end: "2026-12-20T20:00" }],
    adminKey: "a".repeat(43),
    idempotencyKey: "00000000-0000-4000-8000-000000000000",
  };
  const legacy = {
    title: "集まり",
    description: "",
    slots: ["2026-12-20T19:00:00+09:00"],
    slotEnds: ["2026-12-20T20:00:00+09:00"],
    adminKey: "a".repeat(43),
    idempotencyKey: "00000000-0000-4000-8000-000000000000",
  };
  it("標準のまま作成すると form を送らず、旧画面と同じ本文・payloadになる", () => {
    const fromBuilder = choiceOf(evaluateModel(modelOf(STANDARD_FORM)));
    const fromJson = choiceOf(evaluateJson(JSON.stringify(STANDARD_FORM, null, 4)));
    for (const choice of [fromBuilder, fromJson]) {
      expect(choice).toMatchObject({ ok: true, form: undefined });
      const body = createBody({ ...base, form: choice.ok ? choice.form : undefined });
      expect(body).toEqual(legacy);
      expect(JSON.stringify(createSchema.parse(body))).toBe(
        JSON.stringify(createSchema.parse(legacy)),
      );
    }
  });
  it("標準以外は定義をそのまま form に入れ、サーバーの入力スキーマと検証を通る", () => {
    for (const t of FORM_TEMPLATES.filter((t) => t.id !== "standard" && t.form.version === 1)) {
      const choice = choiceOf(evaluateModel(modelOf(t.form)));
      expect(choice.ok && choice.form).toBeTruthy();
      const parsed = createSchema.parse(
        createBody({ ...base, form: choice.ok ? choice.form : undefined }),
      );
      expect(validateForm(parsed.form).ok).toBe(true);
    }
    expect(isStandardForm(valid(FORM_TEMPLATES.find((t) => t.id === "yes-no")!.form))).toBe(false);
  });
});

describe("組み立ての操作とガードレール", () => {
  it("項目・セクション・文章の追加と移動で有効な定義を作れる", () => {
    let model = modelOf(STANDARD_FORM);
    model = addSection(model);
    const section = model.blocks.at(-1)!.elementId;
    model = addField(model, "singleChoice", section);
    model = addField(model, "text");
    model = addField(model, "number");
    model = addField(model, "boolean", section);
    model = addField(model, "multiChoice");
    model = addText(model, section);
    expect(evaluateModel(model).kind).toBe("valid");
    const ids = renderList(model).map((n) => n.elementId);
    expect(new Set(ids).size).toBe(ids.length);
    const textId = renderList(model).find(
      (n) => n.kind === "field" && n.field.type === "text",
    )!.elementId;
    model = relocate(model, textId, section);
    model = moveNode(model, textId, -1);
    expect(evaluateModel(model).kind).toBe("valid");
  });
  it("主項目は削除できず、主項目を含むセクションも削除できない", () => {
    const model = modelOf(FORM_TEMPLATES.find((t) => t.id === "attendance")!.form);
    expect(removeNode(model, "availability")).toBe(model);
    expect(removeNode(model, "dates")).toBe(model);
    expect(renderList(removeNode(model, "details")).map((n) => n.elementId)).toEqual([
      "dates",
      "availability",
    ]);
  });
  it("条件に選べるのは前にある項目だけ。公開項目は主催者のみの項目を参照できない", () => {
    let model = modelOf(FORM_TEMPLATES.find((t) => t.id === "attendance")!.form);
    // dietary (organizer) comes before the new public field.
    model = addField(model, "text");
    const added = model.blocks.at(-1)!.elementId;
    expect(conditionTargets(model, added).map((t) => t.fieldId)).toEqual([
      "availability",
      "guests",
    ]);
    // With guests organizer-only, a public field may no longer reference it…
    model = updateNode<BuilderField>(model, "guests", (f) => ({
      ...f,
      field: { ...f.field, visibility: "organizer" },
    }));
    expect(conditionTargets(model, added).map((t) => t.fieldId)).toEqual(["availability"]);
    // …but an organizer-only field may.
    model = updateNode<BuilderField>(model, added, (f) => ({
      ...f,
      field: { ...f.field, visibility: "organizer" },
    }));
    expect(conditionTargets(model, added).map((t) => t.fieldId)).toEqual([
      "availability",
      "guests",
    ]);
    // Setting the condition the builder offered passes the shared validation.
    const withCondition = updateNode<BuilderField>(model, added, (f) => ({
      ...f,
      visible: { $state: "/guests", eq: 2 },
    }));
    expect(evaluateModel(withCondition).kind).toBe("valid");
    // A public field referencing an organizer-only one is rejected by validateForm too.
    const leaky = updateNode<BuilderField>(withCondition, added, (f) => ({
      ...f,
      field: { ...f.field, visibility: "public" },
    }));
    expect(evaluateModel(leaky).kind).toBe("invalid");
    // The primary and its section cannot be conditional.
    expect(conditionTargets(model, "availability")).toEqual([]);
    expect(conditionTargets(model, "dates")).toEqual([]);
    // Fields after the element are never offered.
    expect(conditionTargets(model, "guests").map((t) => t.fieldId)).toEqual(["availability"]);
  });
  it("並べ替えで条件が後ろの項目を参照すると検証エラーになり、その項目に表示される", () => {
    let model = modelOf(rich);
    model = moveNode(model, "how", -1);
    model = moveNode(model, "how", -1);
    const evaluated = evaluateModel(model);
    expect(evaluated.kind).toBe("invalid");
    if (evaluated.kind !== "invalid") return;
    const how = renderList(model).find((n) => n.elementId === "how")!;
    expect(
      issuesFor(evaluated.issues, how)
        .map((i) => i.message)
        .join(),
    ).toContain("前に表示");
  });
  it("項目数の上限で追加を止める", () => {
    let model = modelOf(STANDARD_FORM);
    for (let i = 0; i < MAX_EXTRA_FIELDS; i++) model = addField(model, "boolean");
    expect(canAddField(model)).toBe(false);
    expect(evaluateModel(model).kind).toBe("valid");
    expect(evaluateModel(addField(model, "boolean")).kind).toBe("invalid");
  });
});

describe("AI用の指示", () => {
  const prompt = aiFormPrompt("懇親会の出欠");
  it("カタログ・上限・規則・依頼を含む", () => {
    for (const type of COMPONENT_TYPES.filter((t) => t !== "ComputedValue"))
      expect(prompt).toContain(`- ${type}`);
    // Version 1 by default: no computed component.
    expect(prompt).not.toContain("- ComputedValue");
    expect(prompt).toContain('"version": 1');
    for (const n of [MAX_EXTRA_FIELDS, MAX_ELEMENTS, MAX_DEPTH, MAX_FORM_BYTES, MAX_ANSWER_BYTES])
      expect(prompt).toContain(String(n));
    for (const word of ["$bindState", "anySlot", "organizer", "create_poll", "懇親会の出欠"])
      expect(prompt).toContain(word);
    expect(Object.keys(CATALOG)).toEqual(COMPONENT_TYPES);
  });
  it("例のJSONは create_poll と作成画面が受け付ける定義そのもの", () => {
    const example = JSON.parse(
      prompt.slice(prompt.indexOf("## 正しい例")).replace(/^[^\n]*\n/, ""),
    );
    expect(example).toEqual(JSON.parse(JSON.stringify(AI_PROMPT_EXAMPLE)));
    expect(validateForm(example).ok).toBe(true);
    expect(
      createSchema.safeParse({
        title: "t",
        slots: ["2026-12-20T19:00:00+09:00"],
        adminKey: "a".repeat(43),
        idempotencyKey: "00000000-0000-4000-8000-000000000000",
        form: example,
      }).success,
    ).toBe(true);
    expect(evaluateJson(JSON.stringify(example)).kind).toBe("valid");
  });
  it("計算項目を選ぶと version 2 の規則とカレーランチの例を含み、例はJSONだけで作成できる", () => {
    const v2 = aiFormPrompt("ランチ注文の合計", { computed: true });
    for (const type of COMPONENT_TYPES) expect(v2).toContain(`- ${type}`);
    for (const word of [
      '"version": 2',
      "selectedPrice",
      "ifHidden",
      "decimalPlaces",
      "pricing",
      "$computed",
    ])
      expect(v2).toContain(word);
    const example = JSON.parse(v2.slice(v2.indexOf("## 正しい例")).replace(/^[^\n]*\n/, ""));
    expect(example).toEqual(JSON.parse(JSON.stringify(AI_PROMPT_COMPUTED_EXAMPLE)));
    expect(validateForm(example).ok).toBe(true);
    const evaluated = evaluateJson(JSON.stringify(example));
    expect(evaluated.kind).toBe("valid");
    if (evaluated.kind === "valid") expect(evaluated.jsonOnly).toContain("計算項目");
    expect(choiceOf(evaluated)).toMatchObject({ ok: true, form: example });
  });
});

describe("作成画面の入口", () => {
  it("初期表示は標準テンプレートの組み立てとプレビュー・公開範囲", () => {
    const html = renderToStaticMarkup(
      createElement(FormBuilder, { candidates: [], onChange: () => {}, disabled: false }),
    );
    expect(html).toContain("回答フォーム");
    for (const t of FORM_TEMPLATES) expect(html).toContain(t.name);
    expect(html).toContain("組み立て");
    expect(html).toContain("JSONで編集");
    expect(html).toContain("AI用の指示をコピー");
    expect(html).toContain("プレビュー");
    expect(html).toContain("例の候補日時");
    expect(html).toContain("リンクを知っている人");
  });
});
