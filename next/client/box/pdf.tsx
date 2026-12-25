import "./pdf-old.ts";
import { getDocument, GlobalWorkerOptions, type PDFDocumentLoadingTask, type PDFDocumentProxy, type PDFPageProxy, PDFWorker, TextLayer, version } from "pdfjs-dist/legacy/build/pdf.mjs";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { NotLoaded } from "../awaited.tsx";
import { fetch, pageIsThere } from "../way.ts";
import { Note } from "./frame.tsx";
import type { Opened } from "./read.ts";
import { t } from "./words.ts";
import "./pdf.css";

/** What pdf.js fetches by its own names (vite.config.ts): what draws scanned pages, and the letters of Korean, Chinese and Japanese fonts that a document names and does not bring. */
const carried = new URL(`${import.meta.env.BASE_URL}assets/pdfjs-${version}/`, location.href).href;
/** An iPhone draws nothing on a larger canvas, and most browsers nothing on a longer one. A picture in the document that has more points is made smaller before it is drawn. */
const MOST_PIXELS = 2 ** 24, LONGEST = 32_000;
// Anybody may have written the document. A few bytes can ask for more than a phone, or any browser, has: that is not shown
/** A larger file is not taken into memory, and a larger picture is left out of its page: a sheet that was scanned at 600 dpi has half as many points. */
const MOST_BYTES = 100 * 2 ** 20, MOST_POINTS = 2 ** 26;
const MOST_PAGES = 2_000, /** A page that is so many times as high as it is wide. */ TALLEST = 200, /** Of one page. */ MOST_LINKS = 500, MOST_WORDS = 20_000;

/** Nothing is wrong with the file: it may be there with the next try. */
class Away extends Error {}
/** A part of these screens did not come, as after an update of the PC. */
class Lost extends Error {}

/** `shapes`: the height of each page by its width, of those that are shown. `end`: its workers end, whatever they do, and its fonts leave the page. */
interface Document { doc: PDFDocumentProxy; shapes: readonly number[]; /** The page that is drawn now, or was last: two at once would take the memory of two, and no less time. */ drawn: Promise<unknown>; end: () => void }

/** A worker, and when it listens: what it is sent before that is lost. */
function begin(worker: Worker): [Worker, Promise<void>] {
  return [worker, new Promise((ready, fail) => {
    worker.addEventListener("message", ({ data }) => { if ((data as { action?: string } | null)?.action === "ready") ready(); });
    worker.addEventListener("error", () => fail(new Lost()));
  })];
}

/** The bytes of the file, of which a proxy may not tell how many there are. */
async function bytesOf(answer: Response): Promise<Uint8Array> {
  const told = answer.headers.get("content-length");
  if (Number(told) > MOST_BYTES) { void answer.body?.cancel(); throw new Error("too large"); }
  if (told !== null || !answer.body) return new Uint8Array(await answer.arrayBuffer());
  const reader = answer.body.getReader(), parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MOST_BYTES) { void reader.cancel(); throw new Error("too large"); }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
}

/** One worker reads a document and another one draws it, both its own: a page that takes long, or never ends, holds up nothing else here. */
async function open(url: string, signal: AbortSignal): Promise<Document> {
  const [reads, listens] = begin(new Worker(new URL("./pdf-reads.ts", import.meta.url), { type: "module" }));
  // Safari before 16.4 can draw in the page alone
  const [draws, drawing] = typeof OffscreenCanvas === "undefined" ? [undefined, undefined] : begin(new Worker(new URL("./pdf-draws.ts", import.meta.url), { type: "module" }));
  let task: PDFDocumentLoadingTask | undefined;
  const end = (): void => {
    // pdf.js would wait for the word of a worker that may never have done
    void task?.destroy().catch(() => {});
    reads.terminate();
    draws?.terminate();
    const forget = (): void => { if (task) for (const font of [...document.fonts]) if (font.family.includes(`g_${task.docId}_`)) document.fonts.delete(font); };
    forget();
    // one may be on its way
    setTimeout(forget, 1_000);
  };
  signal.addEventListener("abort", end);
  try {
    const got = fetch(url, { signal }).then((answer) => {
      if (!answer.ok) throw answer.status >= 500 ? new Away() : new Error(String(answer.status));
      return bytesOf(answer);
    }, () => { throw new Away(); });
    const [data] = await Promise.all([got.catch((error: unknown) => { throw error instanceof TypeError ? new Away() : error; }), listens, drawing]);
    if (signal.aborted) throw new Away();
    GlobalWorkerOptions.rendererPorts = draws ? [draws] : [];
    task = getDocument({ data, worker: new PDFWorker({ port: reads as never }), wasmUrl: carried, cMapUrl: carried, maxImageSize: MOST_POINTS, canvasMaxAreaInBytes: 4 * MOST_PIXELS });
    GlobalWorkerOptions.rendererPorts = [];
    const doc = await task.promise, shapes: number[] = [];
    if (!(doc.numPages > 0)) throw new Error("no pages");
    for (let n = 1; n <= Math.min(doc.numPages, MOST_PAGES) && !signal.aborted; n++) {
      // a damaged page is empty, and those around it are shown
      const page = await doc.getPage(n).catch(() => null);
      shapes.push(page && shapeOf(page) || (shapes.at(-1) ?? Math.SQRT2));
    }
    return { doc, shapes, drawn: Promise.resolve(), end };
  } catch (error) { end(); throw error; } finally { signal.removeEventListener("abort", end); }
}

