/**
 * What a client can rely on in an answer, without the answer: which fields it has and what they hold. A name ending in
 * `?` was not always there. A word a client decides by (WORDS) is kept as it is.
 */
export type Shape = string | Shape[] | Fields | { either: Shape[] };
type Fields = { [field: string]: Shape };

/** Fields the host sends when it happens to know them, so that a recording may have them and a later answer not. */
const SOMETIMES = new Set(["changed_at"]);
const WORDS = new Set(["type", "kind", "code", "role", "agent_status"]);
const isEither = (shape: Shape): shape is { either: Shape[] } => typeof shape === "object" && "either" in shape;
const isFields = (shape: Shape): shape is Fields => typeof shape === "object" && !Array.isArray(shape) && !isEither(shape);

export function shapeOf(value: unknown, field = ""): Shape {
  if (value === null) return "null";
  if (Array.isArray(value)) return value.length === 0 ? [] : [value.map((item) => shapeOf(item)).reduce(join)];
  if (typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, held]) => [SOMETIMES.has(name) ? `${name}?` : name, shapeOf(held, name)]));
  // a pairing code is a `code` too, of digits
  return typeof value === "string" && WORDS.has(field) && /^[a-z]/i.test(value) ? `=${value}` : typeof value;
}

/** Both as one shape where they are of one kind, else null. */
function merged(a: Shape, b: Shape): Shape | null {
  if (JSON.stringify(a) === JSON.stringify(b)) return a;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === 0 ? b : b.length === 0 ? a : [join(a[0]!, b[0]!)];
  if (!isFields(a) || !isFields(b)) return null;
  const [left, right]: [Fields, Fields] = [a, b];
  if (left["type"] !== right["type"] || left["kind"] !== right["kind"]) return null;
  const names = [...new Set([...Object.keys(left), ...Object.keys(right)].map((name) => name.replace(/\?$/, "")))].sort();
  return Object.fromEntries(names.map((name) => {
    const [one, other] = [left[name] ?? left[`${name}?`], right[name] ?? right[`${name}?`]];
    return [name in left && name in right ? name : `${name}?`, one === undefined ? other! : other === undefined ? one : join(one, other)];
  }));
}

/** What holds for both. */
export function join(a: Shape, b: Shape): Shape {
  const kinds = [...(isEither(a) ? a.either : [a])];
  for (const other of isEither(b) ? b.either : [b]) {
    const at = kinds.findIndex((kind) => merged(kind, other) !== null);
    if (at < 0) kinds.push(other); else kinds[at] = merged(kinds[at]!, other)!;
  }
  return kinds.length === 1 ? kinds[0]! : { either: kinds };
}

/** Where `value` lacks what `shape` promises, or null. More than it promises is fine: a shipped client reads past it. */
export function misfit(shape: Shape, value: unknown, at = "the answer"): string | null {
  if (isEither(shape)) {
    const faults = shape.either.map((kind) => misfit(kind, value, at));
    return faults.includes(null) ? null : faults.join(", or ");
  }
  if (typeof shape === "string") {
    const ok = shape.startsWith("=") ? value === shape.slice(1) : shape === "null" ? value === null : typeof value === shape;
    return ok ? null : `${at} is ${JSON.stringify(value)?.slice(0, 80)}, not ${shape}`;
  }
  if (Array.isArray(shape)) {
    if (!Array.isArray(value)) return `${at} is no list`;
    return shape.length === 0 ? null : value.map((item, i) => misfit(shape[0]!, item, `${at}[${i}]`)).find((fault) => fault !== null) ?? null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return `${at} is ${JSON.stringify(value)?.slice(0, 80)}, not an object`;
  for (const [name, held] of Object.entries(shape)) {
    const field = name.replace(/\?$/, "");
    const found = (value as Record<string, unknown>)[field];
    if (found === undefined) { if (field === name) return `${at} has no ${field}`; continue; }
    const fault = misfit(held, found, `${at}.${field}`);
    if (fault) return fault;
  }
  return null;
}
