import { boundFieldId, displayedComputedId } from "./catalog";
import {
  applyOp,
  exprRefs,
  rational,
  roundRational,
  type ArithmeticError,
  type Expr,
  type Rational,
} from "./expr";
import { NUMBER_LIMIT } from "./limits";
import type { ComputedDefinition, Field, FormDefinition, Pricing } from "./schema";
import type { Viewer } from "./redact";
import { conditionParts, evaluateVisibility, ownValue, renderOrder } from "./visibility";

/**
 * Result of one computed value as returned next to `values` (R23). Results
 * that do not apply (the display or a referenced field is hidden) are absent.
 * `unavailable`: a shown optional number or single choice is blank.
 */
export type ComputedResult =
  | { status: "ok"; value: string }
  | { status: "unavailable" }
  | { status: "error" };
export type ComputedResults = Record<string, ComputedResult>;
/** A result with the cause of an error, for the respondent's own screen and checks only. */
export type ComputedOutcome =
  | { status: "ok"; value: string }
  | { status: "unavailable" }
  | { status: "error"; cause: ArithmeticError };

/** The computed values of a definition (empty for version 1). */
export function computedEntries(form: FormDefinition): [string, ComputedDefinition][] {
  return form.version === 2 ? Object.entries(form.computed) : [];
}
export function hasComputed(form: FormDefinition): boolean {
  return form.version === 2 && Object.keys(form.computed).length > 0;
}
export function formPricing(form: FormDefinition): Pricing | undefined {
  return form.version === 2 ? form.pricing : undefined;
}
/** Price of an option, when the field has a price table. */
export function optionPrice(form: FormDefinition, fieldId: string, option: string) {
  const amounts = ownValue(formPricing(form)?.amounts, fieldId);
  const price = ownValue(amounts, option);
  return typeof price === "number" ? price : undefined;
}

/** Computed ID → the `ComputedValue` element that shows it (first in render order). */
export function computedElements(form: FormDefinition): Map<string, string> {
  const out = new Map<string, string>();
  for (const node of renderOrder(form)) {
    const id = displayedComputedId(form.ui.elements[node.id]!);
    if (id !== undefined && !out.has(id)) out.set(id, node.id);
  }
  return out;
}

/**
 * Who may read each computed value, decided from the definition alone. The
 * dependencies are the fields of the expression, plus every field read by
 * the `visible` conditions of the display element, of each referenced
 * field's input element and of their ancestors, followed transitively
 * (a condition's field is itself shown or hidden by conditions, and hidden
 * fields change results through `ifHidden`). Any organizer-only field among
 * them makes the value, its status and the cause of an error organizer-only.
 */
export function computedScopes(form: FormDefinition): Map<string, "public" | "organizer"> {
  const parentOf = new Map(renderOrder(form).map((n) => [n.id, n.parent]));
  const inputOf = new Map<string, string>();
  for (const [elementId, element] of Object.entries(form.ui.elements)) {
    const fieldId = boundFieldId(element);
    if (fieldId !== undefined && !inputOf.has(fieldId)) inputOf.set(fieldId, elementId);
  }
  const displays = computedElements(form);
  const out = new Map<string, "public" | "organizer">();
  for (const [id, def] of computedEntries(form)) {
    const refs = exprRefs(def.expr);
    const fields = new Set<string>();
    const seen = new Set<string>();
    const queue: string[] = [];
    const addElement = (elementId: string | undefined) => {
      for (let cur = elementId; cur && !seen.has(cur); cur = parentOf.get(cur) ?? undefined) {
        seen.add(cur);
        queue.push(cur);
      }
    };
    const addField = (fieldId: string) => {
      if (fields.has(fieldId)) return;
      fields.add(fieldId);
      addElement(inputOf.get(fieldId));
    };
    addElement(displays.get(id));
    for (const f of [...refs.numbers, ...refs.prices.keys()]) addField(f);
    while (queue.length) {
      const visible = form.ui.elements[queue.pop()!]?.visible;
      if (visible) addField(conditionParts(visible).fieldId);
    }
    const scope = [...fields].some((f) => {
      const field = ownValue(form.fields, f) as Field | undefined;
      return field?.visibility !== "public";
    })
      ? "organizer"
      : "public";
    out.set(id, scope);
  }
  return out;
}

