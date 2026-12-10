import { FIELD_ID_PATTERN } from "./catalog";
import {
  MAX_COMPUTED_ABS,
  MAX_EXPR_DEPTH,
  MAX_EXPR_NODES,
  MAX_LITERAL,
  MAX_RATIONAL_BITS,
} from "./limits";

/**
 * Expression of a computed value (form version 2, R23): a bounded tree of
 * plain data. Each operation takes exactly two arguments, left to right, so
 * nesting expresses brackets and order. Nothing is ever evaluated as code.
 */
export type ExprOp = "add" | "subtract" | "multiply" | "divide";
export type Expr =
  | { literal: number }
  | { field: string }
  | { selectedPrice: string; ifHidden?: 0 }
  | { op: ExprOp; args: [Expr, Expr] };

export const EXPR_OPS: readonly ExprOp[] = ["add", "subtract", "multiply", "divide"];

export type ExprIssue = { path: string; message: string };
export type ParseExprResult = { ok: true; expr: Expr } | { ok: false; issues: ExprIssue[] };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const keysEqual = (v: Record<string, unknown>, keys: string[]) => {
  const own = Object.keys(v).sort();
  return own.length === keys.length && [...keys].sort().every((k, i) => own[i] === k);
};
const SHAPES =
  '式は {"literal":整数}・{"field":"項目ID"}・{"selectedPrice":"項目ID"}（任意で "ifHidden":0）・{"op":"add|subtract|multiply|divide","args":[左,右]} のどれかにしてください。';

/**
 * Checks depth and node count iteratively before anything walks the tree
 * recursively, so deeply nested JSON is rejected without a stack overflow.
 * Every value in an expression position (the root and each element of an
 * `args` array) counts as a node; only `args` arrays are descended into, and
 * any other nested value is rejected later by its shape without recursion.
 */
function boundIssue(raw: unknown, path: string): ExprIssue | undefined {
  let nodes = 0;
  const stack: [unknown, number][] = [[raw, 1]];
  while (stack.length) {
    const [value, depth] = stack.pop()!;
    nodes++;
    if (depth > MAX_EXPR_DEPTH)
      return { path, message: `式の入れ子が深すぎます（${MAX_EXPR_DEPTH}段まで）。` };
    if (nodes > MAX_EXPR_NODES)
      return { path, message: `式が大きすぎます（${MAX_EXPR_NODES}ノードまで）。` };
    const args = isRecord(value) && Object.hasOwn(value, "args") ? value.args : undefined;
    if (Array.isArray(args)) {
      if (args.length > MAX_EXPR_NODES)
        return { path, message: `式が大きすぎます（${MAX_EXPR_NODES}ノードまで）。` };
      for (const child of args) stack.push([child, depth + 1]);
    }
  }
  return undefined;
}

/** Parses an untrusted expression into a fresh `Expr` (bounded first, then strict shapes). */
export function parseExpr(raw: unknown, path: string): ParseExprResult {
  const bound = boundIssue(raw, path);
  if (bound) return { ok: false, issues: [bound] };
  const issues: ExprIssue[] = [];
  const walk = (node: unknown, at: string): Expr | undefined => {
    const fail = (message: string) => {
      issues.push({ path: at, message });
      return undefined;
    };
    if (!isRecord(node)) return fail(SHAPES);
    if (Object.hasOwn(node, "literal")) {
      if (!keysEqual(node, ["literal"])) return fail(SHAPES);
      const n = node.literal;
      if (typeof n !== "number" || !Number.isSafeInteger(n) || Math.abs(n) > MAX_LITERAL)
        return fail(`定数は絶対値${MAX_LITERAL}以下の整数にしてください。`);
      return { literal: n === 0 ? 0 : n };
    }
    if (Object.hasOwn(node, "field")) {
      if (!keysEqual(node, ["field"])) return fail(SHAPES);
      if (typeof node.field !== "string" || !FIELD_ID_PATTERN.test(node.field))
        return fail("field には項目IDを指定してください。");
      return { field: node.field };
    }
    if (Object.hasOwn(node, "selectedPrice")) {
      const withFallback = Object.hasOwn(node, "ifHidden");
      if (!keysEqual(node, withFallback ? ["selectedPrice", "ifHidden"] : ["selectedPrice"]))
        return fail(SHAPES);
      if (typeof node.selectedPrice !== "string" || !FIELD_ID_PATTERN.test(node.selectedPrice))
        return fail("selectedPrice には項目IDを指定してください。");
      if (withFallback && node.ifHidden !== 0)
        return fail("ifHidden に指定できるのは 0 だけです。");
      return withFallback
        ? { selectedPrice: node.selectedPrice, ifHidden: 0 }
        : { selectedPrice: node.selectedPrice };
    }
    if (Object.hasOwn(node, "op")) {
      if (!keysEqual(node, ["op", "args"])) return fail(SHAPES);
      const op = node.op;
      if (typeof op !== "string" || !(EXPR_OPS as readonly string[]).includes(op))
        return fail(`op は ${EXPR_OPS.join("・")} のどれかにしてください。`);
      const args = node.args;
      if (!Array.isArray(args) || args.length !== 2)
        return fail("args は [左, 右] の2つの式にしてください。");
      const left = walk(args[0], `${at}.args[0]`);
      const right = walk(args[1], `${at}.args[1]`);
      return left && right ? { op: op as ExprOp, args: [left, right] } : undefined;
    }
    return fail(SHAPES);
  };
  const expr = walk(raw, path);
  return expr && !issues.length ? { ok: true, expr } : { ok: false, issues };
}

