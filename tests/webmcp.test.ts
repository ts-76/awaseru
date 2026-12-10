import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublicPoll } from "../server/service";
import {
  CURRY_LUNCH_FORM,
  FORM_TEMPLATES,
  STANDARD_FORM,
  type FormDefinition,
} from "../shared/form";
import {
  agentResponse,
  answerContext,
  applyAnswerFill,
  checkAgentSubmit,
  fillInputSchema,
  registerWebMcpTools,
  SUBMIT_ON_SCREEN,
  type WebMcpTool,
} from "../pages/_webmcp";

const poll: PublicPoll = {
  id: "poll-1",
  title: "定例会",
  description: "オンライン",
  slots: ["2027-01-05T10:00:00+09:00", "2027-01-06T10:00:00+09:00", "2027-01-07T10:00:00+09:00"],
  slotEnds: ["2027-01-05T11:00:00+09:00", "2027-01-06T11:00:00+09:00", "2027-01-07T11:00:00+09:00"],
  slotIds: ["s0", "s1", "s2"],
  form: STANDARD_FORM,
  status: "open",
  selectedSlot: null,
  revision: 2,
  createdAt: "2026-12-01T00:00:00Z",
  responses: [
    {
      id: "r1",
      name: "PRIVATE NAME",
      comment: "PRIVATE COMMENT",
      answers: ["yes", "maybe", "no"],
      values: { availability: { s0: "yes", s1: "maybe", s2: "no" } },
      revision: 0,
    },
    {
      id: "r2",
      name: "OTHER",
      comment: "",
      answers: ["yes", "no", "no"],
      values: { availability: { s0: "yes", s1: "no", s2: "no" } },
      revision: 1,
    },
  ],
};
const empty = { name: "", comment: "", draft: {} };
const marks = (a: string[]) => ({
  availability: Object.fromEntries(a.flatMap((v, i) => (v ? [[`s${i}`, v]] : []))),
});
const label = (start: string, end?: string) => `${start}/${end ?? "-"}`;

describe("WebMCPの候補確認", () => {
  it("候補番号・日時・人数と入力中の内容を返し、他の参加者の名前・コメント・IDを含めない", () => {
    const context = answerContext(
      poll,
      { ...empty, draft: marks(["yes", "", ""]), mode: "new" },
      label,
    );
    expect(context.acceptingAnswers).toBe(true);
    expect(context.respondentCount).toBe(2);
    expect(context.revision).toBe(2);
    expect(context.answerValues).toEqual({
      yes: "○ 参加できる",
      maybe: "△ 調整できる",
      no: "× 参加できない",
    });
    expect(context.fields).toEqual([]);
    expect(context.submitOnScreenOnly).toBe(false);
    expect(context.candidates[0]).toEqual({
      candidate: 1,
      slotId: "s0",
      start: "2027-01-05T10:00:00+09:00",
      end: "2027-01-05T11:00:00+09:00",
      label: "2027-01-05T10:00:00+09:00/2027-01-05T11:00:00+09:00",
      counts: { yes: 2, maybe: 0, no: 0 },
    });
    expect(context.candidates[1].counts).toEqual({ yes: 0, maybe: 1, no: 1 });
    expect(context.form.answers).toEqual([
      { candidate: 1, answer: "yes" },
      { candidate: 2, answer: null },
      { candidate: 3, answer: null },
    ]);
    const text = JSON.stringify(context);
    for (const secret of ["PRIVATE NAME", "PRIVATE COMMENT", "OTHER", "r1", "r2", "poll-1"])
      expect(text).not.toContain(secret);
  });
  it("確定済みなら確定候補の番号を返し、開始のみの旧候補は終了をnullにする", () => {
    const context = answerContext(
      { ...poll, slotEnds: undefined, status: "finalized", selectedSlot: poll.slots[2] },
      { ...empty, mode: "new" },
      label,
    );
    expect(context.acceptingAnswers).toBe(false);
    expect(context.finalizedCandidate).toBe(3);
    expect(context.candidates[2].end).toBeNull();
  });
});

