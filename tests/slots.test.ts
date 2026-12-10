import { describe, expect, it } from "vitest";
import { newSlotId, planSlotChange } from "../server/slots";
import { SLOT_ID_PATTERN } from "../shared/form";

const D1 = "2026-11-01T12:00:00+09:00",
  D2 = "2026-11-02T12:00:00+09:00";

describe("候補の変更計画（U7）", () => {
  it("新しいIDは k＋10文字で候補IDの書式に合い、旧sNと重ならない", () => {
    for (let i = 0; i < 200; i++) {
      const id = newSlotId();
      expect(id).toMatch(/^k[A-Za-z0-9_-]{10}$/);
      expect(SLOT_ID_PATTERN.test(id)).toBe(true);
    }
  });
  it("既存IDと衝突した生成IDは引き直し、引き直しは上限で止める", () => {
    const current = { slots: [D1], slotEnds: null, slotIds: ["kAAAAAAAAAA"] };
    const ids = ["kAAAAAAAAAA", "kBBBBBBBBBB"];
    const plan = planSlotChange(current, [{ id: "kAAAAAAAAAA", start: D1 }, { start: D2 }], () =>
      ids.shift()!,
    );
    expect(plan.slotIds).toEqual(["kAAAAAAAAAA", "kBBBBBBBBBB"]);
    expect(() => planSlotChange(current, [{ start: D2 }], () => "kAAAAAAAAAA")).toThrow();
  });
  it("並びも位置対応なので、並べ替えは変更、同じ並びは変更なし", () => {
    const current = { slots: [D1, D2], slotEnds: null, slotIds: ["s0", "s1"] };
    expect(
      planSlotChange(current, [
        { id: "s0", start: D1 },
        { id: "s1", start: D2 },
      ]).changed,
    ).toBe(false);
    const swapped = planSlotChange(current, [
      { id: "s1", start: D2 },
      { id: "s0", start: D1 },
    ]);
    expect(swapped).toMatchObject({ changed: true, slotIds: ["s1", "s0"], slots: [D2, D1] });
  });
});