type Value =
  | { kind: "value"; value: Rational }
  | { kind: "notApplicable" }
  | { kind: "unavailable" }
  | { kind: "error"; cause: ArithmeticError };
const RANK = { notApplicable: 3, unavailable: 2, error: 1, value: 0 } as const;

const isInteger = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);

/**
 * Evaluates every computed value with the same rules in the browser (live,
 * from the draft) and on the server (on checked or stored values). Values are
 * read tolerantly: anything that does not fit its field counts as blank, so
 * this never throws. Visibility comes from `evaluateVisibility` on the same
 * values and current slots. Results that do not apply are omitted.
 */
export function computeAll(
  form: FormDefinition,
  slotIds: readonly string[],
  values: unknown,
): Map<string, ComputedOutcome> {
  const out = new Map<string, ComputedOutcome>();
  const entries = computedEntries(form);
  if (!entries.length) return out;
  const visibility = evaluateVisibility(form, values, slotIds);
  const displays = computedElements(form);
  const fields = new Map(Object.entries(form.fields));

  const priceOf = (fieldId: string, option: unknown) =>
    typeof option === "string" ? optionPrice(form, fieldId, option) : undefined;
  const leaf = (expr: Exclude<Expr, { op: unknown }>): Value => {
    if ("literal" in expr) return { kind: "value", value: rational(expr.literal) };
    if ("field" in expr) {
      const field = fields.get(expr.field);
      if (!field || field.type !== "number" || !visibility.fields.get(expr.field))
        return { kind: "notApplicable" };
      const v = ownValue(values, expr.field);
      const inRange =
        isInteger(v) && v >= (field.min ?? -NUMBER_LIMIT) && v <= (field.max ?? NUMBER_LIMIT);
      return inRange ? { kind: "value", value: rational(v) } : { kind: "unavailable" };
    }
    const field = fields.get(expr.selectedPrice);
    if (!field || (field.type !== "singleChoice" && field.type !== "multiChoice"))
      return { kind: "notApplicable" };
    if (!visibility.fields.get(expr.selectedPrice))
      return expr.ifHidden === 0
        ? { kind: "value", value: rational(0) }
        : { kind: "notApplicable" };
    const v = ownValue(values, expr.selectedPrice);
    if (field.type === "singleChoice") {
      const price = priceOf(expr.selectedPrice, v);
      return price === undefined
        ? { kind: "unavailable" }
        : { kind: "value", value: rational(price) };
    }
    if (v === undefined || v === null || (Array.isArray(v) && v.length === 0))
      // An optional multiple choice left empty adds nothing.
      return field.required ? { kind: "unavailable" } : { kind: "value", value: rational(0) };
    if (
      !Array.isArray(v) ||
      v.length < (field.minSelected ?? 1) ||
      v.length > (field.maxSelected ?? field.options.length) ||
      new Set(v).size !== v.length
    )
      return { kind: "unavailable" };
    let sum = 0;
    for (const option of v) {
      const price = priceOf(expr.selectedPrice, option);
      if (price === undefined) return { kind: "unavailable" };
      sum += price;
    }
    return { kind: "value", value: rational(sum) };
  };
  // Depth is bounded by validation (8), so recursion is shallow.
  const evaluate = (expr: Expr): Value => {
    if (!("op" in expr)) return leaf(expr);
    const left = evaluate(expr.args[0]);
    const right = evaluate(expr.args[1]);
    if (left.kind !== "value" || right.kind !== "value")
      return RANK[left.kind] >= RANK[right.kind] ? left : right;
    const result = applyOp(expr.op, left.value, right.value);
    return result.ok
      ? { kind: "value", value: result.value }
      : { kind: "error", cause: result.cause };
  };

  for (const [id, def] of entries) {
    const display = displays.get(id);
    if (display === undefined || !visibility.elements.get(display)) continue;
    const value = evaluate(def.expr);
    if (value.kind === "notApplicable") continue;
    if (value.kind === "unavailable") out.set(id, { status: "unavailable" });
    else if (value.kind === "error") out.set(id, { status: "error", cause: value.cause });
    else {
      const rounded = roundRational(value.value, def.decimalPlaces);
      out.set(
        id,
        rounded.ok
          ? { status: "ok", value: rounded.value }
          : { status: "error", cause: rounded.cause },
      );
    }
  }
  return out;
}

