import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CURRY_LUNCH_FORM, FORM_TEMPLATES, STANDARD_FORM } from "../shared/form";
import {
  checkDraft,
  draftFromValues,
  draftValues,
  primaryList,
  publicDraft,
  reconcileDraft,
  usesMarkPicker,
  withPrimaryList,
} from "../pages/_answer-draft";
import { AnswerFields } from "../pages/_answer-form";
import { AnswerResults } from "../pages/_answer-results";
import { pickerCandidates, removedSlotIds, sameSlots, slotRequest } from "../pages/_slot-edit";

const template = (id: string) => FORM_TEMPLATES.find((t) => t.id === id)!.form;
const at = (date: string, time: string) => `${date}T${time}:00+09:00`;

describe("回答の入力状態（候補ID）", () => {
  it("カレンダーの位置配列と候補IDの入力を相互に変換する", () => {
    const ids = ["s0", "kAAAAAAAAAA", "s2"];
    const draft = withPrimaryList(STANDARD_FORM, ids, {}, ["yes", "", "no"]);
    expect(draft).toEqual({ availability: { s0: "yes", s2: "no" } });
    expect(primaryList(STANDARD_FORM, ids, draft)).toEqual(["yes", "", "no"]);
  });
  it("再読み込み・409の後は残った候補の入力を保ち、削除した候補を捨て、新しい候補は未回答", () => {
    const draft = { availability: { s0: "yes", s1: "maybe", s2: "no" }, memo: "keep" };
    const next = reconcileDraft(STANDARD_FORM, ["s0", "kNEWNEWNEW1", "s2"], draft);
    expect(next).toEqual({ availability: { s0: "yes", s2: "no" }, memo: "keep" });
    expect(primaryList(STANDARD_FORM, ["s0", "kNEWNEWNEW1", "s2"], next)).toEqual([
      "yes",
      "",
      "no",
    ]);
  });
  it("数値は入力の文字のまま持ち、送信時に整数へ変換して共通の検証を通す", () => {
    const form = template("attendance");
    const ids = ["s0"];
    const draft = draftFromValues(form, { availability: { s0: "yes" }, guests: 2 });
    expect(draft).toEqual({ availability: { s0: "yes" }, guests: "2" });
    expect(draftValues(form, { ...draft, guests: "２" })).toMatchObject({ guests: 2 });
    expect(checkDraft(form, ids, draft)).toEqual({
      ok: true,
      values: { availability: { s0: "yes" }, guests: 2 },
    });
    const bad = checkDraft(form, ids, { ...draft, guests: "1.5" });
    expect(bad.ok).toBe(false);
    // Hidden (no ○) fields are not sent and not required.
    expect(
      checkDraft(form, ids, { availability: { s0: "no" }, guests: "", dietary: "secret" }),
    ).toEqual({ ok: true, values: { availability: { s0: "no" } } });
    expect(checkDraft(form, ids, { availability: {} }).ok).toBe(false);
  });
  it("プレビューの入力チェックも、適用される計算が0除算なら失敗する", () => {
    const form = structuredClone(CURRY_LUNCH_FORM);
    form.computed.per_person!.expr = {
      op: "divide",
      args: [{ literal: 1 }, { op: "subtract", args: [{ field: "party_size" }, { literal: 2 }] }],
    };
    const result = checkDraft(form, ["s0"], {
      attendance: { s0: "yes" },
      curry: "keema",
      spice: "5",
      party_size: "2",
    });
    expect(result).toEqual({
      ok: false,
      errors: [expect.stringContaining("0で割る計算になります")],
    });
  });
  it("公開用の入力から主催者のみの項目を除く", () => {
    const form = template("attendance");
    expect(publicDraft(form, { availability: { s0: "yes" }, guests: "1", dietary: "x" })).toEqual({
      availability: { s0: "yes" },
      guests: "1",
    });
  });
  it("○△×・○×はカレンダー、5段階などは候補ごとのリスト", () => {
    expect(usesMarkPicker(STANDARD_FORM)).toBe(true);
    expect(usesMarkPicker(template("yes-no"))).toBe(true);
    expect(usesMarkPicker(template("five-scale"))).toBe(false);
  });
});

