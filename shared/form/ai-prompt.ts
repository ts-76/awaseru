import { CATALOG, COMPONENT_TYPES, FIELD_TYPES, V1_COMPONENT_TYPES } from "./catalog";
import {
  MAX_ANSWER_BYTES,
  MAX_COMPUTED,
  MAX_COMPUTED_ABS,
  MAX_DECIMAL_PLACES,
  MAX_DEPTH,
  MAX_ELEMENTS,
  MAX_EXPR_DEPTH,
  MAX_EXPR_NODES,
  MAX_EXTRA_FIELDS,
  MAX_FORM_BYTES,
  MAX_LITERAL,
  MAX_PRICE,
  NUMBER_LIMIT,
} from "./limits";
import type { FormDefinition } from "./schema";
import { CURRY_LUNCH_FORM, FORM_TEMPLATES } from "./templates";

/** The example in the prompt: a template that passes `validateForm`. */
export const AI_PROMPT_EXAMPLE: FormDefinition = FORM_TEMPLATES.find(
  (t) => t.id === "attendance",
)!.form;

/** The example of the computed-value prompt (version 2, R23). */
export const AI_PROMPT_COMPUTED_EXAMPLE: FormDefinition = CURRY_LUNCH_FORM;

/**
 * Instructions an organizer copies into any AI chat (R21, plan 3): the catalog,
 * the rules `validateForm` enforces and a valid example. The answer is the same
 * JSON that `create_poll` takes as `form` and the create page's JSON editor
 * accepts; both run it through `validateForm`. No model is called from the app.
 * By default it asks for version 1; with `computed` it asks for version 2 with
 * computed values and prices (R23).
 */
