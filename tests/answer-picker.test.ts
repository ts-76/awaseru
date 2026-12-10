import { describe, it, expect } from "vitest";
import {
  answerCalendar,
  distinctDates,
  fillUnanswered,
  paintDate,
  paintSlot,
} from "../pages/_answer-picker";

const at = (date: string, time = "19:00") => `${date}T${time}:00+09:00`;

describe("回答カレンダー", () => {
  const slots = [
    at("2026-12-14"),
    at("2026-12-19", "17:00"),
    at("2026-12-19", "13:00"),
    at("2027-01-12"),
  ];
  it("候補のある週だけを月見出し付きで並べ、空いた週は件数に縮める", () => {
    const rows = answerCalendar(slots);
    expect(rows.map((r) => r.kind)).toEqual(["month", "week", "gap", "month", "week"]);
    expect(rows[0]).toEqual({ kind: "month", month: "2026-12" });
    expect(rows[2]).toEqual({ kind: "gap", weeks: 3 });
    expect(rows[3]).toEqual({ kind: "month", month: "2027-01" });
    const first = rows[1] as Extract<(typeof rows)[number], { kind: "week" }>;
    // Weeks start on Sunday; the Saturday cell lists its candidates in time order.
    expect(first.days[0].date).toBe("2026-12-13");
    expect(first.days[6]).toEqual({ date: "2026-12-19", slots: [2, 1] });
    expect(first.days[1].slots).toEqual([0]);
  });
  it("月をまたぐ週は、その週の最初の候補の月で見出しを付ける", () => {
    const rows = answerCalendar([at("2026-12-30"), at("2027-01-02")]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ kind: "month", month: "2026-12" });
  });
  it("日本時間の日付で並べ、UTCでは前日になる早朝の候補もその日に置く", () => {
    // 00:30 JST on 12/15 is 12/14 15:30 UTC; 23:30 JST on 12/14 stays on 12/14.
    const rows = answerCalendar([at("2026-12-14", "23:30"), at("2026-12-15", "00:30")]);
    const week = rows[1] as Extract<(typeof rows)[number], { kind: "week" }>;
    expect(week.days.find((d) => d.date === "2026-12-14")?.slots).toEqual([0]);
    expect(week.days.find((d) => d.date === "2026-12-15")?.slots).toEqual([1]);
    expect(distinctDates([at("2026-12-14", "23:30"), at("2026-12-15", "00:30")])).toBe(2);
  });
  it("隣り合う週には空き行を入れない", () => {
    const rows = answerCalendar([at("2026-12-14"), at("2026-12-21")]);
    expect(rows.map((r) => r.kind)).toEqual(["month", "week", "week"]);
  });
  it("候補を押すと選んだ回答を付け、同じ回答でもう一度押すと未回答へ戻す", () => {
    expect(paintSlot(["", "no"], 0, "yes")).toEqual(["yes", "no"]);
    expect(paintSlot(["yes", "no"], 0, "yes")).toEqual(["", "no"]);
    expect(paintSlot(["yes", "no"], 1, "maybe")).toEqual(["yes", "maybe"]);
  });
  it("日付を押すとその日の候補すべてに同じ回答を付ける", () => {
    expect(paintDate(["", "no", "", ""], slots, "2026-12-19", "yes")).toEqual([
      "",
      "yes",
      "yes",
      "",
    ]);
  });
  it("未回答をすべて×にしても、回答済みの候補は変えない", () => {
    expect(fillUnanswered(["yes", "", "maybe", ""])).toEqual(["yes", "no", "maybe", "no"]);
  });
  it("候補が1日だけならカレンダーを出さない判定に使える", () => {
    expect(distinctDates([at("2026-12-14", "10:00"), at("2026-12-14", "13:00")])).toBe(1);
    expect(distinctDates(slots)).toBe(3);
  });
});