/** 0: nobody can draw it. */
function shapeOf(page: PDFPageProxy): number {
  const { width, height } = page.getViewport({ scale: 1 }), shape = height / width;
  return shape <= TALLEST ? shape : 0;
}

/** The pages of the PDF at `url`, one below the other; `read` is another one each time the PC was asked for it. `otherwise` stands below the word that it, or not all of it, cannot be shown. */
export function Pdf({ url, read, name, otherwise }: { url: string; read: Opened; name: string; otherwise: ReactNode }) {
  const [opened, setOpened] = useState<Document | null>(null), [failed, setFailed] = useState<"away" | "lost" | "bad" | null>(null), [tries, setTries] = useState(0), pages = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState<ReadonlySet<number>>(new Set()), [width, setWidth] = useState(0), asked = useRef(false);
  // one that was written anew takes the place of the old one when it is here, and whoever reads stays where they are
  useEffect(() => {
    const over = new AbortController(), { signal } = over;
    open(url, signal).then((now) => { if (signal.aborted) now.end(); else { setOpened(now); setFailed(null); } }, async (error: unknown) => {
      if (signal.aborted) return;
      // after an update only the new page has the part, and whoever pressed is led to it
      if (error instanceof Lost && asked.current && await pageIsThere()) return location.reload();
      asked.current = false;
      if (!signal.aborted) setFailed(error instanceof Away ? "away" : error instanceof Lost ? "lost" : "bad");
    });
    return () => over.abort();
  }, [url, tries]);
  useEffect(() => opened?.end, [opened]);
  useEffect(() => { if (failed) setTries(tries + 1); }, [read]);
  // only what is near what is in sight is drawn: the pictures of a long document would take all the memory of a phone
  useEffect(() => {
    const all = pages.current;
    if (!all) return;
    const seen = new IntersectionObserver((changed) => setNear((near) => {
      const now = new Set(near);
      for (const { target, isIntersecting } of changed) { const n = Number((target as HTMLElement).dataset["n"]); if (isIntersecting) now.add(n); else now.delete(n); }
      return now;
    }), { root: all, rootMargin: "100% 0px" }), sized = new ResizeObserver(() => setWidth(all.firstElementChild!.clientWidth));
    for (const page of all.querySelectorAll(":scope > [data-n]")) seen.observe(page);
    sized.observe(all.firstElementChild!);
    return () => { seen.disconnect(); sized.disconnect(); };
  }, [opened]);
  if (!opened) return failed === "lost" ? <div className="m-auto"><NotLoaded again={() => { asked.current = true; setTries(tries + 1); }} /></div> : <Note>{!failed ? t.opening : failed === "away" ? t.noFile.connection : <>{t.notShown}<br />{otherwise}</>}</Note>;
  const { doc, shapes } = opened;
  const lead = (n: number): void => { if (n >= shapes.length) return; const page = pages.current!.children[n] as HTMLElement; page.focus({ preventScroll: true }); page.scrollIntoView(); };
  return <div ref={pages} role="document" aria-label={name} tabIndex={0} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain bg-code p-2 pb-safe outline-none">
    {/* the height of a page is known before anything measures it: no `aspect-ratio`, which Safari 14 lacks */}
    {shapes.map((shape, n) => <div key={n} data-n={n} role="group" aria-label={t.pageOf(n + 1, doc.numPages)} tabIndex={-1} className="relative w-full flex-none overflow-hidden bg-[#fff] outline-none" style={{ paddingTop: `${100 * shape}%` }}>
      {near.has(n) && width > 0 && <Sheet of={opened} n={n + 1} width={width} onPage={lead} />}
    </div>)}
    {doc.numPages > shapes.length && <Note>{t.firstPages(shapes.length)}<br />{otherwise}</Note>}
  </div>;
}