describe("定義からの回答フォーム描画", () => {
  const slots = [
    { id: "s0", start: at("2026-12-14", "19:00"), end: at("2026-12-14", "21:00") },
    { id: "kAAAAAAAAAA", start: at("2026-12-15", "19:00"), end: at("2026-12-15", "21:00") },
  ];
  const render = (form = STANDARD_FORM, draft = {}) =>
    renderToStaticMarkup(
      createElement(AnswerFields, {
        form,
        slots,
        draft,
        onChange: () => {},
        showMissing: true,
      }),
    );
  it("標準の定義は従来のカレンダーと「未回答をすべて×にする」を描く", () => {
    const html = render();
    expect(html).toContain("answer-calendar");
    expect(html).toContain("未回答をすべて×にする");
  });
  it("○×はカレンダーで△と一括×以外を描かない", () => {
    const html = render(template("yes-no"));
    expect(html).toContain("answer-calendar");
    expect(html).not.toContain("調整");
    expect(html).toContain("未回答をすべて×にする");
  });
  it("5段階は候補ごとのプルダウンで、新しい候補は未回答", () => {
    const html = render(template("five-scale"), { preference: { s0: "5" } });
    expect(html).not.toContain("answer-calendar");
    expect(html.match(/<select/g)).toHaveLength(2);
    expect(html).toContain("5 最適");
    expect(html).toContain("未回答");
    expect(html).toContain("回答済み <strong>1</strong> / 2");
  });
  it("必須のチェックを外すと、最初の未回答へ移動するための目印が付く", () => {
    const form = structuredClone(STANDARD_FORM);
    form.fields.agree = { type: "boolean", label: "同意", required: true, visibility: "public" };
    form.ui.elements.root!.children!.push("agree");
    form.ui.elements.agree = { type: "Checkbox", props: { value: { $bindState: "/agree" } } };
    expect(
      render(form, { availability: { s0: "yes", kAAAAAAAAAA: "yes" }, agree: false }),
    ).toContain('data-missing="true"');
  });
  it("条件付きの項目は条件を満たすまで描かず、主催者のみの項目に印を付ける", () => {
    const form = template("attendance");
    expect(render(form, { availability: { s0: "no" } })).not.toContain("参加人数");
    const html = render(form, { availability: { s0: "yes" }, dietary: "えび" });
    expect(html).toContain("参加人数");
    expect(html).toContain("食事の配慮");
    expect(html).toContain("主催者のみ");
    expect(html).toContain("えび");
  });
});

describe("候補の編集リクエスト", () => {
  const current = {
    slots: [at("2026-12-14", "19:00"), at("2026-12-15", "19:00")],
    slotEnds: [at("2026-12-14", "21:00"), at("2026-12-15", "21:00")],
    slotIds: ["s0", "kAAAAAAAAAA"],
  };
  it("開始・終了が一致する候補は元のIDと保存値を送り、変えた候補はIDなし（削除＋追加）", () => {
    const picked = pickerCandidates(current);
    expect(picked).toEqual([
      { start: "2026-12-14T19:00", end: "2026-12-14T21:00" },
      { start: "2026-12-15T19:00", end: "2026-12-15T21:00" },
    ]);
    const changed = [
      picked[0]!,
      { start: "2026-12-15T19:00", end: "2026-12-15T22:00" },
      { start: "2026-12-10T10:00", end: "2026-12-10T11:00" },
    ];
    const body = slotRequest(current, changed);
    expect(body).toEqual([
      { start: "2026-12-10T10:00:00+09:00", end: "2026-12-10T11:00:00+09:00" },
      { id: "s0", start: current.slots[0], end: current.slotEnds[0] },
      { start: "2026-12-15T19:00:00+09:00", end: "2026-12-15T22:00:00+09:00" },
    ]);
    expect(removedSlotIds(current, body)).toEqual(["kAAAAAAAAAA"]);
  });
  it("終了時刻のない日程では、元の開始時刻とIDを保ち、追加分にも終了時刻を付けない", () => {
    const startOnly = { slots: current.slots, slotIds: current.slotIds };
    const picked = pickerCandidates(startOnly);
    expect(picked[0]).toEqual({ start: "2026-12-14T19:00", end: "2026-12-14T19:00" });
    const body = slotRequest(startOnly, [
      picked[0]!,
      { start: "2026-12-16T19:00", end: "2026-12-16T19:00" },
    ]);
    expect(body).toEqual([
      { id: "s0", start: current.slots[0] },
      { start: at("2026-12-16", "19:00") },
    ]);
    expect(removedSlotIds(startOnly, body)).toEqual(["kAAAAAAAAAA"]);
    expect(sameSlots(startOnly, slotRequest(startOnly, picked))).toBe(true);
  });
  it("削除してから同じ日時を追加し直しても元のIDを付ける", () => {
    const readded = [
      { start: "2026-12-15T19:00", end: "2026-12-15T21:00" },
      { start: "2026-12-14T19:00", end: "2026-12-14T21:00" },
    ];
    const body = slotRequest(current, readded);
    expect(body.map((s) => s.id)).toEqual(["s0", "kAAAAAAAAAA"]);
    expect(removedSlotIds(current, body)).toEqual([]);
    expect(sameSlots(current, body)).toBe(true);
  });
});

