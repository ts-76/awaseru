import { describe, expect, it } from "vitest";
import {
  CATALOG,
  FORM_TEMPLATES,
  MAX_ANSWER_BYTES,
  MAX_FORM_BYTES,
  STANDARD_FORM,
  maxAnswerBytes,
  validateForm,
  type FormDefinition,
} from "../shared/form";

const bind = (fieldId: string) => ({ $bindState: `/${fieldId}` });
/** ○△× + a public choice + an organizer text inside one section. */
// oxlint-disable-next-line typescript/no-explicit-any
function base(): any {
  return {
    version: 1,
    fields: {
      availability: {
        type: "perSlot.choice",
        label: "参加できますか",
        visibility: "public",
        options: [
          { value: "yes", label: "○", score: 1 },
          { value: "no", label: "×", score: 0 },
        ],
      },
      format: {
        type: "singleChoice",
        label: "参加形式",
        visibility: "public",
        options: [
          { value: "online", label: "オンライン" },
          { value: "venue", label: "会場" },
        ],
      },
      memo: { type: "text", label: "メモ", visibility: "organizer", maxLength: 50 },
    },
    ui: {
      root: "root",
      elements: {
        root: { type: "Stack", props: {}, children: ["availability", "more"] },
        availability: { type: "SlotChoiceButtons", props: { value: bind("availability") } },
        more: { type: "Section", props: { title: "その他" }, children: ["format", "memo"] },
        format: { type: "Select", props: { value: bind("format") } },
        memo: { type: "TextInput", props: { value: bind("memo") } },
      },
    },
  };
}
const issues = (def: unknown) => {
  const r = validateForm(def);
  if (r.ok) throw new Error("accepted");
  return r.issues;
};
const rejects = (def: unknown, pattern: RegExp, path?: string) => {
  const found = issues(def);
  expect(found.map((i) => i.message).join("\n")).toMatch(pattern);
  if (path !== undefined) expect(found.map((i) => i.path)).toContain(path);
};

describe("定義の検証：受け付けるもの", () => {
  it("標準定義と全テンプレートが validateForm を通り、上限内に収まる", () => {
    expect(FORM_TEMPLATES.map((t) => t.id)).toEqual([
      "standard",
      "yes-no",
      "five-scale",
      "attendance",
      "format",
      "curry-lunch",
    ]);
    for (const t of FORM_TEMPLATES) {
      const r = validateForm(t.form);
      expect(r, t.id).toEqual({ ok: true, form: t.form });
      expect(new TextEncoder().encode(JSON.stringify(t.form)).length).toBeLessThan(MAX_FORM_BYTES);
    }
  });
  it("標準定義は id availability・yes/maybe/no・score 1/0/0・○△×", () => {
    const field = STANDARD_FORM.fields.availability!;
    expect(field.type).toBe("perSlot.choice");
    if (field.type !== "perSlot.choice") return;
    expect(field.options).toEqual([
      { value: "yes", label: "○", score: 1 },
      { value: "maybe", label: "△", score: 0 },
      { value: "no", label: "×", score: 0 },
    ]);
    expect(field.visibility).toBe("public");
    const five = FORM_TEMPLATES.find((t) => t.id === "five-scale")!.form.fields.preference!;
    expect(five.type === "perSlot.choice" && five.options.map((o) => o.score)).toEqual([
      5, 4, 3, 2, 1,
    ]);
    const attendance = FORM_TEMPLATES.find((t) => t.id === "attendance")!.form.fields;
    expect(attendance.dietary?.visibility).toBe("organizer");
  });
  it("既定値を補い（主項目の required、multiline）、全部品の型が使える", () => {
    const r = validateForm(base());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.form.fields.availability!.required).toBe(true);
    expect(r.form.fields.format!.required).toBe(false);
    expect(r.form.fields.memo).toMatchObject({ multiline: false });
    expect(Object.keys(CATALOG)).toHaveLength(14);
  });
  it("constructor・toString などの id と値を通常の名前として扱う", () => {
    const def = base();
    def.fields.constructor = { ...def.fields.format, label: "コンストラクタ" };
    def.fields.constructor.options = [
      { value: "constructor", label: "A" },
      { value: "__proto__", label: "B" },
    ];
    def.ui.elements.toString = { type: "RadioGroup", props: { value: bind("constructor") } };
    def.ui.elements.more.children.push("toString");
    def.ui.elements.hasOwnProperty = {
      type: "Text",
      props: { content: "条件つき" },
      visible: { $state: "/constructor", eq: "__proto__" },
    };
    def.ui.elements.more.children.push("hasOwnProperty");
    const r = validateForm(JSON.parse(JSON.stringify(def)));
    expect(r.ok).toBe(true);
    // A field named constructor that is never bound is still reported, not ignored.
    const unbound = base();
    unbound.fields.constructor = unbound.fields.format;
    rejects(unbound, /「constructor」を表示する入力部品がありません/);
    // Binding to an inherited name that is not a field is a broken reference.
    const inherited = base();
    inherited.ui.elements.format.props.value = bind("constructor");
    rejects(inherited, /項目「constructor」がありません/);
  });
});

