import { describe, expect, it } from "vitest";
import {
  FORM_TEMPLATES,
  STANDARD_FORM,
  currentValues,
  decodeStoredValues,
  encodeAnswer,
  legacySlotIds,
  normalizeAnswer,
  readStoredAnswer,
  redactValues,
  resolveSlotIds,
  summarize,
  unansweredSlotIds,
  validateForm,
  type AnswerValues,
  type FormDefinition,
} from "../shared/form";

const template = (id: string) => FORM_TEMPLATES.find((t) => t.id === id)!.form;
const attendance = template("attendance");

describe("保存形式と旧形式の読み替え", () => {
  it('v2 は {"v":2,"values":…} で保存し、そのまま読み戻せる', () => {
    const values = { availability: { s0: "yes", s1: "no" } };
    const raw = encodeAnswer(values);
    expect(raw).toBe('{"v":2,"values":{"availability":{"s0":"yes","s1":"no"}}}');
    expect(decodeStoredValues(raw, "availability")).toEqual(values);
    expect(readStoredAnswer(STANDARD_FORM, ["s0", "s1"], raw)).toEqual(values);
  });
  it("slot_ids が NULL の日程は s0…s{n-1}、旧位置配列は {s{i}: a[i]}", () => {
    expect(legacySlotIds(3)).toEqual(["s0", "s1", "s2"]);
    expect(resolveSlotIds(null, 2)).toEqual(["s0", "s1"]);
    expect(resolveSlotIds('["s1","kAbCdEfGh12"]', 2)).toEqual(["s1", "kAbCdEfGh12"]);
    expect(readStoredAnswer(STANDARD_FORM, legacySlotIds(3), '["yes","maybe","no"]')).toEqual({
      availability: { s0: "yes", s1: "maybe", s2: "no" },
    });
  });
  it("削除された候補の回答を除き、新しい候補は未回答のまま返す", () => {
    // s1 was deleted, kNew1234567 was added after the legacy row was written.
    const ids = ["s0", "s2", "kNew1234567"];
    const legacy = readStoredAnswer(STANDARD_FORM, ids, '["yes","maybe","no"]');
    expect(legacy).toEqual({ availability: { s0: "yes", s2: "no" } });
    expect(unansweredSlotIds(STANDARD_FORM, ids, legacy)).toEqual(["kNew1234567"]);
    const v2 = readStoredAnswer(
      STANDARD_FORM,
      ids,
      encodeAnswer({ availability: { s0: "no", s1: "yes", s2: "maybe" } }),
    );
    expect(v2).toEqual({ availability: { s0: "no", s2: "maybe" } });
    // Editing such a row requires an explicit answer on the new slot (R22).
    expect(normalizeAnswer(STANDARD_FORM, ids, v2).ok).toBe(false);
    expect(
      normalizeAnswer(STANDARD_FORM, ids, {
        availability: { ...(v2.availability as object), kNew1234567: "yes" },
      }).ok,
    ).toBe(true);
  });
  it("候補の削除で条件が偽になった値を表示・集計から外す", () => {
    const raw = encodeAnswer({
      availability: { s0: "no", s1: "yes" },
      guests: 3,
      dietary: "えび",
    });
    expect(readStoredAnswer(attendance, ["s0", "s1"], raw)).toEqual({
      availability: { s0: "no", s1: "yes" },
      guests: 3,
      dietary: "えび",
    });
    expect(readStoredAnswer(attendance, ["s0"], raw)).toEqual({ availability: { s0: "no" } });
  });
  it("定義にない項目・合わない値・継承プロパティを読まない", () => {
    const stored = Object.assign(Object.create({ guests: 4 }), {
      availability: { s0: "yes", s1: "bad", constructor: "yes" },
      extra: "x",
      dietary: 5,
    }) as AnswerValues;
    expect(currentValues(attendance, ["s0", "s1"], stored)).toEqual({
      availability: { s0: "yes" },
    });
    expect(() => decodeStoredValues('{"v":3}', "availability")).toThrow(/読み取れません/);
    expect(() => decodeStoredValues("null", "availability")).toThrow();
  });
});

describe("秘匿（redactValues）", () => {
  const values = { availability: { s0: "yes" }, guests: 2, dietary: "えび" };
  it("public は主催者のみの項目を除き、主催者と本人には全項目を返す", () => {
    expect(redactValues(attendance, values, "public")).toEqual({
      availability: { s0: "yes" },
      guests: 2,
    });
    expect(redactValues(attendance, values, "organizer")).toEqual(values);
    expect(redactValues(attendance, values, "self")).toEqual(values);
    expect(JSON.stringify(redactValues(attendance, values, "public"))).not.toContain("えび");
  });
});