describe("WebMCPのフォーム入力", () => {
  it("指定した候補だけを上書きし、名前とコメントを整えて未選択の候補を返す", () => {
    const result = applyAnswerFill(
      poll,
      { ...empty, draft: marks(["", "", "no"]) },
      {
        name: "  山田  ",
        comment: " 遅れます ",
        answers: [{ candidate: 1, answer: "yes" }],
      },
    );
    expect(result.form).toEqual({
      name: "山田",
      comment: "遅れます",
      draft: marks(["yes", "", "no"]),
    });
    expect(result.unansweredCandidates).toEqual([2]);
  });
  it.each([
    [{}, "いずれか"],
    [{ foo: 1 }, "使えない項目"],
    [{ name: "" }, "名前は1〜40字"],
    [{ name: "あ".repeat(41) }, "名前は1〜40字"],
    [{ comment: "あ".repeat(201) }, "200字"],
    [{ answers: [] }, "1〜3件"],
    [{ answers: [{ candidate: 4, answer: "yes" }] }, "候補 4 はありません"],
    [{ answers: [{ candidate: 0, answer: "yes" }] }, "1以上の整数"],
    [{ answers: [{ candidate: 1.5, answer: "yes" }] }, "1以上の整数"],
    [
      {
        answers: [
          { candidate: 1, answer: "yes" },
          { candidate: 1, answer: "no" },
        ],
      },
      "重複",
    ],
    [{ answers: [{ candidate: 1, answer: "ok" }] }, "yes・maybe・no"],
    [[], "オブジェクト"],
  ])("不正な入力 %j はエラーにする", (input, message) => {
    const current = { ...empty, draft: marks(["yes", "", ""]) };
    expect(() => applyAnswerFill(poll, current, input)).toThrow(message);
    expect(current).toEqual({ ...empty, draft: marks(["yes", "", ""]) });
  });
  it.each(["closed", "finalized"])("%s の日程調整には入力しない", (status) => {
    expect(() => applyAnswerFill({ ...poll, status }, empty, { name: "山田" })).toThrow(
      "受け付けていません",
    );
  });
});

const template = (id: string) => FORM_TEMPLATES.find((t) => t.id === id)!.form;
/** 5-scale per slot plus a public choice and a public number. */
const scaleForm: FormDefinition = {
  version: 1,
  fields: {
    ...template("five-scale").fields,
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
      required: false,
      min: 1,
      max: 5,
    },
  },
  ui: {
    root: "root",
    elements: {
      root: { type: "Stack", props: {}, children: ["preference", "format", "guests"] },
      preference: { type: "SlotChoiceSelect", props: { value: { $bindState: "/preference" } } },
      format: { type: "RadioGroup", props: { value: { $bindState: "/format" } } },
      guests: { type: "NumberInput", props: { value: { $bindState: "/guests" } } },
    },
  },
};
const scalePoll: PublicPoll = {
  ...poll,
  slotIds: ["s0", "k1234567890", "s2"],
  form: scaleForm,
  responses: [
    {
      id: "r1",
      name: "A",
      comment: "",
      answers: ["5", "", "1"],
      values: { preference: { s0: "5", s2: "1" }, format: "venue" },
      revision: 0,
    },
  ],
};
/** Attendance template: organizer-only dietary notes. */
const privatePoll: PublicPoll = {
  ...poll,
  form: template("attendance"),
  responses: [
    {
      id: "r1",
      name: "A",
      comment: "",
      answers: ["yes", "no", "no"],
      // Public view: the organizer-only value is already absent.
      values: { availability: { s0: "yes", s1: "no", s2: "no" }, guests: 2 },
      revision: 0,
    },
  ],
};
const SECRET = "PRIVATE-ALLERGY-NOTE";

