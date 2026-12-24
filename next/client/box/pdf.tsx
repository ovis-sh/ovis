import "./pdf-old.ts";
import { getDocument, type PDFDocumentLoadingTask, type PDFDocumentProxy, type PDFPageProxy, PDFWorker, TextLayer } from "pdfjs-dist/legacy/build/pdf.mjs";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { fetch } from "../way.ts";
import { Note } from "./frame.tsx";
import type { Opened } from "./read.ts";
import { t } from "./words.ts";
import "./pdf.css";

/** What pdf.js fetches by its own names (scripts/pdfjs-assets.ts): what draws scanned pages, and the letters of Korean, Chinese and Japanese fonts that a document names and does not bring. */
const carried = (folder: string): string => new URL(`${import.meta.env.BASE_URL}assets/${folder}/`, location.href).href;
/** An iPhone draws nothing on a larger canvas, and most browsers nothing on a longer one. */
const MOST_PIXELS = 2 ** 24, LONGEST = 32_000;
/** A larger file is not taken into the memory of a phone. */
const MOST_BYTES = 100 * 2 ** 20;

/** Nothing is wrong with the file: it may be there with the next try. */
class Away extends Error {}

/** `shapes`: the height of each page by its width. `end`: its fonts leave the page, and its worker ends. */
interface Document { doc: PDFDocumentProxy; shapes: readonly number[]; end: () => void }

/** A document is read by a worker of its own. */
async function open(url: string, signal: AbortSignal): Promise<Document> {
  const port = new Worker(new URL("./pdf-worker.ts", import.meta.url), { type: "module" });
  let task: PDFDocumentLoadingTask | undefined;
  const end = (): void => { void Promise.resolve(task?.destroy()).catch(() => {}).finally(() => port.terminate()); };
  signal.addEventListener("abort", end);
  const fetched = async (): Promise<ArrayBuffer> => {
    const answer = await fetch(url, { signal }).catch(() => { throw new Away(); });
    if (!answer.ok) throw answer.status >= 500 ? new Away() : new Error(String(answer.status));
    if (Number(answer.headers.get("content-length")) > MOST_BYTES) { void answer.body?.cancel(); throw new Error("too large"); }
    return await answer.arrayBuffer().catch(() => { throw new Away(); });
  };
  const work = async (ready: Promise<void>): Promise<Document> => {
    // what a worker is sent before it listens is lost, and the document would open for ever
    const [bytes] = await Promise.all([fetched(), ready]);
    if (signal.aborted) throw new Away();
    task = getDocument({ data: new Uint8Array(bytes), worker: new PDFWorker({ port: port as never }), wasmUrl: carried("pdfjs-wasm"), cMapUrl: carried("pdfjs-cmaps") });
    const doc = await task.promise, shapes: number[] = [];
    if (doc.numPages === 0) throw new Error("no pages");
    for (let n = 1; n <= doc.numPages; n++) {
      // a damaged page is empty, and those around it are shown
      const page = await doc.getPage(n).catch(() => null), view = page?.getViewport({ scale: 1 });
      shapes.push(view ? view.height / view.width : shapes.at(-1) ?? Math.SQRT2);
    }
    return { doc, shapes, end };
  };
  try {
    return await new Promise<Document>((done, fail) => {
      port.addEventListener("error", () => fail(new Away()));
      work(new Promise((ready) => { port.addEventListener("message", ({ data }) => { if ((data as { action?: string } | null)?.action === "ready") ready(); }); })).then(done, fail);
    });
  } catch (error) { end(); throw error; } finally { signal.removeEventListener("abort", end); }
}

/** All pages of the PDF at `url`, one below the other; `read` is another one each time the PC was asked for it. `otherwise` stands below the word that it cannot be shown. */
export function Pdf({ url, read, name, otherwise }: { url: string; read: Opened; name: string; otherwise: ReactNode }) {
  const [opened, setOpened] = useState<Document | null>(null), [failed, setFailed] = useState<"away" | "bad" | null>(null), [tries, setTries] = useState(0), pages = useRef<HTMLDivElement>(null);
  // one that was written anew takes the place of the old one when it is here, and whoever reads stays where they are
  useEffect(() => {
    const over = new AbortController(), { signal } = over;
    open(url, signal).then((now) => { if (signal.aborted) now.end(); else { setOpened(now); setFailed(null); } }, (error: unknown) => { if (!signal.aborted) setFailed(error instanceof Away ? "away" : "bad"); });
    return () => over.abort();
  }, [url, tries]);
  useEffect(() => opened?.end, [opened]);
  useEffect(() => { if (failed === "away") setTries(tries + 1); }, [read]);
  if (!opened) return <Note>{!failed ? t.opening : failed === "away" ? t.noFile.connection : <>{t.notShown}<br />{otherwise}</>}</Note>;
  const { doc, shapes } = opened;
  return <div ref={pages} role="document" aria-label={name} tabIndex={0} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain bg-code p-2 pb-safe outline-none">
    {shapes.map((shape, i) => <Page key={i} doc={doc} n={i + 1} label={t.pageOf(i + 1, shapes.length)} shape={shape} onPage={(n) => { const page = pages.current!.children[n] as HTMLElement | undefined; page?.focus({ preventScroll: true }); page?.scrollIntoView(); }} />)}
  </div>;
}