/** What is on a page: its picture, the words over it, and its links. */
function Sheet({ of, n, width, onPage }: { of: Document; n: number; width: number; onPage: (n: number) => void }) {
  const paper = useRef<HTMLCanvasElement>(null), words = useRef<HTMLDivElement>(null), [links, setLinks] = useState<readonly Link[]>([]);
  useEffect(() => {
    const canvas = paper.current!, layer = words.current!, over = new AbortController(), { signal } = over, { doc } = of;
    void doc.getPage(n).then((page) => {
      const shape = shapeOf(page), scale = width / page.getViewport({ scale: 1 }).width;
      if (signal.aborted || !shape) return;
      const draw = async (): Promise<void> => {
        if (signal.aborted) return;
        const dense = Math.min(devicePixelRatio, Math.sqrt(MOST_PIXELS / shape) / width, LONGEST / shape / width), viewport = page.getViewport({ scale: scale * dense });
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        const picture = page.render({ canvas, viewport });
        signal.addEventListener("abort", () => picture.cancel());
        await picture.promise.catch(() => {});
        // what a picture is made of, such as the scan of a page, can be a hundred times as large
        page.cleanup();
      };
      of.drawn = of.drawn.then(draw).catch(() => {});
      // each by itself: a page whose words cannot be read is still seen
      page.getTextContent().then((content) => {
        if (signal.aborted) return;
        layer.style.setProperty("--total-scale-factor", String(scale * page.userUnit));
        const text = new TextLayer({ textContentSource: { ...content, items: content.items.slice(0, MOST_WORDS) }, container: layer, viewport: page.getViewport({ scale }) });
        signal.addEventListener("abort", () => text.cancel());
        return text.render();
      }).catch(() => {});
      linksOf(doc, page, signal).then((found) => { if (!signal.aborted) setLinks(found); }, () => {});
    }).catch(() => {});
    return () => {
      over.abort();
      layer.replaceChildren();
      canvas.width = canvas.height = 0;
    };
  }, [of, n, width]);
  const look = "absolute rounded-sm outline-accent focus-visible:outline-2";
  return <>
    <canvas ref={paper} width={0} height={0} aria-hidden className="absolute inset-0 size-full" />
    <div ref={words} className="pdf-words" />
    {links.map(({ to, ...style }, i) => typeof to === "string" ? <a key={i} href={to} target="_blank" rel="noreferrer" aria-label={to} title={to} className={look} style={style} /> : <button key={i} type="button" aria-label={t.goToPage(to + 1)} className={look} style={style} onClick={() => onPage(to)} />)}
  </>;
}

/** Where a page leads to: an address, or another page, the first one 0. Its place is told in parts of the page. */
interface Link { to: string | number; left: string; top: string; width: string; height: string }
async function linksOf(doc: PDFDocumentProxy, page: PDFPageProxy, signal: AbortSignal): Promise<Link[]> {
  const view = page.getViewport({ scale: 1 }), links: Link[] = [], part = (length: number, of: number): string => `${100 * length / of}%`;
  const all = (await page.getAnnotations() as { subtype?: string; rect?: number[]; url?: string; dest?: unknown }[]).filter(({ subtype, rect }) => subtype === "Link" && rect);
  for (const { rect, url, dest } of all.slice(0, MOST_LINKS)) {
    if (signal.aborted) break;
    const [at] = (typeof dest === "string" ? await doc.getDestination(dest) : dest as unknown[] | null | undefined) ?? [];
    const to = url && /^(?:https?|mailto):/i.test(url) ? url : typeof at === "number" ? at : at ? await doc.getPageIndex(at as never).catch(() => null) : null;
    if (to === null) continue;
    const [x1, y1] = view.convertToViewportPoint(rect![0]!, rect![1]!) as [number, number], [x2, y2] = view.convertToViewportPoint(rect![2]!, rect![3]!) as [number, number];
    links.push({ to, left: part(Math.min(x1, x2), view.width), top: part(Math.min(y1, y2), view.height), width: part(Math.abs(x2 - x1), view.width), height: part(Math.abs(y2 - y1), view.height) });
  }
  return links;
}
