import type { BrowserContext, Page } from "playwright-core";

interface Record { did: string[]; now: () => string[] }
/** So many of the last things that happened on a page are told, and so long a page may take to tell them. */
const MOST = 24, TELLS_MS = 2_000;

/** Has each page of `context` write down what is pressed on it, what has the keyboard and where it goes: a press that comes to nothing leaves nothing else to see. */
export const records = (context: BrowserContext): Promise<unknown> => context.addInitScript((most) => {
  if (window !== top) return;
  const did: string[] = [], SHOWS_MS = 300;
  const nameOf = (one: EventTarget | null): string => {
    if (!(one instanceof Element)) return one === document ? "the page" : "nothing";
    const on = one.closest("a, button, input, textarea, select, summary, [role], [data-menu]") ?? one, words = on.getAttribute("aria-label") ?? on.textContent;
    return `${on.tagName.toLowerCase()}${on.getAttribute("role") ? `[${on.getAttribute("role")}]` : ""} "${words.trim().slice(0, 40)}"${on.isConnected ? "" : " (taken away)"}`;
  };
  const says = (what: string): void => { did.push(`${Math.round(performance.now())} ${what}`); if (did.length > most) did.shift(); };
  let down: EventTarget | null = null;
  for (const kind of ["pointerdown", "pointerup", "pointercancel", "click", "contextmenu"]) addEventListener(kind, (event) => {
    const { target } = event;
    says(`${kind} on ${nameOf(target)}${kind === "pointerup" && down instanceof Element && !down.isConnected ? `, and what was pressed is taken away` : ""}`);
    if (kind === "pointerdown") down = target;
    if (kind !== "click" && kind !== "contextmenu") return;
    // a page that does not listen yet draws nothing for a press. It is watched for that long alone: a busy page would pay for it
    const drawn = new MutationObserver(() => { drawn.disconnect(); clearTimeout(none); }), none = setTimeout(() => { drawn.disconnect(); says(`nothing was drawn in ${SHOWS_MS} ms after the ${kind} on ${nameOf(target)}`); }, SHOWS_MS);
    drawn.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  }, true);
  addEventListener("focusin", ({ target }) => { says(`the keyboard to ${nameOf(target)}`); }, true);
  addEventListener("popstate", () => { says(`back or on to ${location.pathname}`); }, true);
  Object.defineProperty(globalThis, "record", { value: {
    did,
    now: () => [`${Math.round(performance.now())} at ${location.pathname}, ${document.hidden ? "hidden" : "seen"}, the keyboard is with ${nameOf(document.activeElement)}`,
      ...[...document.querySelectorAll("[role=dialog], [role=alertdialog], [role=menu], [role=listbox]")].map((one) => `open: ${nameOf(one)}, ${one.checkVisibility() ? "seen" : "not seen"}: ${(one as HTMLElement).innerText.replace(/\s+/g, " ").slice(0, 160)}`)],
  } satisfies Record });
}, MOST);

/** What was written down on each of them, for whoever reads why a way has fallen. */
export async function recorded(pages: readonly Page[]): Promise<string> {
  const told = await Promise.all(pages.map((page, i) => Promise.race([
    page.evaluate(() => { const { did, now } = (globalThis as unknown as { record: Record }).record; return [...did, ...now()]; }).catch(() => ["it tells nothing"]),
    Bun.sleep(TELLS_MS).then(() => ["it does not answer"]),
  ]).then((lines) => `page ${i + 1}:\n${lines.map((line) => `  | ${line}`).join("\n")}`)));
  return told.join("\n");
}