/** Field IDs an expression reads as numbers and as selected prices (with or without fallback). */
export function exprRefs(expr: Expr) {
  const numbers = new Set<string>(),
    /** fallback: every read has `ifHidden: 0`; anyFallback: at least one has. */
    prices = new Map<string, { fallback: boolean; anyFallback: boolean }>();
  const stack: Expr[] = [expr];
  while (stack.length) {
    const node = stack.pop()!;
    if ("field" in node) numbers.add(node.field);
    else if ("selectedPrice" in node) {
      const prev = prices.get(node.selectedPrice);
      // A field read once without the fallback is not applicable while hidden.
      prices.set(node.selectedPrice, {
        fallback: (prev?.fallback ?? true) && node.ifHidden === 0,
        anyFallback: (prev?.anyFallback ?? false) || node.ifHidden === 0,
      });
    } else if ("op" in node) stack.push(node.args[1], node.args[0]);
  }
  return { numbers, prices };
}

// ---------------------------------------------------------------------------
// Exact rational arithmetic (BigInt), shared by the browser and the server.

/** A reduced fraction with a positive denominator. */
export type Rational = { n: bigint; d: bigint };
export type ArithmeticError = "divideByZero" | "overflow";
export type ArithmeticResult =
  | { ok: true; value: Rational }
  | { ok: false; cause: ArithmeticError };

const LIMIT = 1n << BigInt(MAX_RATIONAL_BITS);
const abs = (x: bigint) => (x < 0n ? -x : x);
function gcd(a: bigint, b: bigint): bigint {
  a = abs(a);
  b = abs(b);
  while (b) [a, b] = [b, a % b];
  return a;
}

export const rational = (n: number | bigint): Rational => ({ n: BigInt(n), d: 1n });

/** Reduces and checks the bit limit on both parts (after every operation). */
function reduce(n: bigint, d: bigint): ArithmeticResult {
  if (d === 0n) return { ok: false, cause: "divideByZero" };
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const g = gcd(n, d) || 1n;
  n /= g;
  d /= g;
  if (abs(n) >= LIMIT || d >= LIMIT) return { ok: false, cause: "overflow" };
  return { ok: true, value: { n, d } };
}

export function applyOp(op: ExprOp, a: Rational, b: Rational): ArithmeticResult {
  switch (op) {
    case "add":
      return reduce(a.n * b.d + b.n * a.d, a.d * b.d);
    case "subtract":
      return reduce(a.n * b.d - b.n * a.d, a.d * b.d);
    case "multiply":
      return reduce(a.n * b.n, a.d * b.d);
    case "divide":
      return b.n === 0n ? { ok: false, cause: "divideByZero" } : reduce(a.n * b.d, a.d * b.n);
  }
}

/**
 * Rounds half away from zero to `places` decimals and formats it as a fixed
 * point string (`"1120"`, `"-0.50"`). Zero never carries a minus sign. The
 * result limit is checked on the rounded value.
 */
export function roundRational(
  value: Rational,
  places: number,
): { ok: true; value: string } | { ok: false; cause: ArithmeticError } {
  const scale = 10n ** BigInt(places);
  const scaled = abs(value.n) * scale;
  let q = scaled / value.d;
  if ((scaled % value.d) * 2n >= value.d) q += 1n;
  if (q > BigInt(MAX_COMPUTED_ABS) * scale) return { ok: false, cause: "overflow" };
  const negative = value.n < 0n && q !== 0n;
  const digits = q.toString().padStart(places + 1, "0");
  const whole = places ? digits.slice(0, -places) : digits;
  const fraction = places ? `.${digits.slice(-places)}` : "";
  return { ok: true, value: `${negative ? "-" : ""}${whole}${fraction}` };
}

/** Checks failures known from the definition alone. Input-dependent failures are checked at submission. */
export function constantArithmeticError(expr: Expr, places: number): ArithmeticError | undefined {
  function fold(node: Expr): ArithmeticResult | undefined {
    if ("literal" in node) return { ok: true, value: rational(node.literal) };
    if (!("op" in node)) return undefined;
    const left = fold(node.args[0]);
    if (left?.ok === false) return left;
    const right = fold(node.args[1]);
    if (right?.ok === false) return right;
    if (node.op === "divide" && right?.value.n === 0n) return { ok: false, cause: "divideByZero" };
    return left && right ? applyOp(node.op, left.value, right.value) : undefined;
  }

  const constant = fold(expr);
  if (!constant) return undefined;
  if (!constant.ok) return constant.cause;
  const rounded = roundRational(constant.value, places);
  return rounded.ok ? undefined : rounded.cause;
}