describe("WebMCPの一般化（U8）", () => {
  it("独自の主項目では選択肢の値で人数を返し、候補IDと公開項目の定義を含める", () => {
    const context = answerContext(scalePoll, { ...empty, mode: "new" }, label);
    expect(context.answerValues).toMatchObject({ "5": "5 最適", "1": "1 難しい" });
    expect(context.candidates[0]!.counts).toMatchObject({ "5": 1, "1": 0 });
    expect(context.candidates[1]).toMatchObject({ candidate: 2, slotId: "k1234567890" });
    expect(context.candidates[1]!.counts).toMatchObject({ "5": 0, "1": 0 });
    expect(context.fields.map((f) => [f.id, f.shown])).toEqual([
      ["format", true],
      ["guests", true],
    ]);
  });
  it("独自の選択肢・公開項目を検証して入力し、数値は画面の入力として持つ", () => {
    const result = applyAnswerFill(
      scalePoll,
      { ...empty },
      {
        pollRevision: 2,
        answers: [
          { slotId: "k1234567890", answer: "4" },
          { candidate: 1, answer: "5" },
        ],
        values: { format: "online", guests: 3 },
      },
    );
    expect(result.form.draft).toEqual({
      preference: { s0: "5", k1234567890: "4" },
      format: "online",
      guests: "3",
    });
    expect(result.unansweredCandidates).toEqual([3]);
    expect(result.missingFields).toEqual([]);
    expect(
      applyAnswerFill(scalePoll, result.form, { values: { format: null } }).missingFields,
    ).toEqual(["format"]);
  });
  it("候補の並びが変わったら、古い番号だけの入力は拒否し、現在の候補IDは受け付ける", () => {
    expect(() =>
      applyAnswerFill(scalePoll, empty, { answers: [{ candidate: 2, answer: "5" }] }),
    ).toThrow("候補が変わりました");
    expect(
      applyAnswerFill(scalePoll, empty, { answers: [{ slotId: "k1234567890", answer: "5" }] }).form
        .draft,
    ).toEqual({ preference: { k1234567890: "5" } });
  });
  it("yes と no を使っていても、独自の選択肢ラベルはフォームの定義を返す", () => {
    const form = structuredClone(STANDARD_FORM);
    const field = form.fields.availability!;
    if (field.type !== "perSlot.choice") throw new Error("expected primary field");
    field.options[0]!.label = "現地参加";
    const context = answerContext({ ...poll, form }, { ...empty, mode: "new" }, label);
    expect(context.answerValues.yes).toBe("現地参加");
    expect(JSON.stringify(fillInputSchema(form))).toContain("yes=現地参加");
  });
  it.each([
    [{ pollRevision: 1, name: "x" }, "候補が変わりました"],
    [{ answers: [{ slotId: "gone", answer: "5" }] }, "候補が変わりました"],
    [{ answers: [{ candidate: 1, slotId: "s2", answer: "5" }] }, "候補が変わりました"],
    [{ pollRevision: 2, answers: [{ candidate: 1, answer: "yes" }] }, "5・4・3・2・1"],
    [{ answers: [{ answer: "5" }] }, "candidate か slotId"],
    [{ values: { guests: 9 } }, "1〜5"],
    [{ values: { format: "air" } }, "online・venue"],
    [{ values: { preference: { s0: "5" } } }, "入力できない項目"],
    [{ values: { nope: 1 } }, "入力できない項目"],
    [{ values: [] }, "オブジェクト"],
  ])("不正な入力 %j は入力を変えずにエラーにする", (input, message) => {
    const current = { ...empty, draft: { preference: { s0: "3" } } };
    expect(() => applyAnswerFill(scalePoll, current, input)).toThrow(message);
    expect(current.draft).toEqual({ preference: { s0: "3" } });
  });
  it("入力スキーマは公開項目だけを持ち、主項目の値を列挙する", () => {
    const schema = fillInputSchema(scaleForm) as {
      properties: Record<string, { properties?: Record<string, unknown> }>;
    };
    expect(Object.keys(schema.properties.values!.properties!)).toEqual(["format", "guests"]);
    expect(JSON.stringify(schema.properties.answers)).toContain('"enum":["5","4","3","2","1"]');
    const standard = fillInputSchema(STANDARD_FORM) as { properties: Record<string, unknown> };
    expect(Object.keys(standard.properties)).toEqual([
      "name",
      "comment",
      "pollRevision",
      "answers",
    ]);
    const privateSchema = JSON.stringify(fillInputSchema(privatePoll.form));
    expect(privateSchema).not.toContain("dietary");
    expect(privateSchema).not.toContain("食事の配慮");
  });
  it("主催者のみの項目は定義・入力中の値・条件をエージェントに返さない", () => {
    const draft = { availability: { s0: "yes" }, guests: "2", dietary: SECRET };
    const context = answerContext(privatePoll, { ...empty, draft, mode: "edit" }, label);
    const text = JSON.stringify(context);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("dietary");
    expect(text).not.toContain("食事の配慮");
    expect(context.form.values).toEqual({ guests: 2 });
    expect(context.submitOnScreenOnly).toBe(true);
  });
  it("主催者のみの項目は入力できず、入力しても非公開の値を保つ", () => {
    const current = { ...empty, draft: { availability: { s0: "yes" }, dietary: SECRET } };
    expect(() => applyAnswerFill(privatePoll, current, { values: { dietary: "x" } })).toThrow(
      "入力できない項目",
    );
    const result = applyAnswerFill(privatePoll, current, {
      answers: [{ candidate: 1, answer: "no" }],
    });
    expect(result.form.draft.dietary).toBe(SECRET);
  });
  it("主催者のみの項目がある定義は、入力状態にかかわらずエージェントから送信しない", () => {
    for (const draft of [
      {},
      { availability: { s0: "yes", s1: "yes", s2: "yes" }, guests: "1" },
      { availability: { s0: "no", s1: "no", s2: "no" }, dietary: SECRET },
    ])
      expect(() => checkAgentSubmit(privatePoll, { name: "A", comment: "", draft })).toThrow(
        SUBMIT_ON_SCREEN,
      );
  });
  it("公開項目だけの定義は共通の回答検証を通してから送信する", () => {
    const draft = { preference: { s0: "5", k1234567890: "4", s2: "1" }, guests: "2" };
    expect(() => checkAgentSubmit(scalePoll, { name: "A", comment: "", draft })).toThrow(
      "参加形式",
    );
    expect(() =>
      checkAgentSubmit(scalePoll, { name: " ", comment: "", draft: { ...draft, format: "venue" } }),
    ).toThrow("名前");
    expect(
      checkAgentSubmit(scalePoll, { name: "A", comment: "", draft: { ...draft, format: "venue" } }),
    ).toEqual({ preference: draft.preference, format: "venue", guests: 2 });
  });
  it("送信結果は公開の日程から作り、主催者のみの値を含めない", () => {
    const shared: PublicPoll = {
      ...privatePoll,
      responses: [
        { ...privatePoll.responses[0]!, values: { ...privatePoll.responses[0]!.values } },
      ],
    };
    const result = agentResponse(shared, "r1");
    expect(result).toEqual({
      name: "A",
      comment: "",
      answers: [
        { candidate: 1, answer: "yes" },
        { candidate: 2, answer: "no" },
        { candidate: 3, answer: "no" },
      ],
      values: { guests: 2 },
    });
    // Even if a view carried a private value, only public fields are copied.
    const leaked = {
      ...shared,
      responses: [
        { ...shared.responses[0]!, values: { ...shared.responses[0]!.values, dietary: SECRET } },
      ],
    };
    expect(JSON.stringify(agentResponse(leaked, "r1"))).not.toContain(SECRET);
  });
});