describe("集計（summarize）", () => {
  const ids = ["s0", "s1", "s2"];
  it("候補ごとの選択肢別人数・スコア合計・最多（○の数を保つ）、未回答は数えない", () => {
    const responses = [
      { availability: { s0: "yes", s1: "yes", s2: "maybe" } },
      { availability: { s0: "yes", s1: "no", s2: "no" } },
      { availability: { s0: "maybe", s1: "maybe" } },
    ];
    const s = summarize(STANDARD_FORM, ids, responses);
    expect(s.primary.map((x) => [x.slotId, x.score, x.best, x.answered, x.unanswered])).toEqual([
      ["s0", 2, true, 3, 0],
      ["s1", 1, false, 3, 0],
      ["s2", 0, false, 2, 1],
    ]);
    expect(s.primary[0]!.counts).toEqual([
      { value: "yes", label: "○", count: 2 },
      { value: "maybe", label: "△", count: 1 },
      { value: "no", label: "×", count: 0 },
    ]);
    expect(s.fields).toEqual([]);
  });
  it("同点はすべて最多、最上位の選択肢が0人なら最多なし", () => {
    const tie = summarize(
      STANDARD_FORM,
      ["s0", "s1"],
      [{ availability: { s0: "yes", s1: "yes" } }],
    );
    expect(tie.primary.map((x) => x.best)).toEqual([true, true]);
    const none = summarize(
      STANDARD_FORM,
      ["s0", "s1"],
      [{ availability: { s0: "maybe", s1: "no" } }],
    );
    expect(none.primary.map((x) => x.best)).toEqual([false, false]);
    expect(summarize(STANDARD_FORM, ["s0"], []).primary[0]).toMatchObject({
      score: 0,
      best: false,
    });
    const five = template("five-scale");
    const scaled = summarize(
      five,
      ["s0", "s1"],
      [{ preference: { s0: "4", s1: "5" } }, { preference: { s0: "4", s1: "1" } }],
    );
    expect(scaled.primary.map((x) => [x.score, x.best])).toEqual([
      [8, false],
      [6, false],
    ]);
    const scaledTop = summarize(
      five,
      ["s0", "s1"],
      [{ preference: { s0: "5", s1: "4" } }, { preference: { s0: "3", s1: "3" } }],
    );
    expect(scaledTop.primary.map((x) => [x.score, x.best])).toEqual([
      [8, true],
      [7, false],
    ]);
  });
  it("公開項目の集計（選択の人数・数値の合計・text 一覧・チェック数）、主催者のみは含めない", () => {
    const r = validateForm({
      version: 1,
      fields: {
        availability: STANDARD_FORM.fields.availability,
        format: template("format").fields.format,
        topics: {
          type: "multiChoice",
          label: "話題",
          visibility: "public",
          options: [
            { value: "a", label: "A" },
            { value: "b", label: "B" },
          ],
        },
        guests: attendance.fields.guests,
        note: { type: "text", label: "一言", visibility: "public", maxLength: 50 },
        car: { type: "boolean", label: "車", visibility: "public" },
        secret: { type: "text", label: "秘密", visibility: "organizer", maxLength: 50 },
      },
      ui: {
        root: "root",
        elements: {
          root: {
            type: "Stack",
            props: {},
            children: ["availability", "format", "topics", "guests", "note", "car", "secret"],
          },
          availability: {
            type: "SlotChoiceButtons",
            props: { value: { $bindState: "/availability" } },
          },
          format: { type: "Select", props: { value: { $bindState: "/format" } } },
          topics: { type: "CheckboxGroup", props: { value: { $bindState: "/topics" } } },
          guests: { type: "NumberInput", props: { value: { $bindState: "/guests" } } },
          note: { type: "TextInput", props: { value: { $bindState: "/note" } } },
          car: { type: "Checkbox", props: { value: { $bindState: "/car" } } },
          secret: { type: "TextInput", props: { value: { $bindState: "/secret" } } },
        },
      },
    });
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    const form: FormDefinition = r.form;
    const s = summarize(
      form,
      ["s0"],
      [
        {
          availability: { s0: "yes" },
          format: "venue",
          topics: ["a", "b"],
          guests: 2,
          note: "楽しみ",
          car: true,
          secret: "x",
        },
        { availability: { s0: "no" }, format: "online", topics: ["b"], guests: 3, car: false },
        { availability: { s0: "maybe" } },
      ],
    );
    expect(s.fields).toEqual([
      {
        fieldId: "format",
        label: "参加形式",
        type: "singleChoice",
        counts: [
          { value: "online", label: "オンライン", count: 1 },
          { value: "venue", label: "会場", count: 1 },
        ],
      },
      {
        fieldId: "topics",
        label: "話題",
        type: "multiChoice",
        counts: [
          { value: "a", label: "A", count: 1 },
          { value: "b", label: "B", count: 2 },
        ],
      },
      { fieldId: "guests", label: "参加人数（本人を含む）", type: "number", count: 2, sum: 5 },
      { fieldId: "note", label: "一言", type: "text", values: ["楽しみ"] },
      { fieldId: "car", label: "車", type: "boolean", count: 2, checked: 1 },
    ]);
    expect(JSON.stringify(s)).not.toContain("secret");
  });
});
