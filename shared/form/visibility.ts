import { boundFieldId } from "./catalog";
import type { Condition, Field, FormDefinition } from "./schema";

export type ConditionOperator = "eq" | "neq" | "in" | "anySlot";
export type ConditionParts = {
  fieldId: string;
  operator: ConditionOperator;
  operand: string | number | boolean | string[];
};

export function conditionParts(condition: Condition): ConditionParts {
  const fieldId = condition.$state.slice(1);
  if ("eq" in condition) return { fieldId, operator: "eq", operand: condition.eq };
  if ("neq" in condition) return { fieldId, operator: "neq", operand: condition.neq };
  if ("in" in condition) return { fieldId, operator: "in", operand: condition.in };
  return { fieldId, operator: "anySlot", operand: condition.anySlot };
}

export type RenderNode = { id: string; parent: string | null; depth: number };

/**
 * Depth-first pre-order from `ui.root` ("render order"). Each element is listed
 * once even if the input is not a tree, so it is safe on unvalidated shapes.
 */
export function renderOrder(form: Pick<FormDefinition, "ui">): RenderNode[] {
  const elements = new Map(Object.entries(form.ui.elements));
  const seen = new Set<string>();
  const out: RenderNode[] = [];
  const stack: RenderNode[] = [{ id: form.ui.root, parent: null, depth: 1 }];
  while (stack.length) {
    const node = stack.pop()!;
    const element = elements.get(node.id);
    if (!element || seen.has(node.id)) continue;
    seen.add(node.id);
    out.push(node);
    const kids = element.children ?? [];
    for (let i = kids.length - 1; i >= 0; i--)
      stack.push({ id: kids[i]!, parent: node.id, depth: node.depth + 1 });
  }
  return out;
}

/** Map of field ID → the input element that binds it (first in render order). */
export function fieldElements(form: FormDefinition): Map<string, string> {
  const out = new Map<string, string>();
  for (const node of renderOrder(form)) {
    const element = form.ui.elements[node.id]!;
    const fieldId = boundFieldId(element);
    if (fieldId !== undefined && !out.has(fieldId)) out.set(fieldId, node.id);
  }
  return out;
}

export function ownValue(values: unknown, key: string): unknown {
  return values !== null &&
    typeof values === "object" &&
    !Array.isArray(values) &&
    Object.hasOwn(values, key)
    ? (values as Record<string, unknown>)[key]
    : undefined;
}

/** Whether a field holds an answer; for the primary field, on a current slot only. */
export function hasValue(field: Field, value: unknown, slotIds: readonly string[]): boolean {
  if (value === undefined || value === null) return false;
  switch (field.type) {
    case "perSlot.choice":
      return slotIds.some((id) => typeof ownValue(value, id) === "string");
    case "multiChoice":
      return Array.isArray(value) && value.length > 0;
    case "text":
      return typeof value === "string" && value.trim() !== "";
    default:
      return true;
  }
}

function holds(
  parts: ConditionParts,
  field: Field | undefined,
  fieldVisible: boolean,
  value: unknown,
  slotIds: readonly string[],
): boolean {
  if (!field || !fieldVisible || !hasValue(field, value, slotIds)) return parts.operator === "neq";
  const { operator, operand } = parts;
  switch (operator) {
    case "eq":
      return value === operand;
    case "neq":
      return value !== operand;
    case "in": {
      const list = operand as string[];
      if (field.type === "multiChoice")
        return Array.isArray(value) && value.some((v) => list.includes(v as string));
      return typeof value === "string" && list.includes(value);
    }
    case "anySlot":
      return slotIds.some((id) => ownValue(value, id) === operand);
  }
}

export type Visibility = {
  /** Element ID → shown. Elements not reachable from the root are absent. */
  elements: Map<string, boolean>;
  /** Field ID → its input element is shown. */
  fields: Map<string, boolean>;
};

/**
 * Evaluates every `visible` in one pass in render order (shared by server and
 * browser). A hidden ancestor hides its subtree. When the referenced field is
 * hidden or has no value, eq/in/anySlot are false and neq is true. anySlot
 * looks only at the given (current) slot IDs. Conditions only reference fields
 * rendered earlier, so each referenced field is already decided.
 */
export function evaluateVisibility(
  form: FormDefinition,
  values: unknown,
  slotIds: readonly string[],
): Visibility {
  const fields = new Map(Object.entries(form.fields));
  const elementVisible = new Map<string, boolean>();
  const fieldVisible = new Map<string, boolean>();
  for (const node of renderOrder(form)) {
    const element = form.ui.elements[node.id]!;
    let shown = node.parent === null ? true : (elementVisible.get(node.parent) ?? false);
    if (shown && element.visible) {
      const parts = conditionParts(element.visible);
      shown = holds(
        parts,
        fields.get(parts.fieldId),
        fieldVisible.get(parts.fieldId) ?? false,
        ownValue(values, parts.fieldId),
        slotIds,
      );
    }
    elementVisible.set(node.id, shown);
    const fieldId = boundFieldId(element);
    if (fieldId !== undefined && !fieldVisible.has(fieldId)) fieldVisible.set(fieldId, shown);
  }
  for (const id of fields.keys()) if (!fieldVisible.has(id)) fieldVisible.set(id, false);
  return { elements: elementVisible, fields: fieldVisible };
}