describe("読み取り専用の集計表示", () => {
  const base = {
    id: "p",
    title: "t",
    description: "",
    slots: [at("2026-12-14", "19:00"), at("2026-12-15", "19:00")],
    slotIds: ["s0", "kNEWNEWNEW1"],
    status: "open",
    selectedSlot: null,
    revision: 1,
    createdAt: "2026-12-01T00:00:00Z",
  };
  const show = (poll: Parameters<typeof AnswerResults>[0]["poll"], organizerView: boolean) =>
    renderToStaticMarkup(
      createElement(AnswerResults, {
        poll,
        organizerView,
        editKey: () => "",
        onEdit: () => {},
      }),
    );
  it("標準の定義は従来どおり「参加できる」と最多を示し、追加された候補は未回答", () => {
    const html = show(
      {
        ...base,
        form: STANDARD_FORM,
        responses: [
          {
            id: "r1",
            name: "A",
            comment: "",
            answers: ["yes", ""],
            values: { availability: { s0: "yes" } },
            revision: 0,
          },
        ],
      },
      false,
    );
    expect(html).toContain("参加できる");
    expect(html).toContain("最多");
    expect(html).toContain("未回答 1");
    expect(html).not.toContain("回答項目");
  });
  it("共有表示は公開項目だけ、主催者表示は主催者のみの項目も示す", () => {
    const form = template("attendance");
    const response = {
      id: "r1",
      name: "A",
      comment: "",
      answers: ["yes", ""],
      values: { availability: { s0: "yes" }, guests: 2, dietary: "えび" },
      revision: 0,
    };
    const shared = show({ ...base, form, responses: [response] }, false);
    expect(shared).toContain("参加人数");
    expect(shared).not.toContain("食事の配慮");
    expect(shared).not.toContain("えび");
    const organizer = show({ ...base, form, responses: [response] }, true);
    expect(organizer).toContain("食事の配慮");
    expect(organizer).toContain("えび");
  });
});

describe("計算項目の表示（R23）", () => {
  const slots = [{ id: "s0", start: "2027-01-05T12:00:00+09:00" }];
  const render = (draft: Record<string, unknown>) =>
    renderToStaticMarkup(
      createElement(AnswerFields, {
        form: CURRY_LUNCH_FORM,
        slots,
        draft,
        onChange: () => {},
        showMissing: false,
      }),
    );
  it("入力から合計を計算し、価格つきの選択肢と未計算の状態を表示する", () => {
    const html = render({
      attendance: { s0: "yes" },
      curry: "keema",
      spice: "5",
      toppings: ["egg"],
    });
    expect(html).toContain("キーマカレー（900円）");
    expect(html).toContain("温玉（120円）");
    expect(html).toMatch(
      /合計<\/span><output[^>]*><strong>1,120<\/strong><span class="field-unit">円/,
    );
    expect(html).toContain("入力すると計算します");
    expect(
      render({
        attendance: { s0: "yes" },
        curry: "keema",
        spice: "4",
        toppings: ["egg"],
        party_size: "2",
      }),
    ).toContain("<strong>510</strong>");
  });
  it("計算部品だけが表示される位置にあっても、参照元が非表示なら適用外として描画しない", () => {
    const form = structuredClone(CURRY_LUNCH_FORM);
    const order = form.ui.elements.order!;
    order.children = order.children!.filter((id) => id !== "total");
    form.ui.elements[form.ui.root]!.children!.push("total");
    const html = renderToStaticMarkup(
      createElement(AnswerFields, {
        form,
        slots,
        draft: { attendance: { s0: "no" } },
        onChange: () => {},
        showMissing: false,
      }),
    );
    expect(html).not.toContain("合計");
    expect(html).not.toContain("入力すると計算します");
  });
  it("欠席なら注文欄も計算も表示しない", () => {
    const html = render({ attendance: { s0: "no" }, curry: "keema", spice: "5" });
    expect(html).not.toContain("合計");
    expect(html).not.toContain("キーマカレー");
  });
  it("回答一覧に計算結果の列を出す（共有表示は渡された結果だけ）", () => {
    const html = renderToStaticMarkup(
      createElement(AnswerResults, {
        poll: {
          id: "p",
          title: "t",
          description: "",
          slots: [slots[0]!.start],
          slotIds: ["s0"],
          form: CURRY_LUNCH_FORM,
          status: "open",
          selectedSlot: null,
          revision: 0,
          createdAt: "2026-12-01T00:00:00Z",
          responses: [
            {
              id: "r1",
              name: "A",
              comment: "",
              answers: ["yes"],
              values: { attendance: { s0: "yes" }, curry: "keema", spice: "5", toppings: ["egg"] },
              computed: {
                total: { status: "ok", value: "1120" },
                per_person: { status: "unavailable" },
              },
              revision: 0,
            },
          ],
        },
        organizerView: false,
        editKey: () => "",
        onEdit: () => {},
      }),
    );
    expect(html).toContain("1,120円");
    expect(html).toContain("未計算");
    expect(html).toContain("1人あたり");
  });
});
