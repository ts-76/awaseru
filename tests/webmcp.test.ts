import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublicPoll } from "../server/service";
import { STANDARD_FORM } from "../shared/form";
import {
  answerContext,
  applyAnswerFill,
  registerWebMcpTools,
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
const empty = { name: "", comment: "", answers: ["", "", ""] };
const label = (start: string, end?: string) => `${start}/${end ?? "-"}`;

describe("WebMCPの候補確認", () => {
  it("候補番号・日時・人数と入力中の内容を返し、他の参加者の名前・コメント・IDを含めない", () => {
    const context = answerContext(poll, { ...empty, answers: ["yes", "", ""], mode: "new" }, label);
    expect(context.acceptingAnswers).toBe(true);
    expect(context.respondentCount).toBe(2);
    expect(context.candidates[0]).toEqual({
      candidate: 1,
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
      { ...empty, answers: ["", "", "no"] },
      {
        name: "  山田  ",
        comment: " 遅れます ",
        answers: [{ candidate: 1, answer: "yes" }],
      },
    );
    expect(result.form).toEqual({ name: "山田", comment: "遅れます", answers: ["yes", "", "no"] });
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
    const current = { ...empty, answers: ["", "", ""] };
    expect(() => applyAnswerFill(poll, current, input)).toThrow(message);
    expect(current).toEqual({ ...empty, answers: ["", "", ""] });
  });
  it.each(["closed", "finalized"])("%s の日程調整には入力しない", (status) => {
    expect(() => applyAnswerFill({ ...poll, status }, empty, { name: "山田" })).toThrow(
      "受け付けていません",
    );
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
