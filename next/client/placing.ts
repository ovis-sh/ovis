/** The orders somebody has given to what stands in a row or a list, as the tabs of a workspace, that the PC may not have told yet, each going on from the one before it. */
export const given = new Map<string, readonly (readonly string[])[]>();
/** Those of them that the PC has answered. */
export const done = new WeakSet<readonly string[]>();
const readers = new Set<() => void>();
let times = 0;
export const placings = { subscribe: (reader: () => void): (() => void) => { readers.add(reader); return () => readers.delete(reader); }, now: () => times };
export function put(where: string, orders: readonly (readonly string[])[]): void {
  if (orders.length > 0) given.set(where, orders); else given.delete(where);
  times += 1;
  for (const reader of readers) reader();
}

/** The tabs of a workspace, or whatever else stands `where`, as they stand for whoever moved some of them here: over a slow line the next press goes on from there, and so does all else that counts them. */
export function standing<T extends object>(where: string, told: T[], idOf: (one: T) => string): T[] {
  const order = given.get(where)?.at(-1);
  if (!order) return told;
  // once the PC has told it, the order is the PC's alone, and shows at once what somebody else moves
  if (done.has(order) && order.join() === told.map(idOf).join()) { given.delete(where); return told; }
  const now = order.flatMap((id) => told.find((one) => idOf(one) === id) ?? []);
  // one that has come since stands behind the same one as on the PC
  told.forEach((one, at) => { if (!order.includes(idOf(one))) now.splice(at && now.indexOf(told[at - 1]!) + 1, 0, one); });
  return now;
}
