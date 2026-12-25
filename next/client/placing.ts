import type { Tab } from "../protocol/v1.ts";
import { change, type Outcome } from "./layout.ts";

/** The PC tells a new order beside its answer, or a moment after it. */
const TOLD_MS = 5_000;
/** The orders somebody has given the tabs of a workspace that its PC may not have told yet, each going on from the one before it. */
const given = new Map<string, readonly (readonly string[])[]>(), queues = new Map<string, Promise<unknown>>();
/** Those of them that the PC has answered. */
const done = new WeakSet<readonly string[]>();
const readers = new Set<() => void>();
let times = 0;
export const placings = { subscribe: (reader: () => void): (() => void) => { readers.add(reader); return () => readers.delete(reader); }, now: () => times };
function put(where: string, orders: readonly (readonly string[])[]): void {
  if (orders.length > 0) given.set(where, orders); else given.delete(where);
  times += 1;
  for (const reader of readers) reader();
}

/** The tabs of a workspace as they stand for whoever moved some of them here: over a slow line the next press goes on from there, and so does all else that counts them. */
export function standing(where: string, told: Tab[]): Tab[] {
  const order = given.get(where)?.at(-1);
  if (!order) return told;
  // once the PC has told it, the order is the PC's alone, and shows at once what somebody else moves
  if (done.has(order) && order.join() === told.map(({ id }) => id).join()) { given.delete(where); return told; }
  const now = order.flatMap((id) => told.find((tab) => tab.id === id) ?? []);
  // one that has come since stands behind the same one as on the PC
  told.forEach((tab, at) => { if (!order.includes(tab.id)) now.splice(at && now.indexOf(told[at - 1]!) + 1, 0, tab); });
  return now;
}

/** `tabs` with `tab` before another one, or behind them all, and with it those that stand where it does (`Tab.fixed`). */
export function moved(tabs: readonly Tab[], tab: string, before: string | null): string[] {
  const at = tabs.findIndex(({ id }) => id === tab), end = tabs.findIndex(({ fixed }, i) => i > at && !fixed), own = tabs.slice(at, end < 0 ? undefined : end), rest = tabs.filter((one) => !own.includes(one));
  const to = before === null ? rest.length : rest.findIndex(({ id }) => id === before);
  return [...rest.slice(0, to), ...own, ...rest.slice(to)].map(({ id }) => id);
}

/**
 * Puts a tab of the workspace `where` before another one, or behind them all. It stands there at once, and the PC at
 * `address` hears of one after the other. Where one is not done, or nobody can say, the tabs stand as the PC has them,
 * and those that wait behind it are not asked for: they went on from it. null: it was one of these.
 */
export function place(address: string, where: string, tabs: readonly Tab[], tab: string, before: string | null): Promise<Outcome | null> {
  const order = moved(tabs, tab, before), all = (): readonly (readonly string[])[] => given.get(where) ?? [];
  put(where, [...all(), order]);
  const asked = (queues.get(where) ?? Promise.resolve()).then(async () => {
    if (!all().includes(order)) return null;
    // whatever goes wrong here must not hold up all that comes after it
    const outcome = await change(address, { do: "place_tab", tab, before }).catch((): Outcome => ({ unsure: true }));
    if ("pane" in outcome) { done.add(order); setTimeout(() => put(where, all().filter((one) => one !== order)), TOLD_MS); }
    else put(where, all().slice(0, Math.max(0, all().indexOf(order))));
    return outcome;
  });
  queues.set(where, asked);
  return asked;
}
