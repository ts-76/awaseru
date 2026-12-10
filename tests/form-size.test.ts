import { describe, expect, it } from "vitest";
import {
  MAX_ANSWER_BYTES,
  MAX_FORM_BYTES,
  MAX_REQUEST_BYTES,
  MAX_SLOT_ID_LENGTH,
  MAX_SLOTS,
  SLOT_ID_PATTERN,
  encodeAnswer,
  maxAnswerBytes,
  normalizeAnswer,
  utf8Bytes,
  validateForm,
} from "../shared/form";
import { MAX_SLOTS as SERVER_MAX_SLOTS } from "../server/limits";
import { createSchema, responseSchema } from "../server/rules";

const bind = (fieldId: string) => ({ $bindState: `/${fieldId}` });
const key = "A".repeat(43);
/** Worst JSON cost of a free-text character: control characters escape to \u00XX. */
const worst = (n: number) => "\u0001".repeat(n);

/** A valid definition whose JSON is as close to MAX_FORM_BYTES as possible. */
function largestForm() {
  const elements: Record<string, unknown> = {
    root: { type: "Stack", props: {}, children: ["availability", "pad"] },
    availability: { type: "SlotChoiceButtons", props: { value: bind("availability") } },
    pad: { type: "Stack", props: {}, children: [] as string[] },
  };
  const def = {
    version: 1,
    fields: {
      availability: {
        type: "perSlot.choice",
        label: "あ".repeat(60),
        visibility: "public",
        required: true,
        options: Array.from({ length: 7 }, (_, i) => ({ value: `opt${i}`, label: "あ", score: i })),
      },
    },
    ui: { root: "root", elements },
  };
  const pad = (elements.pad as { children: string[] }).children;
  for (let i = 0; i < 50; i++) {
    elements[`t${i}`] = { type: "Text", props: { content: "あ".repeat(500) } };
    pad.push(`t${i}`);
    if (utf8Bytes(JSON.stringify(def)) > MAX_FORM_BYTES) {
      const content = (elements[`t${i}`] as { props: { content: string } }).props;
      while (utf8Bytes(JSON.stringify(def)) > MAX_FORM_BYTES)
        content.content = content.content.slice(1);
      break;
    }
  }
  return def;
}

describe("サイズの上限", () => {
  it("候補数の上限はサーバーと同じ", () => {
    expect(MAX_SLOTS).toBe(SERVER_MAX_SLOTS);
    expect("k" + "x".repeat(10)).toMatch(SLOT_ID_PATTERN);
    expect("s29").toMatch(SLOT_ID_PATTERN);
  });
  it("16KB の定義＋既存の作成項目の最大が本文上限 32768 バイトに収まる（API・MCP）", () => {
    const form = largestForm();
    const bytes = utf8Bytes(JSON.stringify(form));
    expect(bytes).toBeGreaterThan(MAX_FORM_BYTES - 600);
    expect(bytes).toBeLessThanOrEqual(MAX_FORM_BYTES);
    expect(validateForm(form).ok).toBe(true);
    const slots = Array.from(
      { length: MAX_SLOTS },
      (_, i) => `2027-01-${String(i + 1).padStart(2, "0")}T10:00:00+09:00`,
    );
    const fields = {
      title: "x" + worst(98) + "x",
      description: "x" + worst(998) + "x",
      slots,
      slotEnds: slots.map((s) => s.replace("T10", "T23")),
      adminKey: key,
      idempotencyKey: crypto.randomUUID(),
    };
    // The existing fields at their limits are accepted as they are.
    expect(createSchema.safeParse(fields).success).toBe(true);
    const api = utf8Bytes(JSON.stringify({ ...fields, form }));
    const mcp = utf8Bytes(
      JSON.stringify({
        jsonrpc: "2.0",
        id: Number.MAX_SAFE_INTEGER,
        method: "tools/call",
        params: { name: "create_poll", arguments: { ...fields, form } },
      }),
    );
    expect(api).toBeLessThan(MAX_REQUEST_BYTES);
    expect(mcp).toBeLessThan(MAX_REQUEST_BYTES);
    // Margin left for request framing.
    expect(MAX_REQUEST_BYTES - mcp).toBeGreaterThan(4000);
  });
  it("回答1件の最大推定サイズは実際の最悪値以上で、送信本文も上限に収まる", () => {
    const def = {
      version: 1,
      fields: {
        availability: {
          type: "perSlot.choice",
          label: "主",
          visibility: "public",
          options: [
            { value: "y".repeat(16), label: "○", score: 1 },
            { value: "n", label: "×", score: 0 },
          ],
        },
        long: {
          type: "text",
          label: "長文",
          visibility: "public",
          maxLength: 1000,
          multiline: true,
        },
        other: { type: "text", label: "短文", visibility: "organizer", maxLength: 500 },
        many: {
          type: "multiChoice",
          label: "複数",
          visibility: "public",
          options: Array.from({ length: 20 }, (_, i) => ({
            value: `v${i}`.padEnd(16, "x"),
            label: "x",
          })),
        },
        n: { type: "number", label: "数", visibility: "public" },
        b: { type: "boolean", label: "可否", visibility: "public" },
      },
      ui: {
        root: "root",
        elements: {
          root: {
            type: "Stack",
            props: {},
            children: ["availability", "long", "other", "many", "n", "b"],
          },
          availability: { type: "SlotChoiceButtons", props: { value: bind("availability") } },
          long: { type: "TextArea", props: { value: bind("long") } },
          other: { type: "TextInput", props: { value: bind("other") } },
          many: { type: "CheckboxGroup", props: { value: bind("many") } },
          n: { type: "NumberInput", props: { value: bind("n") } },
          b: { type: "Checkbox", props: { value: bind("b") } },
        },
      },
    };
    const r = validateForm(def);
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    const slotIds = Array.from({ length: MAX_SLOTS }, (_, i) =>
      `k${i}`.padEnd(MAX_SLOT_ID_LENGTH, "x"),
    );
    const normalized = normalizeAnswer(r.form, slotIds, {
      availability: Object.fromEntries(slotIds.map((id) => [id, "y".repeat(16)])),
      long: '"\\あ'.repeat(333) + "あ",
      other: "あ".repeat(500),
      many: def.fields.many.options.map((o) => o.value),
      n: -1_000_000,
      b: false,
    });
    if (!normalized.ok) throw new Error(normalized.errors.join());
    const actual = utf8Bytes(encodeAnswer(normalized.values));
    const estimate = maxAnswerBytes(r.form);
    expect(actual).toBeLessThanOrEqual(estimate);
    expect(estimate).toBeLessThanOrEqual(MAX_ANSWER_BYTES);
    const request = {
      name: worst(40),
      comment: worst(200),
      values: normalized.values,
      pollRevision: Number.MAX_SAFE_INTEGER,
      editKey: key,
      idempotencyKey: crypto.randomUUID(),
    };
    // name/comment at their limits are accepted by the existing response schema.
    const { values: _values, ...legacy } = request;
    expect(responseSchema.safeParse({ ...legacy, pollRevision: 0, answers: ["yes"] }).success).toBe(
      true,
    );
    expect(utf8Bytes(JSON.stringify(request)) + (MAX_ANSWER_BYTES - actual)).toBeLessThan(
      MAX_REQUEST_BYTES,
    );
  });
});