describe("WebMCPのツール登録", () => {
  afterEach(() => vi.unstubAllGlobals());
  const tool: WebMcpTool = {
    name: "t",
    description: "d",
    inputSchema: { type: "object" },
    execute: async () => ({}),
  };
  it("非対応ブラウザでは何もしない", () => {
    vi.stubGlobal("document", {});
    vi.stubGlobal("navigator", {});
    expect(registerWebMcpTools([tool], new AbortController().signal)).toBe(false);
  });
  it("document.modelContext にsignal付きで登録し、中止で旧APIの解除も呼ぶ", () => {
    const registerTool = vi.fn(async () => {});
    const unregisterTool = vi.fn(() => {
      throw new Error("already removed");
    });
    vi.stubGlobal("document", { modelContext: { registerTool, unregisterTool } });
    const controller = new AbortController();
    expect(registerWebMcpTools([tool], controller.signal)).toBe(true);
    expect(registerTool).toHaveBeenCalledWith(tool, { signal: controller.signal });
    controller.abort();
    expect(unregisterTool).toHaveBeenCalledWith("t");
  });
  it("navigator.modelContext の旧実装でも登録し、登録失敗で例外を出さない", () => {
    const registerTool = vi.fn(() => {
      throw new Error("duplicate");
    });
    vi.stubGlobal("document", {});
    vi.stubGlobal("navigator", { modelContext: { registerTool } });
    expect(registerWebMcpTools([tool, { ...tool, name: "u" }], new AbortController().signal)).toBe(
      true,
    );
    expect(registerTool).toHaveBeenCalledTimes(2);
  });
});

