import { describe, expect, it } from "vitest";
import {
  STANDARD_FORM,
  answerJsonSchema,
  answerSchema,
  evaluateVisibility,
  legacyAnswersToValues,
  normalizeAnswer,
  validateForm,
  type FormDefinition,
} from "../shared/form";

const bind = (fieldId: string) => ({ $bindState: `/${fieldId}` });
function richForm(): FormDefinition {
  const r = validateForm({
    version: 1,
    fields: {
      availability: {
        type: "perSlot.choice",
        label: "参加できますか",
        visibility: "public",
        options: [
          { value: "yes", label: "○", score: 2 },
          { value: "maybe", label: "△", score: 1 },
          { value: "no", label: "×", score: 0 },
        ],
      },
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
      guests: {
        type: "number",
        label: "人数",
        visibility: "public",
        required: true,
        min: 1,
        max: 10,
      },
      topics: {
        type: "multiChoice",
        label: "話したいこと",
        visibility: "public",
        options: [
          { value: "a", label: "A" },
          { value: "b", label: "B" },
          { value: "c", label: "C" },
        ],
        maxSelected: 2,
      },
      note: { type: "text", label: "ひとこと", visibility: "public", maxLength: 20 },
      agree: { type: "boolean", label: "規約に同意する", visibility: "public", required: true },
      allergy: {
        type: "text",
        label: "アレルギー",
        visibility: "organizer",
        required: true,
        maxLength: 100,
        multiline: true,
      },
    },
    ui: {
      root: "root",
      elements: {
        root: { type: "Stack", props: {}, children: ["dates", "details", "extra"] },
        dates: { type: "Section", props: { title: "候補" }, children: ["availability"] },
        availability: { type: "SlotChoiceButtons", props: { value: bind("availability") } },
        details: {
          type: "Section",
          props: { title: "詳細" },
          children: ["format", "guests"],
          visible: { $state: "/availability", anySlot: "yes" },
        },
        format: { type: "RadioGroup", props: { value: bind("format") } },
        guests: {
          type: "NumberInput",
          props: { value: bind("guests") },
          visible: { $state: "/format", eq: "venue" },
        },
        extra: { type: "Stack", props: {}, children: ["topics", "note", "agree", "allergy"] },
        topics: { type: "CheckboxGroup", props: { value: bind("topics") } },
        note: { type: "TextInput", props: { value: bind("note") } },
        agree: { type: "Checkbox", props: { value: bind("agree") } },
        allergy: {
          type: "TextArea",
          props: { value: bind("allergy") },
          visible: { $state: "/topics", in: ["c"] },
        },
      },
    },
  });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.form;
}
const slots = ["s0", "s1"];
const form = richForm();
const errorsOf = (input: unknown, f = form, ids = slots) => {
  const r = normalizeAnswer(f, ids, input);
  if (r.ok) throw new Error("accepted");
  return r.errors.join("\n");
};

describe("条件の評価", () => {
  it("描画順に1回で連鎖を解決し、祖先が非表示なら子も非表示", () => {
    const v = evaluateVisibility(
      form,
      { availability: { s0: "yes", s1: "no" }, format: "venue", topics: ["c"] },
      slots,
    );
    expect(Object.fromEntries(v.fields)).toEqual({
      availability: true,
      format: true,
      guests: true,
      topics: true,
      note: true,
      agree: true,
      allergy: true,
    });
    // No ○ → the section hides; guests is hidden even though format still says venue.
    const hidden = evaluateVisibility(
      form,
      { availability: { s0: "no", s1: "no" }, format: "venue" },
      slots,
    );
    expect(hidden.elements.get("details")).toBe(false);
    expect(hidden.fields.get("format")).toBe(false);
    expect(hidden.fields.get("guests")).toBe(false);
    expect(hidden.fields.get("allergy")).toBe(false);
  });
  it("参照先が非表示か値なしなら eq/in/anySlot は偽・neq は真", () => {
    const def = structuredClone(form);
    def.ui.elements.note!.visible = { $state: "/guests", neq: 3 };
    def.ui.elements.agree!.visible = { $state: "/guests", eq: 3 };
    // guests hidden (format online) although a stale value 3 is present.
    const v = evaluateVisibility(
      def,
      { availability: { s0: "yes", s1: "yes" }, format: "online", guests: 3 },
      slots,
    );
    expect(v.fields.get("guests")).toBe(false);
    expect(v.fields.get("note")).toBe(true);
    expect(v.fields.get("agree")).toBe(false);
    // topics has no value → in is false.
    expect(evaluateVisibility(form, { topics: [] }, slots).fields.get("allergy")).toBe(false);
  });
  it("anySlot は現在の候補だけを見る", () => {
    const values = { availability: { s0: "no", gone: "yes" } };
    expect(evaluateVisibility(form, values, ["s0"]).fields.get("format")).toBe(false);
    expect(evaluateVisibility(form, values, ["s0", "gone"]).fields.get("format")).toBe(true);
  });
  it("constructor などの名前の値を継承プロパティと取り違えない", () => {
    expect(evaluateVisibility(form, {}, slots).fields.get("format")).toBe(false);
    expect(
      evaluateVisibility(form, Object.create({ availability: { s0: "yes" } }), slots).fields.get(
        "format",
      ),
    ).toBe(false);
  });
});

