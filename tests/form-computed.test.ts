import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CURRY_LUNCH_FORM,
  FORM_TEMPLATES,
  MAX_FORM_BYTES,
  NUMBER_LIMIT,
  STANDARD_FORM,
  applyOp,
  computeAll,
  computedErrors,
  computedScopes,
  currentValues,
  formatComputedValue,
  normalizeAnswer,
  parseExpr,
  projectComputed,
  rational,
  roundRational,
  validateForm,
  type FormDefinition,
} from "../shared/form";

const bind = (fieldId: string) => ({ $bindState: `/${fieldId}` });
const slots = ["s0", "s1"];
const curry = () => {
  const r = validateForm(CURRY_LUNCH_FORM);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.form;
};
const order = (extra: Record<string, unknown> = {}) => ({
  attendance: { s0: "yes", s1: "no" },
  curry: "keema",
  spice: "5",
  toppings: ["egg"],
  ...extra,
});
const results = (form: FormDefinition, values: unknown, slotIds = slots) =>
  Object.fromEntries(computeAll(form, slotIds, values));
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const issuesOf = (def: unknown) => {
  const r = validateForm(def);
  return r.ok ? [] : r.issues;
};

describe("カレーランチの例（C8）", () => {
  it("チェックインしたJSONとテンプレートは同じ定義で、検証を通る", () => {
    const json = JSON.parse(readFileSync("docs/examples/curry-lunch-form.json", "utf8"));
    expect(json).toEqual(JSON.parse(JSON.stringify(CURRY_LUNCH_FORM)));
    expect(validateForm(json)).toEqual({ ok: true, form: curry() });
    expect(FORM_TEMPLATES.find((t) => t.id === "curry-lunch")?.form).toBe(CURRY_LUNCH_FORM);
    expect(new TextEncoder().encode(JSON.stringify(json)).length).toBeLessThan(MAX_FORM_BYTES);
  });
  it("キーマ900＋5辛100＋温玉120＝1,120円、4辛なら1,020円、2人なら1人560円", () => {
    const form = curry();
    expect(results(form, order())).toEqual({
      total: { status: "ok", value: "1120" },
      per_person: { status: "unavailable" },
    });
    expect(results(form, order({ spice: "4" })).total).toEqual({ status: "ok", value: "1020" });
    expect(results(form, order({ spice: "7" })).total).toEqual({ status: "ok", value: "1120" });
    expect(results(form, order({ party_size: 2 }))).toEqual({
      total: { status: "ok", value: "1120" },
      per_person: { status: "ok", value: "560" },
    });
    expect(formatComputedValue("1120")).toBe("1,120");
  });
  it("任意のトッピングが空なら0円、割り勘人数が空なら未計算で保存できる", () => {
    const form = curry();
    const checked = normalizeAnswer(form, slots, order({ toppings: [] }));
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(results(form, checked.values)).toEqual({
      total: { status: "ok", value: "1000" },
      per_person: { status: "unavailable" },
    });
    expect(computedErrors(form, computeAll(form, slots, checked.values))).toEqual([]);
  });
  it("トッピングの選択数が入力制約を外れている間は金額を表示しない", () => {
    const raw = clone(CURRY_LUNCH_FORM);
    const toppings = raw.fields.toppings;
    if (toppings?.type !== "multiChoice") throw new Error("expected toppings");
    toppings.maxSelected = 1;
    const checked = validateForm(raw);
    if (!checked.ok) throw new Error(JSON.stringify(checked.issues));
    expect(results(checked.form, order({ toppings: ["egg", "cheese"] })).total).toEqual({
      status: "unavailable",
    });
    expect(results(checked.form, order({ toppings: ["cheese"] })).total).toEqual({
      status: "ok",
      value: "1100",
    });
  });
  it("欠席（○なし）なら注文欄と計算は適用外で、結果を返さない", () => {
    const form = curry();
    const values = { attendance: { s0: "no", s1: "no" } };
    expect(normalizeAnswer(form, slots, values)).toEqual({ ok: true, values });
    expect(results(form, values)).toEqual({});
    expect(projectComputed(form, computeAll(form, slots, values), "public")).toEqual({});
  });
  it("計算IDを values に入れた偽装は定義にない項目として拒否する", () => {
    const r = normalizeAnswer(curry(), slots, order({ total: "1" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join()).toContain("定義にない項目です: total");
  });
  it("候補を消して○が無くなった保存済み回答は、取得時に例外なく適用外になる", () => {
    const form = curry();
    const stored = normalizeAnswer(form, slots, order({ party_size: 2 }));
    if (!stored.ok) throw new Error("invalid");
    const now = currentValues(form, ["s1"], stored.values);
    expect(results(form, now, ["s1"])).toEqual({});
  });
});

describe("演算と端数", () => {
  const form = (expr: unknown, decimalPlaces = 0, extraFields = {}) =>
    validateForm({
      version: 2,
      fields: {
        availability: STANDARD_FORM.fields.availability,
        a: { type: "number", label: "A", visibility: "public" },
        b: { type: "number", label: "B", visibility: "public" },
        ...extraFields,
      },
      ui: {
        root: "root",
        elements: {
          root: { type: "Stack", props: {}, children: ["availability", "a", "b", "out"] },
          availability: { type: "SlotChoiceButtons", props: { value: bind("availability") } },
          a: { type: "NumberInput", props: { value: bind("a") } },
          b: { type: "NumberInput", props: { value: bind("b") } },
          out: { type: "ComputedValue", props: { label: "結果", value: { $computed: "/out" } } },
        },
      },
      computed: { out: { expr, decimalPlaces } },
    });
  const run = (expr: unknown, a: number, b: number, places = 0) => {
    const r = form(expr, places);
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    return computeAll(r.form, ["s0"], { availability: { s0: "yes" }, a, b }).get("out");
  };
  const A = { field: "a" },
    B = { field: "b" };
  const op = (name: string, l: unknown, r: unknown) => ({ op: name, args: [l, r] });
  it("上限・下限を省略した数値入力にも既定の入力範囲を適用する", () => {
    expect(run(A, NUMBER_LIMIT, 0)).toEqual({ status: "ok", value: String(NUMBER_LIMIT) });
    expect(run(A, NUMBER_LIMIT + 1, 0)).toEqual({ status: "unavailable" });
    expect(run(A, -NUMBER_LIMIT - 1, 0)).toEqual({ status: "unavailable" });
  });
  it("入れ子で演算順を表す（(a−b)×3 と a−(b×3)）", () => {
    expect(run(op("multiply", op("subtract", A, B), { literal: 3 }), 10, 4)).toEqual({
      status: "ok",
      value: "18",
    });
    expect(run(op("subtract", A, op("multiply", B, { literal: 3 })), 10, 4)).toEqual({
      status: "ok",
      value: "-2",
    });
  });
  it("中間値は分数のまま正確に扱い、最後に丸める", () => {
    // (1/3) × 3 = 1 exactly; floating point would not matter here, but 1/3 + 1/3 + 1/3 must be 1.
    const third = op("divide", { literal: 1 }, { literal: 3 });
    expect(run(op("multiply", third, { literal: 3 }), 0, 0, 6)).toEqual({
      status: "ok",
      value: "1.000000",
    });
    expect(run(op("add", op("add", third, third), third), 0, 0, 2)).toEqual({
      status: "ok",
      value: "1.00",
    });
  });
  it("ちょうど半分は絶対値が大きい側へ丸め、0 に負号を付けない", () => {
    expect(run(op("divide", A, B), 5, 2)).toEqual({ status: "ok", value: "3" });
    expect(run(op("divide", A, B), -5, 2)).toEqual({ status: "ok", value: "-3" });
    expect(run(op("divide", A, B), 7, 4, 1)).toEqual({ status: "ok", value: "1.8" });
    expect(run(op("divide", A, B), -7, 4, 1)).toEqual({ status: "ok", value: "-1.8" });
    expect(run(op("divide", A, B), -1, 3)).toEqual({ status: "ok", value: "0" });
    expect(run(op("divide", A, B), -1, 300, 2)).toEqual({ status: "ok", value: "0.00" });
    expect(run(op("multiply", A, B), 0, -5)).toEqual({ status: "ok", value: "0" });
    expect(roundRational({ n: -1n, d: 2n }, 0)).toEqual({ ok: true, value: "-1" });
    expect(roundRational({ n: 1n, d: 8n }, 2)).toEqual({ ok: true, value: "0.13" });
  });
  it("0除算と上限超過はエラー（原因つき）", () => {
    expect(run(op("divide", A, B), 5, 0)).toEqual({ status: "error", cause: "divideByZero" });
    // 1e6^2 = 1e12 is the limit; one more is over it after rounding.
    expect(run(op("multiply", A, B), 1_000_000, 1_000_000)).toEqual({
      status: "ok",
      value: "1000000000000",
    });
    expect(run(op("add", op("multiply", A, B), { literal: 1 }), 1_000_000, 1_000_000)).toEqual({
      status: "error",
      cause: "overflow",
    });
    // 128-bit limit on intermediate values (checked after each reduction).
    let big: unknown = A;
    for (let i = 0; i < 6; i++) big = op("multiply", big, A);
    expect(run(op("divide", big, big), 1_000_000, 1)).toEqual({
      status: "error",
      cause: "overflow",
    });
    expect(applyOp("multiply", { n: 1n << 127n, d: 1n }, rational(2))).toEqual({
      ok: false,
      cause: "overflow",
    });
    expect(applyOp("divide", rational(1), rational(0))).toEqual({
      ok: false,
      cause: "divideByZero",
    });
  });
  it("任意の数値が空なら未計算（エラーではない）", () => {
    const r = form(op("divide", A, B));
    if (!r.ok) throw new Error();
    expect(computeAll(r.form, ["s0"], { availability: { s0: "yes" }, a: 1 }).get("out")).toEqual({
      status: "unavailable",
    });
  });
});

describe("定義の検証（version 2）", () => {
  const base = () => clone(CURRY_LUNCH_FORM) as unknown as Record<string, any>;
  it("version 1 は従来どおりで、computed・pricing・ComputedValue を拒否する", () => {
    for (const t of FORM_TEMPLATES.filter((t) => t.form.version === 1))
      expect(validateForm(t.form).ok).toBe(true);
    expect(issuesOf({ ...clone(STANDARD_FORM), computed: {} }).length).toBeGreaterThan(0);
    expect(
      issuesOf({ ...clone(STANDARD_FORM), pricing: { currency: "JPY", amounts: {} } }).length,
    ).toBeGreaterThan(0);
    const v1WithDisplay = { ...base(), version: 1 };
    delete v1WithDisplay.computed;
    delete v1WithDisplay.pricing;
    expect(
      issuesOf(v1WithDisplay)
        .map((i) => i.message)
        .join(),
    ).toContain("カタログにない部品");
  });
  it.each([
    ["未知の演算", (d: any) => (d.computed.total.expr.op = "pow"), "op は"],
    ["未知のキー", (d: any) => (d.computed.total.expr.args[0].extra = 1), "式は"],
    ["引数の数", (d: any) => d.computed.total.expr.args.push({ literal: 1 }), "args は"],
    ["小数の定数", (d: any) => (d.computed.total.expr.args[0] = { literal: 1.5 }), "定数は"],
    [
      "大きすぎる定数",
      (d: any) => (d.computed.total.expr.args[0] = { literal: 1_000_001 }),
      "定数は",
    ],
    [
      "参照切れ",
      (d: any) => (d.computed.total.expr.args[0] = { field: "nothing" }),
      "項目「nothing」がありません",
    ],
    [
      "型違い（field に選択）",
      (d: any) => (d.computed.total.expr.args[0] = { field: "curry" }),
      "number の項目だけ",
    ],
    [
      "型違い（価格に数値）",
      (d: any) => (d.computed.total.expr.args[0] = { selectedPrice: "party_size" }),
      "singleChoice・multiChoice",
    ],
    [
      "価格表の不足",
      (d: any) => delete d.pricing.amounts.spice["7"],
      "選択肢「7」の金額がありません",
    ],
    ["価格表がない項目", (d: any) => delete d.pricing.amounts.curry, "価格表"],
    ["価格の範囲", (d: any) => (d.pricing.amounts.curry.keema = -1), "金額は"],
    ["円の小数", (d: any) => (d.computed.total.decimalPlaces = 2), "decimalPlaces を 0"],
    ["小数桁の上限", (d: any) => (d.computed.total.decimalPlaces = 7), "decimalPlaces"],
    [
      "必須項目の ifHidden",
      (d: any) => (d.computed.total.expr.args[0] = { selectedPrice: "curry", ifHidden: 0 }),
      "ifHidden",
    ],
    [
      "ifHidden は 0 だけ",
      (d: any) =>
        (d.computed.total.expr.args[1].args[1] = { selectedPrice: "toppings", ifHidden: 1 }),
      "ifHidden",
    ],
    [
      "表示部品がない計算",
      (d: any) => delete d.computed.total && (d.computed.extra = d.computed.per_person),
      "ComputedValue がありません",
    ],
    [
      "計算の二重表示",
      (d: any) => (d.ui.elements.per_person.props.value.$computed = "/total"),
      "複数の部品",
    ],
    [
      "存在しない計算の表示",
      (d: any) => (d.ui.elements.total.props.value.$computed = "/nothing"),
      "計算「nothing」がありません",
    ],
    ["項目IDとの重複", (d: any) => (d.computed.curry = d.computed.total), "項目IDと重複"],
    ["空の computed", (d: any) => (d.computed = {}), "1つ以上"],
  ])("%s を拒否する", (_name, mutate, message) => {
    const def = base();
    mutate(def);
    expect(
      issuesOf(def)
        .map((i) => `${i.path} ${i.message}`)
        .join("\n"),
    ).toContain(message);
  });
  it("計算は10個・深さ8・32ノードまで", () => {
    const many = base();
    for (let i = 0; i < 10; i++)
      many.computed[`c${i}`] = { expr: { literal: 1 }, decimalPlaces: 0 };
    expect(
      issuesOf(many)
        .map((i) => i.message)
        .join(),
    ).toContain("10個まで");
    const deep = base();
    let expr: unknown = { literal: 1 };
    for (let i = 0; i < 8; i++) expr = { op: "add", args: [expr, { literal: 1 }] };
    deep.computed.total.expr = expr;
    expect(
      issuesOf(deep)
        .map((i) => i.message)
        .join(),
    ).toContain("8段まで");
    const wide = base();
    const leaf = () => ({ literal: 1 });
    const tree = (d: number): unknown =>
      d === 1 ? leaf() : { op: "add", args: [tree(d - 1), tree(d - 1)] };
    wide.computed.total.expr = tree(6); // 63 nodes, depth 6
    expect(
      issuesOf(wide)
        .map((i) => i.message)
        .join(),
    ).toContain("32ノードまで");
  });
  it("入力にかかわらず0で割る式や定数だけで上限を超える式は作成時に拒否する", () => {
    const broken = base();
    const big = { literal: 1_000_000 };
    const zero = { literal: 0 };
    broken.computed.total.expr = { op: "divide", args: [{ literal: 1 }, zero] };
    expect(issuesOf(broken)).toContainEqual({
      path: "computed.total.expr",
      message: expect.stringContaining("0で割る"),
    });
    broken.computed.total.expr = {
      op: "divide",
      args: [{ field: "party_size" }, { op: "subtract", args: [big, big] }],
    };
    expect(issuesOf(broken)).toContainEqual({
      path: "computed.total.expr",
      message: expect.stringContaining("0で割る"),
    });
    const atLimit = { op: "multiply", args: [big, big] };
    broken.computed.total.expr = atLimit;
    expect(validateForm(broken).ok).toBe(true);
    broken.computed.total.expr = { op: "add", args: [atLimit, { literal: 1 }] };
    expect(issuesOf(broken)).toContainEqual({
      path: "computed.total.expr",
      message: expect.stringContaining("上限"),
    });
    let large: unknown = big;
    for (let i = 0; i < 6; i++) large = { op: "multiply", args: [large, big] };
    broken.computed.total.expr = { op: "divide", args: [{ field: "party_size" }, large] };
    expect(issuesOf(broken)).toContainEqual({
      path: "computed.total.expr",
      message: expect.stringContaining("上限"),
    });
  });
  it("深く入れ子になったJSONでも例外を出さずに拒否する", () => {
    const def = base();
    let expr: unknown = { literal: 1 };
    for (let i = 0; i < 2000; i++) expr = { op: "add", args: [expr, { literal: 1 }] };
    def.computed.total.expr = expr;
    expect(() => validateForm(def)).not.toThrow();
    expect(validateForm(def).ok).toBe(false);
    let arrays: unknown = 1;
    for (let i = 0; i < 4000; i++) arrays = [arrays];
    expect(parseExpr({ literal: arrays }, "x")).toMatchObject({ ok: false });
    expect(parseExpr({ op: "add", args: arrays }, "x")).toMatchObject({ ok: false });
  });
});

describe("計算結果の公開範囲", () => {
  const privateForm = () => {
    const r = validateForm({
      version: 2,
      fields: {
        availability: STANDARD_FORM.fields.availability,
        meal: {
          type: "singleChoice",
          label: "食事",
          visibility: "public",
          options: [
            { value: "a", label: "A" },
            { value: "b", label: "B" },
          ],
        },
        vip: { type: "boolean", label: "招待枠", visibility: "organizer" },
        extra: {
          type: "multiChoice",
          label: "追加",
          visibility: "organizer",
          options: [
            { value: "x", label: "X" },
            { value: "y", label: "Y" },
          ],
        },
      },
      ui: {
        root: "root",
        elements: {
          root: {
            type: "Stack",
            props: {},
            children: ["availability", "meal", "pub", "secret", "vipBox", "fallback"],
          },
          availability: { type: "SlotChoiceButtons", props: { value: bind("availability") } },
          meal: { type: "Select", props: { value: bind("meal") } },
          pub: {
            type: "ComputedValue",
            props: { label: "食事代", value: { $computed: "/meal_price" } },
          },
          secret: {
            type: "Section",
            props: { title: "招待" },
            children: ["vip", "extraBox"],
          },
          vip: { type: "Checkbox", props: { value: bind("vip") } },
          extraBox: {
            type: "Section",
            props: { title: "追加" },
            children: ["extra"],
            visible: { $state: "/vip", eq: true },
          },
          extra: { type: "CheckboxGroup", props: { value: bind("extra") } },
          vipBox: {
            type: "Section",
            props: { title: "招待の食事代" },
            children: ["vip_price"],
            visible: { $state: "/vip", eq: true },
          },
          vip_price: {
            type: "ComputedValue",
            props: { label: "招待", value: { $computed: "/vip_price" } },
          },
          fallback: {
            type: "ComputedValue",
            props: { label: "追加込み", value: { $computed: "/with_extra" } },
          },
        },
      },
      pricing: {
        currency: "JPY",
        amounts: { meal: { a: 1000, b: 0 }, extra: { x: 100, y: 200 } },
      },
      computed: {
        meal_price: { expr: { selectedPrice: "meal" }, decimalPlaces: 0 },
        // Public fields only, but shown under a condition on an organizer-only field.
        vip_price: { expr: { selectedPrice: "meal" }, decimalPlaces: 0 },
        // Reads an organizer-only field (whose ancestor is conditional) through the hidden fallback.
        with_extra: {
          expr: {
            op: "divide",
            args: [{ selectedPrice: "meal" }, { selectedPrice: "extra", ifHidden: 0 }],
          },
          decimalPlaces: 0,
        },
      },
    });
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    return r.form;
  };
  it("式・表示条件・祖先・ifHidden の参照先まで辿って、主催者のみなら主催者限定にする", () => {
    expect(Object.fromEntries(computedScopes(privateForm()))).toEqual({
      meal_price: "public",
      vip_price: "organizer",
      with_extra: "organizer",
    });
    expect(Object.fromEntries(computedScopes(curry()))).toEqual({
      total: "public",
      per_person: "public",
    });
  });
  it("公開の取得には公開の計算だけを渡し、エラーの原因はどこにも渡さない", () => {
    const form = privateForm();
    // vip unchecked → extra hidden → ifHidden 0 → divide by zero.
    const outcomes = computeAll(form, ["s0"], { availability: { s0: "yes" }, meal: "a" });
    expect(outcomes.get("with_extra")).toEqual({ status: "error", cause: "divideByZero" });
    expect(projectComputed(form, outcomes, "public")).toEqual({
      meal_price: { status: "ok", value: "1000" },
    });
    expect(projectComputed(form, outcomes, "organizer")).toEqual({
      meal_price: { status: "ok", value: "1000" },
      with_extra: { status: "error" },
    });
    expect(projectComputed(form, outcomes, "self")).toEqual(
      projectComputed(form, outcomes, "organizer"),
    );
    // A private failure is rejected without its name, value or cause.
    const errors = computedErrors(form, outcomes);
    expect(errors).toEqual(["計算できない項目があります。入力内容を確認してください。"]);
    expect(errors.join()).not.toMatch(/追加込み|0で割る|with_extra/);
    const ok = computeAll(form, ["s0"], {
      availability: { s0: "yes" },
      meal: "a",
      vip: true,
      extra: ["x", "y"],
    });
    expect(projectComputed(form, ok, "organizer")).toEqual({
      meal_price: { status: "ok", value: "1000" },
      vip_price: { status: "ok", value: "1000" },
      with_extra: { status: "ok", value: "3" },
    });
    expect(projectComputed(form, ok, "public")).toEqual({
      meal_price: { status: "ok", value: "1000" },
    });
  });
  it("公開の計算エラーは名前と原因つきで拒否し、version 1 は計算結果を持たない", () => {
    const def = clone(CURRY_LUNCH_FORM) as unknown as Record<string, any>;
    def.computed.per_person.expr.args[1] = {
      op: "subtract",
      args: [{ field: "party_size" }, { literal: 2 }],
    };
    const r = validateForm(def);
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    const outcomes = computeAll(r.form, slots, order({ party_size: 2 }));
    expect(computedErrors(r.form, outcomes)).toEqual([
      "「1人あたり」を計算できません（0で割る計算になります）。入力を見直してください。",
    ]);
    expect(projectComputed(r.form, outcomes, "public")).toEqual({
      total: { status: "ok", value: "1120" },
      per_person: { status: "error" },
    });
    expect(projectComputed(STANDARD_FORM, outcomes, "organizer")).toBeUndefined();
    expect(computeAll(STANDARD_FORM, slots, { availability: { s0: "yes" } }).size).toBe(0);
  });
});