describe("WebMCPと計算項目（R23）", () => {
  const curryPoll: PublicPoll = {
    ...poll,
    form: CURRY_LUNCH_FORM,
    responses: [
      {
        id: "r1",
        name: "A",
        comment: "",
        answers: ["yes", "no", "no"],
        values: { attendance: { s0: "yes", s1: "no", s2: "no" }, curry: "keema", spice: "5" },
        computed: { total: { status: "ok", value: "1000" }, per_person: { status: "unavailable" } },
        revision: 0,
      },
    ],
  };
  const draft = {
    attendance: { s0: "yes", s1: "no", s2: "no" },
    curry: "keema",
    spice: "5",
    toppings: ["egg"],
  };
  it("確認ツールは価格つきの選択肢と、入力から計算した公開の結果を返す", () => {
    const context = answerContext(curryPoll, { name: "B", comment: "", draft, mode: "new" }, label);
    expect(context.fields.find((f) => f.id === "curry")?.options).toContainEqual({
      value: "keema",
      label: "キーマカレー",
      price: 900,
      currency: "JPY",
    });
    expect(context.computed).toEqual([
      { id: "total", label: "合計", unit: "円", result: { status: "ok", value: "1120" } },
      { id: "per_person", label: "1人あたり", unit: "円", result: { status: "unavailable" } },
    ]);
    expect(context.submitOnScreenOnly).toBe(false);
    const absent = answerContext(
      curryPoll,
      {
        name: "B",
        comment: "",
        draft: { attendance: { s0: "no", s1: "no", s2: "no" } },
        mode: "new",
      },
      label,
    );
    expect(absent.computed).toEqual([]);
    expect(agentResponse(curryPoll, "r1")?.computed).toEqual(curryPoll.responses[0]!.computed);
  });
  it("送信前に計算のエラーも画面と同じ規則で止める", () => {
    const form = JSON.parse(JSON.stringify(CURRY_LUNCH_FORM));
    form.computed.per_person.expr.args[1] = {
      op: "subtract",
      args: [{ field: "party_size" }, { literal: 2 }],
    };
    const broken = { ...curryPoll, form };
    expect(() =>
      checkAgentSubmit(broken, { name: "B", comment: "", draft: { ...draft, party_size: "2" } }),
    ).toThrow("「1人あたり」を計算できません");
    expect(
      checkAgentSubmit(broken, { name: "B", comment: "", draft: { ...draft, party_size: "4" } }),
    ).toMatchObject({ party_size: 4 });
  });
  it("主催者のみの計算は確認ツール・保存済み回答に出さず、送信は画面に案内する", () => {
    const form = JSON.parse(JSON.stringify(CURRY_LUNCH_FORM));
    form.fields.toppings.visibility = "organizer";
    const privatePoll: PublicPoll = {
      ...curryPoll,
      form,
      responses: [
        // Even if a view carried a private result, it is not copied.
        { ...curryPoll.responses[0]!, computed: { total: { status: "ok", value: "SECRET" } } },
      ],
    };
    const context = answerContext(
      privatePoll,
      { name: "B", comment: "", draft, mode: "new" },
      label,
    );
    expect(context.computed).toEqual([]);
    expect(context.submitOnScreenOnly).toBe(true);
    expect(JSON.stringify(agentResponse(privatePoll, "r1"))).not.toContain("SECRET");
    expect(() => checkAgentSubmit(privatePoll, { name: "B", comment: "", draft })).toThrow(
      SUBMIT_ON_SCREEN,
    );
  });
});