describe("回答の検証（normalizeAnswer）", () => {
  const full = {
    availability: { s0: "yes", s1: "no" },
    format: "venue",
    guests: 2,
    topics: ["a", "c"],
    note: "  よろしく  ",
    agree: true,
    allergy: "えび\nかに",
  };
  it("正常な回答を受け付け、text を trim し、定義の順に並べる", () => {
    expect(normalizeAnswer(form, slots, full)).toEqual({
      ok: true,
      values: { ...full, note: "よろしく" },
    });
  });
  it("非表示の項目の値は型が合わなくても検証せずに捨てる", () => {
    const r = normalizeAnswer(form, slots, {
      availability: { s0: "no", s1: "no" },
      format: "bus",
      guests: "many",
      topics: ["b"],
      agree: true,
    });
    expect(r).toEqual({
      ok: true,
      values: { availability: { s0: "no", s1: "no" }, topics: ["b"], agree: true },
    });
  });
  it("非表示の項目の値を捨て、必須にもしない", () => {
    const r = normalizeAnswer(form, slots, {
      availability: { s0: "no", s1: "maybe" },
      format: "venue",
      guests: 5,
      topics: ["a"],
      allergy: "秘密",
      agree: true,
    });
    expect(r).toEqual({
      ok: true,
      values: { availability: { s0: "no", s1: "maybe" }, topics: ["a"], agree: true },
    });
  });
  it("主項目は全候補に明示回答が必要（未選択を×で補わない）", () => {
    expect(errorsOf({ ...full, availability: { s0: "yes" } })).toMatch(
      /「参加できますか」はすべての候補に回答してください/,
    );
    expect(errorsOf({ ...full, availability: { s0: "yes", s1: "" } })).toMatch(
      /yes・maybe・no から/,
    );
    expect(errorsOf({ ...full, availability: { s0: "yes", s1: "no", s2: "no" } })).toMatch(
      /存在しない候補（s2）/,
    );
    expect(errorsOf({ ...full, availability: ["yes", "no"] })).toMatch(/候補IDごとの選択/);
    expect(errorsOf({ format: "online" })).toMatch(/すべての候補に回答/);
  });
  it("必須の欠落（表示中のときだけ）・boolean はチェック必須・空文字は未回答", () => {
    expect(errorsOf({ ...full, format: undefined })).toMatch(/「参加形式」を選んでください/);
    expect(errorsOf({ ...full, format: null })).toMatch(/「参加形式」を選んでください/);
    expect(errorsOf({ ...full, guests: null })).toMatch(/「人数」を入力してください/);
    expect(errorsOf({ ...full, agree: false })).toMatch(/「規約に同意する」にチェックしてください/);
    expect(errorsOf({ ...full, agree: undefined })).toMatch(/チェックしてください/);
    expect(errorsOf({ ...full, allergy: "   \n " })).toMatch(/「アレルギー」を入力してください/);
    const r = normalizeAnswer(form, slots, {
      ...full,
      note: "   ",
      topics: ["a"],
      allergy: undefined,
    });
    expect(r.ok && r.values).toEqual({
      availability: full.availability,
      format: "venue",
      guests: 2,
      topics: ["a"],
      agree: true,
    });
  });
  it("選択肢外・型違い・上限超過・定義にない項目を拒否", () => {
    expect(errorsOf({ ...full, format: "bus" })).toMatch(/「参加形式」は online・venue から/);
    expect(errorsOf({ ...full, guests: 11 })).toMatch(/「人数」は1〜10の整数/);
    expect(errorsOf({ ...full, guests: 1.5 })).toMatch(/整数/);
    expect(errorsOf({ ...full, guests: "2" })).toMatch(/整数/);
    expect(errorsOf({ ...full, topics: ["a", "b", "c"] })).toMatch(/1〜2個選んで/);
    expect(errorsOf({ ...full, topics: ["a", "a"] })).toMatch(/重複/);
    expect(errorsOf({ ...full, topics: ["z"] })).toMatch(/a・b・c から/);
    expect(errorsOf({ ...full, note: "あ".repeat(21) })).toMatch(/20字以内/);
    expect(errorsOf({ ...full, note: "改行\nあり" })).toMatch(/改行や制御文字/);
    expect(errorsOf({ ...full, allergy: "a\u0000b" })).toMatch(/制御文字/);
    expect(errorsOf({ ...full, note: "\ud800" })).toMatch(/不正な文字/);
    expect(errorsOf({ ...full, agree: "true" })).toMatch(/true か false/);
    expect(errorsOf({ ...full, unknown: 1 })).toMatch(/定義にない項目です: unknown/);
    expect(errorsOf(null)).toMatch(/オブジェクト/);
    expect(errorsOf([])).toMatch(/オブジェクト/);
  });
  it("constructor・__proto__ という項目・値を拒否し、プロトタイプを汚さない", () => {
    expect(errorsOf({ ...full, constructor: "x" })).toMatch(/定義にない項目です: constructor/);
    expect(
      errorsOf(JSON.parse(`{"__proto__":{"polluted":1},"availability":{"s0":"yes","s1":"no"}}`)),
    ).toMatch(/定義にない項目/);
    expect(errorsOf({ ...full, format: "constructor" })).toMatch(/online・venue から/);
    expect(
      errorsOf({ ...full, availability: { s0: "yes", s1: "no", constructor: "yes" } }),
    ).toMatch(/存在しない候補（constructor）/);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it("constructor という項目ID・候補ID・選択肢の値を通常どおり扱う", () => {
    const r = validateForm({
      version: 1,
      fields: {
        constructor: {
          type: "perSlot.choice",
          label: "主",
          visibility: "public",
          options: [
            { value: "constructor", label: "A", score: 1 },
            { value: "__proto__", label: "B", score: 0 },
          ],
        },
      },
      ui: {
        root: "root",
        elements: { root: { type: "SlotChoiceSelect", props: { value: bind("constructor") } } },
      },
    });
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    const ok = normalizeAnswer(r.form, ["constructor", "toString"], {
      constructor: { constructor: "__proto__", toString: "constructor" },
    });
    expect(ok).toEqual({
      ok: true,
      values: { constructor: { constructor: "__proto__", toString: "constructor" } },
    });
    expect(normalizeAnswer(r.form, ["constructor"], {}).ok).toBe(false);
  });
});

describe("旧形式の answers 配列", () => {
  it("現在の候補順で主項目に割り当て、同じ検証を通す", () => {
    const ids = ["s0", "k1234567890", "s2"];
    const r = legacyAnswersToValues(STANDARD_FORM, ids, ["yes", "maybe", "no"]);
    expect(r).toEqual({
      ok: true,
      values: { availability: { s0: "yes", k1234567890: "maybe", s2: "no" } },
    });
    if (r.ok) expect(normalizeAnswer(STANDARD_FORM, ids, r.values).ok).toBe(true);
    expect(legacyAnswersToValues(STANDARD_FORM, ids, ["yes", "no"])).toEqual({
      ok: false,
      errors: ["すべての候補に回答してください。"],
    });
    expect(legacyAnswersToValues(STANDARD_FORM, ids, "yes").ok).toBe(false);
    const bad = legacyAnswersToValues(STANDARD_FORM, ["s0"], ["ok"]);
    expect(bad.ok && normalizeAnswer(STANDARD_FORM, ["s0"], bad.values).ok).toBe(false);
  });
});

describe("回答スキーマ（zod と JSON Schema）", () => {
  it("eval を使わず組み立て、常に表示される必須項目だけを required にする", () => {
    const schema = answerJsonSchema(form, slots) as {
      properties: Record<string, { anyOf?: unknown[]; properties?: unknown; required?: string[] }>;
      required: string[];
      additionalProperties: boolean;
    };
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(["availability", "agree"]);
    expect(schema.properties.availability!.required).toEqual(["s0", "s1"]);
    expect(Object.keys(schema.properties)).toEqual([
      "availability",
      "format",
      "guests",
      "topics",
      "note",
      "agree",
      "allergy",
    ]);
    expect(JSON.stringify(schema.properties.format)).toContain('"enum":["online","venue"]');
    expect(
      answerSchema(STANDARD_FORM, ["s0"]).safeParse({ availability: { s0: "yes" } }).success,
    ).toBe(true);
  });
});