/**
 * Results a viewer may read: organizer-only results only for the organizer and
 * the respondent; never the cause of an error. Undefined for version 1 so
 * existing responses keep their shape.
 */
export function projectComputed(
  form: FormDefinition,
  outcomes: ReadonlyMap<string, ComputedOutcome>,
  viewer: Viewer,
  scopes: ReadonlyMap<string, "public" | "organizer"> = computedScopes(form),
): ComputedResults | undefined {
  if (!hasComputed(form)) return undefined;
  const out: ComputedResults = {};
  for (const [id] of computedEntries(form)) {
    const outcome = outcomes.get(id);
    if (!outcome) continue;
    if (viewer === "public" && scopes.get(id) !== "public") continue;
    out[id] =
      outcome.status === "ok"
        ? { status: "ok", value: outcome.value }
        : outcome.status === "error"
          ? { status: "error" }
          : { status: "unavailable" };
  }
  return out;
}

const CAUSES: Record<ArithmeticError, string> = {
  divideByZero: "0で割る計算になります",
  overflow: "計算結果が上限を超えます",
};
export function computedErrorCause(cause: ArithmeticError): string {
  return CAUSES[cause];
}

/** Label of a computed value: its display's label, or its ID. */
export function computedLabel(form: FormDefinition, id: string): string {
  const element = form.ui.elements[computedElements(form).get(id) ?? ""];
  const label = (element?.props as { label?: unknown } | undefined)?.label;
  return typeof label === "string" ? label : id;
}

/**
 * Errors that reject a submit or an edit (R23): a computed value that applies
 * and fails. Organizer-only values are reported without their name or cause,
 * so the message is safe on every path (including MCP without management).
 */
export function computedErrors(
  form: FormDefinition,
  outcomes: ReadonlyMap<string, ComputedOutcome>,
): string[] {
  const scopes = computedScopes(form);
  const errors: string[] = [];
  let hidden = false;
  for (const [id, outcome] of outcomes) {
    if (outcome.status !== "error") continue;
    if (scopes.get(id) !== "public") hidden = true;
    else
      errors.push(
        `「${computedLabel(form, id)}」を計算できません（${CAUSES[outcome.cause]}）。入力を見直してください。`,
      );
  }
  if (hidden) errors.push("計算できない項目があります。入力内容を確認してください。");
  return errors;
}

/** `"1120"` → `"1,120"`; keeps the sign and the fixed decimals. */
export function formatComputedValue(value: string): string {
  const match = /^(-?)(\d+)(\.\d+)?$/.exec(value);
  if (!match) return value;
  return `${match[1]}${match[2]!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${match[3] ?? ""}`;
}

/**
 * Labels for the scope display before answering or creating (R3, R20, R23):
 * non-primary fields and computed values of the given scope.
 */
export function scopeLabels(form: FormDefinition, scope: "public" | "organizer"): string[] {
  const scopes = computedScopes(form);
  return [
    ...Object.values(form.fields)
      .filter((f) => f.visibility === scope && f.type !== "perSlot.choice")
      .map((f) => f.label),
    ...computedEntries(form)
      .filter(([id]) => scopes.get(id) === scope)
      .map(([id]) => computedLabel(form, id)),
  ];
}