describe("定義の検証：拒否するもの", () => {
  it("JSONでない・version違い・未知のキー", () => {
    rejects(undefined, /JSON/);
    rejects({ ...base(), version: 3 }, /version/);
    // Version 2 needs computed values (R23); version 1 keeps its schema.
    rejects({ ...base(), version: 2 }, /computed/);
    rejects({ ...base(), extra: 1 }, /extra/);
    const el = base();
    el.ui.elements.format.on = { press: { action: "x" } };
    rejects(el, /on/, "ui.elements.format");
  });
  it("カタログ外の部品・項目型", () => {
    const def = base();
    def.ui.elements.format.type = "Html";
    rejects(def, /カタログにない部品/, "ui.elements.format.type");
    const field = base();
    field.fields.format.type = "file";
    rejects(field, /項目の type/, "fields.format.type");
  });
  it("未知の props と $template・$cond などの式", () => {
    const unknown = base();
    unknown.ui.elements.more.props.style = "color:red";
    rejects(unknown, /style/, "ui.elements.more.props");
    const template = base();
    template.ui.elements.more.props.title = { $template: "${/memo}" };
    rejects(template, /string|文字列/, "ui.elements.more.props.title");
    const cond = base();
    cond.ui.elements.format.props.value = { $cond: { $state: "/memo" }, $then: "a" };
    rejects(cond, /\$cond/);
    const text = base();
    text.ui.elements.root.children.push("t");
    text.ui.elements.t = { type: "Text", props: { content: { $state: "/memo" } } };
    rejects(text, /string|文字列/, "ui.elements.t.props.content");
    const twoBindings = base();
    twoBindings.ui.elements.format.props.value = { $bindState: "/format", $bindItem: "x" };
    rejects(twoBindings, /\$bindItem/);
    const visibleKey = base();
    visibleKey.ui.elements.format.visible = { $state: "/availability", eq: "yes", neq: "no" };
    rejects(visibleKey, /visible は/);
  });
  it("葉の部品に children を持たせられない", () => {
    const def = base();
    def.ui.elements.format.children = ["memo"];
    expect(validateForm(def).ok).toBe(false);
  });
  it("参照切れ（子要素・束縛・条件・root）", () => {
    const child = base();
    child.ui.elements.root.children.push("missing");
    rejects(child, /子要素「missing」がありません/);
    const binding = base();
    binding.ui.elements.format.props.value = bind("nothing");
    rejects(binding, /項目「nothing」がありません/);
    const cond = base();
    cond.ui.elements.memo.visible = { $state: "/nothing", eq: "x" };
    rejects(cond, /条件の項目「nothing」がありません/);
    rejects({ ...base(), ui: { ...base().ui, root: "nope" } }, /root の要素「nope」/);
  });
  it("部品と項目の型不一致（TextInput と multiline も含む）", () => {
    const def = base();
    def.ui.elements.format.type = "Checkbox";
    rejects(def, /部品 Checkbox は boolean/);
    const primary = base();
    primary.ui.elements.availability.type = "RadioGroup";
    rejects(primary, /RadioGroup は singleChoice/);
    const multi = base();
    multi.fields.memo.multiline = true;
    rejects(multi, /TextArea を使ってください/);
  });
  it("同じ項目の重複参照・入力部品のない項目", () => {
    const dup = base();
    dup.ui.elements.memo2 = { type: "TextInput", props: { value: bind("memo") } };
    dup.ui.elements.more.children.push("memo2");
    rejects(dup, /複数の部品から参照/);
    const missing = base();
    missing.ui.elements.more.children = ["format"];
    delete missing.ui.elements.memo;
    rejects(missing, /「memo」を表示する入力部品がありません/);
  });
  it("孤立要素・親が2つ・root を子にする・循環", () => {
    const orphan = base();
    orphan.ui.elements.lonely = { type: "Text", props: { content: "x" } };
    rejects(orphan, /root から辿れません/, "ui.elements.lonely");
    const twoParents = base();
    twoParents.ui.elements.root.children.push("format");
    rejects(twoParents, /親はちょうど1つ/);
    const rootChild = base();
    rootChild.ui.elements.more.children.push("root");
    rejects(rootChild, /root の要素は子にできません/);
    const cycle = base();
    cycle.ui.elements.a = { type: "Stack", props: {}, children: ["b"] };
    cycle.ui.elements.b = { type: "Stack", props: {}, children: ["a"] };
    rejects(cycle, /循環/);
    const self = base();
    self.ui.elements.s = { type: "Stack", props: {}, children: ["s"] };
    rejects(self, /循環/);
  });
  it("入れ子の深さは4段まで", () => {
    const ok = base();
    ok.ui.elements.root.children = ["l2"];
    ok.ui.elements.l2 = { type: "Stack", props: {}, children: ["l3"] };
    ok.ui.elements.l3 = {
      type: "Section",
      props: { title: "x" },
      children: ["availability", "more"],
    };
    // more (depth 4) holds format/memo at depth 5.
    rejects(ok, /入れ子が深すぎます（4段まで）/);
    ok.ui.elements.l3.children = ["availability", "format", "memo"];
    delete ok.ui.elements.more;
    expect(validateForm(ok).ok).toBe(true);
  });
  it("主項目が0個・2個", () => {
    const none = base();
    delete none.fields.availability;
    none.ui.elements.root.children = ["more"];
    delete none.ui.elements.availability;
    rejects(none, /ちょうど1つ.*現在0個/);
    const two = base();
    two.fields.second = { ...two.fields.availability, label: "二つ目" };
    two.ui.elements.second = { type: "SlotChoiceSelect", props: { value: bind("second") } };
    two.ui.elements.root.children.push("second");
    rejects(two, /現在2個/);
  });
  it("主項目を主催者のみ・任意にできない", () => {
    const organizer = base();
    organizer.fields.availability.visibility = "organizer";
    rejects(organizer, /主項目は「リンクを知っている人」/, "fields.availability.visibility");
    const optional = base();
    optional.fields.availability.required = false;
    rejects(optional, /主項目は必須/);
  });
  it("主項目の部品・祖先に visible を置けない", () => {
    const self = base();
    self.ui.elements.availability.visible = { $state: "/format", eq: "venue" };
    rejects(self, /主項目の入力部品とその親要素/);
    const ancestor = base();
    ancestor.ui.elements.root.children = ["wrap", "more"];
    ancestor.ui.elements.wrap = {
      type: "Section",
      props: { title: "候補" },
      children: ["availability"],
      visible: { $state: "/format", eq: "venue" },
    };
    rejects(ancestor, /主項目の入力部品とその親要素/, "ui.elements.wrap.visible");
  });
  it("公開項目の部品・公開項目を含む要素の条件は非公開項目を参照できない", () => {
    const leaf = base();
    leaf.ui.elements.more.children = ["memo", "format"];
    leaf.ui.elements.format.visible = { $state: "/memo", eq: "x" };
    rejects(leaf, /主催者のみの項目「memo」は使えません/);
    const section = base();
    section.fields.secret = {
      type: "singleChoice",
      label: "秘密",
      visibility: "organizer",
      options: [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ],
    };
    section.ui.elements.secret = { type: "Select", props: { value: bind("secret") } };
    section.ui.elements.root.children = ["availability", "secret", "more"];
    section.ui.elements.more.visible = { $state: "/secret", eq: "a" };
    rejects(section, /主催者のみの項目「secret」は使えません/, "ui.elements.more.visible");
    // Without a public field inside, the section may depend on the organizer field.
    section.ui.elements.more.children = ["memo"];
    section.ui.elements.root.children.push("format");
    expect(validateForm(section).ok).toBe(true);
  });
  it("条件の参照先は描画順で前（自分・子・後ろは不可）", () => {
    const later = base();
    later.ui.elements.availability.visible = undefined;
    later.ui.elements.memo.visible = undefined;
    later.ui.elements.more.children = ["memo", "format"];
    later.ui.elements.memo.visible = { $state: "/format", eq: "venue" };
    rejects(later, /この要素より前に表示される項目/);
    const own = base();
    own.ui.elements.format.visible = { $state: "/format", eq: "venue" };
    rejects(own, /この要素より前/);
    const child = base();
    child.ui.elements.more.visible = { $state: "/format", eq: "venue" };
    rejects(child, /この要素より前/);
  });
  it("演算子と項目型・値の対応", () => {
    const cases: [unknown, RegExp][] = [
      [{ $state: "/availability", eq: "yes" }, /eq は singleChoice・boolean・number/],
      [{ $state: "/format", anySlot: "online" }, /anySlot は主項目/],
      [{ $state: "/availability", anySlot: "maybe" }, /「maybe」は項目の選択肢にありません/],
      [{ $state: "/format", eq: "train" }, /「train」は項目の選択肢にありません/],
      [{ $state: "/format", in: ["online", "bus"] }, /「bus」は項目の選択肢にありません/],
      [{ $state: "/format", eq: true }, /選択肢にありません/],
    ];
    for (const [visible, pattern] of cases) {
      const def = base();
      def.ui.elements.memo.visible = visible;
      rejects(def, pattern);
    }
    const text = base();
    text.ui.elements.root.children.push("after");
    text.ui.elements.after = {
      type: "Text",
      props: { content: "x" },
      visible: { $state: "/memo", eq: "a" },
    };
    rejects(text, /eq は singleChoice・boolean・number/);
  });
  it("文字数・選択肢数・値の形式・重複", () => {
    const longLabel = base();
    longLabel.fields.format.label = "あ".repeat(61);
    rejects(longLabel, /60/, "fields.format.label");
    const tooMany = base();
    tooMany.fields.availability.options = Array.from({ length: 8 }, (_, i) => ({
      value: `v${i}`,
      label: "x",
      score: 0,
    }));
    rejects(tooMany, /7/, "fields.availability.options");
    const value = base();
    value.fields.format.options[0].value = "Online!";
    rejects(value, /選択肢の値は英小文字/);
    const dup = base();
    dup.fields.format.options[1].value = "online";
    rejects(dup, /選択肢の値が重複/);
    const id = base();
    id.fields.Bad = id.fields.memo;
    rejects(id, /項目IDは英小文字/);
    const score = base();
    score.fields.availability.options[0].score = 11;
    rejects(score, /10/);
    const range = base();
    range.fields.n = { type: "number", label: "n", visibility: "public", min: 5, max: 1 };
    rejects(range, /max は min 以上/);
    const multi = base();
    multi.fields.m = {
      type: "multiChoice",
      label: "m",
      visibility: "public",
      options: [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ],
      maxSelected: 3,
    };
    rejects(multi, /minSelected ≦ maxSelected ≦ 選択肢の数/);
    const noVisibility = base();
    delete noVisibility.fields.memo.visibility;
    rejects(noVisibility, /公開範囲は/);
  });
  it("上限超過：要素60・項目 主項目+20・定義16KB・回答8KB", () => {
    const elements = base();
    for (let i = 0; i < 56; i++) {
      elements.ui.elements[`t${i}`] = { type: "Text", props: { content: "x" } };
      elements.ui.elements.more.children.push(`t${i}`);
    }
    rejects(elements, /要素は60個まで/);
    const fields = base();
    for (let i = 0; i < 19; i++) {
      fields.fields[`b${i}`] = { type: "boolean", label: "b", visibility: "public" };
      fields.ui.elements[`b${i}`] = { type: "Checkbox", props: { value: bind(`b${i}`) } };
      fields.ui.elements.more.children.push(`b${i}`);
    }
    rejects(fields, /主項目以外の項目は20個まで/);
    delete fields.fields.b18;
    fields.ui.elements.more.children.pop();
    delete fields.ui.elements.b18;
    expect(validateForm(fields).ok).toBe(true);
    const bytes = base();
    bytes.ui.elements.root.children.push("big");
    bytes.ui.elements.big = { type: "Stack", props: {}, children: [] };
    for (let i = 0; i < 40; i++) {
      bytes.ui.elements[`x${i}`] = { type: "Text", props: { content: "あ".repeat(150) } };
      bytes.ui.elements.big.children.push(`x${i}`);
    }
    rejects(bytes, /定義が大きすぎます/);
    const answer = base();
    for (const id of ["t1", "t2", "t3"]) {
      answer.fields[id] = { type: "text", label: id, visibility: "public", maxLength: 1000 };
      answer.ui.elements[id] = { type: "TextInput", props: { value: bind(id) } };
      answer.ui.elements.more.children.push(id);
    }
    rejects(answer, /回答1件の最大サイズ/);
    answer.fields.t3.maxLength = 100;
    const r = validateForm(answer);
    expect(r.ok).toBe(true);
    if (r.ok) expect(maxAnswerBytes(r.form)).toBeLessThanOrEqual(MAX_ANSWER_BYTES);
  });
  it("入力が16KB以内でも既定値を補った定義が16KBを超える場合は拒否", () => {
    const form = base();
    const ids = Array.from({ length: 40 }, (_, index) => `text${index}`);
    for (const id of ids) {
      form.ui.elements[id] = { type: "Text", props: { content: "x" } };
      form.ui.elements.more.children.push(id);
    }
    const bytes = () => new TextEncoder().encode(JSON.stringify(form)).length;
    let remaining = MAX_FORM_BYTES - bytes();
    for (const id of ids) {
      const added = Math.min(remaining, 499);
      form.ui.elements[id].props.content += "x".repeat(added);
      remaining -= added;
    }
    expect(bytes()).toBe(MAX_FORM_BYTES);
    rejects(form, /定義が大きすぎます/);
  });
  it("__proto__ キーは場所を問わず拒否し、プロトタイプを汚さない", () => {
    const fields = JSON.parse(
      JSON.stringify(base()).replace('"memo":{', '"__proto__":{"polluted":true},"memo":{'),
    );
    rejects(fields, /__proto__/);
    const props = JSON.parse(
      JSON.stringify(base()).replace('"props":{}', '"props":{"__proto__":{}}'),
    );
    rejects(props, /__proto__/);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it("深い入れ子・循環参照の入力でも例外を出さずに拒否する", () => {
    const deep = JSON.parse("[".repeat(8000) + "]".repeat(8000));
    expect(validateForm({ ...base(), extra: deep }).ok).toBe(false);
    const cyclic = base();
    cyclic.self = cyclic;
    rejects(cyclic, /JSON/);
  });
  it("返す定義は解析後の値（入力の別物を共有しない）", () => {
    const def = base();
    const r = validateForm(def);
    expect(r.ok && r.form).not.toBe(def);
    const form = (r as { form: FormDefinition }).form;
    expect(form.ui.elements.memo).toEqual({ type: "TextInput", props: { value: bind("memo") } });
  });
});