/** One page. Only near what is in sight it holds a picture: those of a long document would take all the memory of a phone. */
function Page({ doc, n, label, shape, onPage }: { doc: PDFDocumentProxy; n: number; label: string; shape: number; onPage: (n: number) => void }) {
  const box = useRef<HTMLDivElement>(null), paper = useRef<HTMLCanvasElement>(null), words = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0), [near, setNear] = useState(false), [links, setLinks] = useState<readonly Link[]>([]);
  useEffect(() => {
    const own = box.current!, seen = new IntersectionObserver((all) => setNear(all.at(-1)!.isIntersecting), { root: own.parentElement, rootMargin: "100% 0px" }), sized = new ResizeObserver(() => setWidth(own.clientWidth));
    seen.observe(own);
    sized.observe(own);
    return () => { seen.disconnect(); sized.disconnect(); };
  }, []);
  useEffect(() => {
    if (!near || width === 0) return;
    const canvas = paper.current!, layer = words.current!;
    let over = false, stop = (): void => {};
    const drawn = doc.getPage(n).then(async (page) => {
      if (over) return page;
      const scale = width / page.getViewport({ scale: 1 }).width, dense = Math.min(devicePixelRatio, Math.sqrt(MOST_PIXELS / shape) / width, LONGEST / shape / width), viewport = page.getViewport({ scale: scale * dense });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      layer.style.setProperty("--total-scale-factor", String(scale * page.userUnit));
      const picture = page.render({ canvas, viewport }), text = new TextLayer({ textContentSource: page.streamTextContent(), container: layer, viewport: page.getViewport({ scale }) });
      stop = () => { picture.cancel(); text.cancel(); };
      // each by itself: a page whose words cannot be read is still seen
      const [found] = await Promise.all([linksOf(doc, page).catch(() => []), picture.promise.catch(() => {}), text.render().catch(() => {})]);
      if (!over) setLinks(found);
      return page;
    }).catch(() => null);
    return () => {
      over = true;
      stop();
      layer.replaceChildren();
      canvas.width = canvas.height = 0;
      void drawn.then((page) => page?.cleanup());
    };
  }, [doc, n, near, width]);
  const over = "absolute rounded-sm outline-accent focus-visible:outline-2";
  // its height is known before anything measures it: no `aspect-ratio`, which Safari 14 lacks
  return <div ref={box} role="group" aria-label={label} tabIndex={-1} className="relative w-full flex-none overflow-hidden bg-[#fff] outline-none" style={{ paddingTop: `${100 * shape}%` }}>
    <canvas ref={paper} width={0} height={0} aria-hidden className="absolute inset-0 size-full" />
    <div ref={words} className="pdf-words" />
    {links.map(({ to, ...style }, i) => typeof to === "string" ? <a key={i} href={to} target="_blank" rel="noreferrer" aria-label={to} className={over} style={style} /> : <button key={i} type="button" aria-label={t.goToPage(to + 1)} className={over} style={style} onClick={() => onPage(to)} />)}
  </div>;
}

/** Where a page leads to: an address, or another page, the first one 0. Its place is told in parts of the page. */
interface Link { to: string | number; left: string; top: string; width: string; height: string }
async function linksOf(doc: PDFDocumentProxy, page: PDFPageProxy): Promise<Link[]> {
  const view = page.getViewport({ scale: 1 }), links: Link[] = [], part = (length: number, of: number): string => `${100 * length / of}%`;
  for (const { subtype, rect, url, dest } of await page.getAnnotations() as { subtype?: string; rect?: number[]; url?: string; dest?: unknown }[]) {
    if (subtype !== "Link" || !rect) continue;
    const [at] = (typeof dest === "string" ? await doc.getDestination(dest) : dest as unknown[] | null | undefined) ?? [];
    const to = url && /^(?:https?|mailto):/i.test(url) ? url : typeof at === "number" ? at : at ? await doc.getPageIndex(at as never).catch(() => null) : null;
    if (to === null) continue;
    const [x1, y1] = view.convertToViewportPoint(rect[0]!, rect[1]!) as [number, number], [x2, y2] = view.convertToViewportPoint(rect[2]!, rect[3]!) as [number, number];
    links.push({ to, left: part(Math.min(x1, x2), view.width), top: part(Math.min(y1, y2), view.height), width: part(Math.abs(x2 - x1), view.width), height: part(Math.abs(y2 - y1), view.height) });
  }
  return links;
}
