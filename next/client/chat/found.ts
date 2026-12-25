import { flushSync } from "react-dom";

/** All that is marked as found on this page (::highlight), where the browser can. */
const MARKED = typeof Highlight === "undefined" ? null : new Highlight();
if (MARKED) CSS.highlights.set("found", MARKED);

/** So many are marked in one row. And so much of the chat's height is taken by what stands above its beginning, by a line, and by what lies over the end. */
const MOST = 200, AROUND = 180;

/** Where `words` stand in a row as it is on the page: also over what is bold or a link, and whatever blanks part them. */
function placesIn(row: HTMLElement, words: string): Range[] {
  const nodes: { node: Text; from: number }[] = [], said = document.createTreeWalker(row, NodeFilter.SHOW_TEXT, ({ parentElement }) => parentElement!.closest(".foot, .sr-only, button") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
  let text = "", block: Element | null = null;
  while (said.nextNode()) {
    const node = said.currentNode as Text, own = node.parentElement!.closest("p, li, td, th, h3, h4, h5, h6, div");
    // no sign of its own parts one paragraph from the next
    if (own !== block) text += "\n";
    block = own;
    nodes.push({ node, from: text.length });
    text += node.data;
  }
  const at = (index: number): { node: Text; from: number } => nodes.findLast(({ from }) => from <= index)!;
  const pattern = new RegExp(words.split(/\s+/).map((word) => word.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")).join("\\s+"), "giu");
  return [...text.matchAll(pattern)].slice(0, MOST).map(({ index, 0: { length } }) => {
    const first = at(index), last = at(index + length - 1), place = document.createRange();
    place.setStart(first.node, index - first.from);
    place.setEnd(last.node, index + length - last.from);
    return place;
  });
}

/** What hides the words until it is pressed: the line of a note, or what shows all of a long message. Its last line fades away. */
function foldOf(place: Range): HTMLElement | null {
  const words = place.startContainer.parentElement!, note = words.closest("details:not([open])"), message = words.closest(".me > .says"), more = message?.nextElementSibling;
  if (note) return note.querySelector("summary");
  const { bottom, height } = place.getBoundingClientRect();
  return more?.matches("button[aria-expanded=false]") && bottom + height > message!.getBoundingClientRect().bottom ? more as HTMLElement : null;
}

/** How far below the chat's upper edge a row stands for its words to be seen, once nothing hides them any more: nothing is said where its beginning leaves them room. */
export function below(row: HTMLElement, words: string): number | undefined {
  // of what was never on the screen the browser only guesses where it stands
  row.style.contentVisibility = "visible";
  let [first] = placesIn(row, words);
  const press = (what: HTMLElement): void => { flushSync(() => what.click()); [first] = placesIn(row, words); }, fold = first && foldOf(first);
  if (fold) press(fold);
  // of long code only the beginning is on the page
  else for (const more of row.querySelectorAll<HTMLElement>("figure > button[aria-expanded=false]")) if (!first) press(more);
  if (!first) return undefined;
  const at = first.getBoundingClientRect().top - row.getBoundingClientRect().top, { clientHeight } = row.closest(".scroller")!;
  return at + AROUND < clientHeight ? undefined : clientHeight / 3 - at;
}

/** Marks the words in a row, also once it is drawn anew, until what it gives back is called. */
export function mark(row: HTMLElement, words: string): () => void {
  let places: Range[] = [];
  const clear = (): void => { for (const place of places) MARKED?.delete(place); };
  const draw = (): void => { clear(); places = placesIn(row, words); for (const place of places) MARKED?.add(place); };
  draw();
  // a long line of code goes on beside what is seen of it
  const first = places[0], wide = first?.startContainer.parentElement!.closest<HTMLElement>(".overflow-x-auto");
  if (first && wide) {
    const { left, right } = first.getBoundingClientRect(), box = wide.getBoundingClientRect();
    if (left < box.left || right > box.right) wide.scrollLeft += left - box.left - box.width / 3;
  }
  const changes = new MutationObserver(draw);
  changes.observe(row, { childList: true, characterData: true, subtree: true });
  return () => { changes.disconnect(); clear(); };
}
