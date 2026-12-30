/**
 * A page as its agent reads it and looks for something in it: the page itself, and each frame that it shows, as a form for a card or the
 * list of jobs of another site. Each is asked by itself, and what they say is told together. A ref of the latest read names an element
 * in whichever of them it stands, until another document is there.
 */
import { randomUUID } from "node:crypto";
import { type AskedRead, captchaScript, framePointScript, readRefsPageScript } from "../../../../packages/browser/read-scripts.ts";
import { MAX_READ_ELEMENTS, MAX_READ_TEXT, type PageElement, type PageRead } from "../../../../packages/protocol/browser-control.ts";
import type { PageWindow } from "./controlled-page.ts";
import type { ActFacts } from "./page-acts.ts";
import type { Framed } from "./page-frames.ts";

/** So many frames of a page are read, and so deep one in another: an advertisement may stand in many. */
const MOST_FRAMES = 12, DEEPEST = 3;
/** So many letters at least are told of what the frames have, however long the page itself is. */
const LEAST_FRAMED = 4_000;

/** The refs of a read, up to the number `to`, that stand in that frame. */
interface Range { readonly from: number; readonly to: number; readonly frame: Framed }
const readings = new WeakMap<PageWindow, { readonly document: string; readonly frames: readonly Range[] }>();

/** The frame in which what that ref names stands: none where it stands in the page itself, or was read before. */
export function frameOf(page: PageWindow, ref: string): Framed | undefined {
  const { document, frames = [] } = readings.get(page) ?? {}, nth = Number(ref.slice(2));
  return document === page.document() ? frames.find(({ from, to }) => nth > from && nth <= to)?.frame : undefined;
}
/** The frames that the latest read has found, wherever they stand. */
export const framesOf = (page: PageWindow): readonly Framed[] => { const its = readings.get(page); return its?.document === page.document() ? its.frames.map(({ frame }) => frame) : []; };
/** Another kind of read is the latest now. */
export const forgets = (page: PageWindow): void => { readings.delete(page); };

type Said = Pick<PageRead, "url" | "title" | "text" | "cut" | "elements" | "snapshot" | "more_elements" | "captcha"> & { readonly frames?: number; readonly facts?: ActFacts };
const siteOf = (url: string): string => URL.canParse(url) ? new URL(url).host || "about:blank" : "about:blank";

/** What `asks` hands on goes to the page only for as long as whoever reads it may. It fails with `error` where no element is that `selector`. */
export async function readParts(page: PageWindow, { selector, visible }: { readonly selector: string | null; readonly visible: boolean }, asks: <T>(ask: (page: PageWindow) => Promise<T>) => Promise<T>): Promise<{ readonly page: PageRead; readonly facts: ActFacts } | { readonly error: "not_found" }> {
  const snapshotId = randomUUID(), documentId = page.document();
  const read = (given: Pick<AskedRead, "selector" | "first" | "maxText" | "maxElements">, frame?: Framed): Promise<Said | { error: "not_found" }> => {
    const script = readRefsPageScript({ ...given, visible, snapshotId, documentId });
    return asks((page) => page.evaluateInWorld?.(script, undefined, false, frame) ?? page.evaluate(script)) as Promise<Said | { error: "not_found" }>;
  };
  const its = await read({ selector, first: 0, maxText: MAX_READ_TEXT, maxElements: MAX_READ_ELEMENTS });
  if ("error" in its) return { error: its.error };
  const { frames: found = 0, facts = {}, ...main } = its, elements: PageElement[] = [...main.elements], lines = main.snapshot ? [main.snapshot] : [], ranges: Range[] = [];
  let { text, cut } = main, more = main.more_elements ?? 0, left = Math.max(LEAST_FRAMED, MAX_READ_TEXT - text.length), seen = 0;
  /** One that is on its way, or gone by now, is left out: but nobody goes on who may read no more. */
  const tries = async <T>(ask: () => Promise<T>): Promise<T | undefined> => {
    try { return await ask(); } catch {
      await asks(async () => undefined);
      return undefined;
    }
  };
  const goes = async (around: Framed | undefined, count: number, deep: number): Promise<void> => {
    for (let nth = 0; nth < count && seen < MOST_FRAMES; nth += 1) {
      seen += 1;
      const frame = await tries(() => asks(async (page) => page.framed?.(around, nth)));
      const part = frame && await tries(() => read({ selector: null, first: elements.length, maxText: left, maxElements: Math.max(0, MAX_READ_ELEMENTS - elements.length) }, frame));
      if (!frame || !part || "error" in part) continue;
      const site = siteOf(part.url), from = elements.length;
      elements.push(...part.elements.map((one) => ({ ...one, frame: site })));
      ranges.push({ from, to: elements.length, frame });
      if (part.snapshot) lines.push(`frame ${site}`, ...part.snapshot.split("\n").map((line) => `  ${line}`));
      if (part.text) text += `${text ? "\n\n" : ""}--- frame ${site} ---\n${part.text}`;
      left = Math.max(0, left - part.text.length);
      cut ||= part.cut;
      more += part.more_elements ?? 0;
      if (deep < DEEPEST) await goes(frame, part.frames ?? 0, deep + 1);
    }
  };
  await goes(undefined, found, 1);
  readings.set(page, { document: documentId, frames: ranges });
  const { snapshot: _, more_elements: __, ...rest } = main;
  return { facts, page: { ...rest, text, cut, elements, ...more > 0 && { more_elements: more }, snapshot: lines.join("\n"), snapshot_id: snapshotId, document_id: documentId } };
}

/** Where a point of that frame is on the page, once that is in view. */
export async function onPage(page: PageWindow, frame: Framed | undefined, at: { readonly x: number; readonly y: number }, may?: () => void): Promise<{ x: number; y: number } | { error: "stale" | "hidden" | "covered" }> {
  let point = at;
  for (let one = frame; one; one = one.around) {
    const said = await page.evaluateInWorld!(framePointScript(one.nth, point.x, point.y), may, false, one.around) as { x: number; y: number } | { error: "stale" | "hidden" | "covered" };
    if ("error" in said) return said;
    point = said;
  }
  return point;
}

/** Who asks on that page whether somebody is a person, if it can say so now. */
export const captchaOn = async (page: PageWindow): Promise<string | undefined> => {
  const said: unknown = await (page.evaluateInWorld?.(captchaScript) ?? Promise.resolve(undefined)).catch(() => undefined);
  return typeof said === "string" ? said : undefined;
};
