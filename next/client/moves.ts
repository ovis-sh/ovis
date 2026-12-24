/** Where a card is: all that is shown of it, in the window. */
interface Place { x: number; y: number; width: number; height: number }
interface Move { from: Place; to: Place; size: { width: number; height: number }; shown: Animation; end: () => void }

const TIMING = { duration: 180, easing: "cubic-bezier(.2, 0, 0, 1)" };
const SIDES = ["x", "y", "width", "height"] as const;

/** Every card in the window, and where it was when that was last looked at; null: it is new. */
const cards = new Map<HTMLElement, Place | null>(), moves = new Map<HTMLElement, Move>();

const placeOf = (card: HTMLElement): Place => { const { x, y, width, height } = card.getBoundingClientRect(); return { x, y, width, height }; };
const same = (a: Place, b: Place): boolean => SIDES.every((side) => Math.abs(a[side] - b[side]) < 1);
const between = (a: Place, b: Place, part: number): Place => Object.fromEntries(SIDES.map((side) => [side, a[side] + (b[side] - a[side]) * part])) as unknown as Place;

/** A new card takes its room from the one that stood there, from the far edge of that; where none stood that is left, it is there at once. */
function comesFrom(to: Place, before: readonly Place[]): Place | undefined {
  const x = to.x + to.width / 2, y = to.y + to.height / 2, of = before.find((it) => it.x <= x && x < it.x + it.width && it.y <= y && y < it.y + it.height);
  if (!of) return undefined;
  return to.width / of.width < to.height / of.height ? { ...to, x: to.x > of.x ? of.x + of.width : to.x, width: 0 } : { ...to, y: to.y > of.y ? of.y + of.height : to.y, height: 0 };
}

/**
 * Shows a card on its way. It has its last size from the start, and so has what is in it: a terminal is told of one
 * change. Only `transform` and `clip-path` move, which a browser does beside what the page computes; what it had more
 * of before is given to its edge, without a word to what is in it.
 */
function start(card: HTMLElement, from: Place, to: Place): void {
  const right = Math.max(0, from.width - to.width), down = Math.max(0, from.height - to.height), { style } = card, round = getComputedStyle(card).borderRadius;
  style.zIndex = right > 0 || down > 0 ? "1" : "";
  style.margin = `0 ${-right}px ${-down}px 0`;
  style.padding = `0 ${right}px ${down}px 0`;
  const cut = ({ width, height }: Place): string => `inset(0 ${to.width + right - width}px ${to.height + down - height}px 0 round ${round})`;
  const shown = card.animate([{ transform: `translate(${from.x - to.x}px, ${from.y - to.y}px)`, clipPath: cut(from) }, { transform: "none", clipPath: cut(to) }], TIMING);
  const end = (): void => { shown.cancel(); style.margin = style.padding = style.zIndex = ""; moves.delete(card); };
  shown.onfinish = end;
  moves.set(card, { from, to, size: { width: to.width + right, height: to.height + down }, shown, end });
}

let due = false;
/** Cards came or went: those that stay go from where they are seen to where they stand now. */
function move(): void {
  due = false;
  const seen = new Map([...cards].map(([card, place]) => { const it = moves.get(card); return [card, it ? between(it.from, it.to, it.shown.effect?.getComputedTiming().progress ?? 1) : place]; }));
  for (const { end } of [...moves.values()]) end();
  look();
  if (document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const before = [...seen.values()].filter((place) => place !== null);
  const ways = [...cards].flatMap(([card, to]) => { const from = seen.get(card) ?? comesFrom(to!, before); return from && !same(from, to!) ? [[card, from, to!] as const] : []; });
  for (const way of ways) start(...way);
}
const look = (): void => { for (const card of cards.keys()) if (!moves.has(card)) cards.set(card, placeOf(card)); };

/** An edge that is drawn, or a window that is made larger, is followed at once. */
const sizes = new ResizeObserver(() => {
  for (const [card, { size, end }] of [...moves]) if (Math.abs(card.offsetWidth - size.width) > 1 || Math.abs(card.offsetHeight - size.height) > 1) end();
  look();
});

/** The `ref` of a card: what stands in the window beside others, and takes room from them or leaves it to them. */
export function stands(card: HTMLElement | null): (() => void) | undefined {
  if (!card) return undefined;
  const later = (): void => { if (!due) { due = true; queueMicrotask(move); } };
  cards.set(card, null);
  sizes.observe(card);
  later();
  return () => { moves.get(card)?.end(); cards.delete(card); sizes.unobserve(card); later(); };
}