export function aiFormPrompt(request = "", options: { computed?: boolean } = {}): string {
  const computed = options.computed === true;
  const types = computed ? COMPONENT_TYPES : V1_COMPONENT_TYPES;
  const components = types
    .map((type) => {
      const entry = CATALOG[type] as {
        kind: string;
        accepts?: readonly string[];
        multiline?: boolean;
        description: string;
        props: { shape: Record<string, unknown> };
      };
      const props = Object.keys(entry.props.shape);
      const accepts = entry.accepts ? ` 項目型: ${entry.accepts.join("・")}。` : "";
      const multiline =
        entry.multiline === undefined ? "" : ` text は multiline: ${entry.multiline} の項目だけ。`;
      return `- ${type}（${entry.kind === "container" ? "children あり" : "children なし"}）: ${entry.description}。props: ${props.length ? props.join(", ") : "{}"}。${accepts}${multiline}`;
    })
    .join("\n");
  const shape = computed
    ? `{ "version": 2, "fields": { 項目ID: 項目 }, "ui": { "root": 要素ID, "elements": { 要素ID: 要素 } }, "computed": { 計算ID: 計算 }, "pricing": 価格表（任意） }`
    : `{ "version": 1, "fields": { 項目ID: 項目 }, "ui": { "root": 要素ID, "elements": { 要素ID: 要素 } } }`;
  const computedRules = computed
    ? `
## 計算項目（computed・pricing。version 2 のときだけ）
- computed は計算IDから { "expr": 式, "decimalPlaces": 0〜${MAX_DECIMAL_PLACES} の整数 } への対応表。計算IDは項目IDと同じ書式で、項目IDと重複させない。計算は${MAX_COMPUTED}個まで。
- 式は次のJSONの入れ子だけ（文字列の数式は書けない）:
  - {"literal": 整数}（絶対値${MAX_LITERAL}以下）
  - {"field": "項目ID"}（number の項目の入力値）
  - {"selectedPrice": "項目ID"}（singleChoice は選んだ1件の金額、multiChoice は選んだ金額の合計）。任意（required: false）の価格項目だけ "ifHidden": 0 を付けて、非表示の時を0円にできる
  - {"op": "add" | "subtract" | "multiply" | "divide", "args": [左, 右]}（引数はちょうど2つ。入れ子で括弧と順序を表す）
- 各式は深さ${MAX_EXPR_DEPTH}段・${MAX_EXPR_NODES}ノードまで。計算は分数で正確に行い、最後に decimalPlaces へ四捨五入（ちょうど半分は絶対値が大きい側）。結果は絶対値${MAX_COMPUTED_ABS}以下。
- pricing は { "currency": "JPY", "amounts": { 項目ID: { 選択肢の value: 0〜${MAX_PRICE}の整数（円） } } }。価格表を付けた項目は全選択肢に金額を書く（無料は0）。円の価格を使う計算の decimalPlaces は 0。
- 各計算IDは ComputedValue 部品 { "label": 表示名, "value": {"$computed": "/計算ID"}, "unit": 単位（任意） } でちょうど1回表示する。ComputedValue にも visible を付けられる。
- 計算部品や参照する項目が非表示なら結果は出ない。表示中の任意の数値・単一選択が空なら「未計算」、任意の複数選択が空なら0円。0除算や上限超過になる回答は送信できない。
- 計算結果の公開範囲は、式・表示条件が参照する項目のうち最も狭い範囲になる（主催者のみの項目を参照すると結果も主催者のみ）。
`
    : `
## 計算項目について
- この指示は version 1 用で、合計金額などの計算項目（computed）は使えない。計算が必要なら、作成画面の「計算項目を使う」を選んで指示をコピーし直す。
`;
  const example = computed ? AI_PROMPT_COMPUTED_EXAMPLE : AI_PROMPT_EXAMPLE;
  const exampleName = computed ? "カレーランチの合計金額" : "出欠＋人数＋食事の配慮";
  return `あなたは日程調整アプリ「awaseru」の回答フォーム定義（JSON）を作るアシスタントです。
次のルールをすべて守った JSON オブジェクトを1つだけ、説明やコードフェンスを付けずに出力してください。
この JSON はアプリの作成画面「JSONで編集」に貼り付けるか、MCP の create_poll の form 引数にそのまま渡します。アプリは同じ検証（validateForm）で確かめ、違反があれば作成できません。

## 依頼内容
${request.trim() || "（ここに作りたいフォームの説明を書いてください）"}

## 全体の形
${shape}
- 名前とコメントはアプリ共通の固定項目なので定義に含めない。
- 項目ID: 英小文字で始まる英小文字・数字・_ の32字以内。要素ID: 英字で始まる英数字・_・- の32字以内。
- 知らないキーは置かない（各オブジェクトは厳格に検証される）。__proto__ は使えない。

## 項目（fields）
共通: type, label（1〜60字）, help（任意・200字まで）, visibility（"public"=リンクを知っている人 / "organizer"=主催者のみ）, required（真偽値）。
項目型: ${FIELD_TYPES.join("・")}
- perSlot.choice: 候補日時ごとに答える主項目。ちょうど1つ必須。visibility は "public"、required は true。options は2〜7個の { value, label（1〜8字）, score（-10〜10の整数） }。score の合計で「最多」の候補が決まる。標準の○△×は value yes/maybe/no・label ○/△/×。
- singleChoice: options 2〜20個の { value, label（1〜40字） }。
- multiChoice: singleChoice と同じ options。任意で minSelected・maxSelected（1 ≦ min ≦ max ≦ 選択肢の数）。
- text: maxLength（1〜1000）、multiline（真偽値）。
- number: 整数。任意で min・max（-${NUMBER_LIMIT}〜${NUMBER_LIMIT}、min ≦ max）、unit（8字まで）。
- boolean: チェック1つ。required: true は「チェックが必要」の意味。
- 選択肢の value は英小文字・数字・_ の16字以内で、同じ項目の中で重複させない。

## 画面の部品（ui.elements）
要素: { "type": 部品, "props": {...}, "children": [要素ID...]（container のみ）, "visible": 条件（任意） }
使える部品はこれだけ（カタログ外の部品・HTML・スクリプト・スタイル・URL は使えない）:
${components}
- Section の title は空白を除いて1〜60字、description は300字まで。Text の content は空白を除いて1〜500字。入力部品の placeholder は100字まで。
- 入力部品の props.value は {"$bindState": "/項目ID"} の形だけ。式（$template・$cond・on など）は使えない。
- すべての項目は、型の合う入力部品からちょうど1回参照する。
- 要素は root から辿れる木にする（親はちょうど1つ、孤立・循環なし）。root からの入れ子は${MAX_DEPTH}段まで。

## 表示条件（visible）
次のどれか1つの形:
- {"$state": "/項目ID", "eq": 値} / {"$state": "/項目ID", "neq": 値}: singleChoice（選択肢の value）・boolean（true/false）・number（整数）
- {"$state": "/項目ID", "in": [value, ...]}: singleChoice・multiChoice
- {"$state": "/主項目ID", "anySlot": value}: どれかの候補でその選択肢を選んだ
ルール:
- 参照できるのは、その要素より前（描画順）に表示される項目だけ。
- 公開（public）の項目を表示する要素と、それを含む要素の条件は public の項目だけを参照できる。
- 主項目の入力部品とその親要素には visible を付けない。
- 非表示の項目は保存されず、必須にもならない。

${computedRules}
## 上限
- 主項目以外の項目は${MAX_EXTRA_FIELDS}個まで、要素は${MAX_ELEMENTS}個まで。
- 定義の JSON 全体は${MAX_FORM_BYTES}バイトまで。回答1件の最大サイズ（文字数上限などから計算）は${MAX_ANSWER_BYTES}バイトまで。

## 正しい例（${exampleName}）
${JSON.stringify(example, null, 2)}
`;
}
