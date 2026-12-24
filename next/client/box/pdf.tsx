import "./pdf-old.ts";
import { getDocument, type PDFDocumentProxy, type PDFPageProxy, PDFWorker, TextLayer } from "pdfjs-dist/legacy/build/pdf.mjs";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { fetch } from "../way.ts";
import { Note } from "./frame.tsx";
import { t } from "./words.ts";
import "./pdf.css";

/** What draws scanned pages, which pdf.js fetches by its own names (scripts/pdfjs-assets.ts). */
const DECODERS = new URL(`${import.meta.env.BASE_URL}assets/pdfjs-wasm/`, location.href).href;

/** `shapes`: the height of each page by its width. */
interface Opened { doc: PDFDocumentProxy; shapes: readonly number[] }

/** A document is read by a worker of its own, which ends with `signal`. */
async function open(url: string, signal: AbortSignal): Promise<Opened> {
  const port = new Worker(new URL("./pdf-worker.ts", import.meta.url), { type: "module" });
  signal.addEventListener("abort", () => port.terminate());
  // what it is sent before it listens is lost, and the document would open for ever
  const ready = new Promise<void>((done, fail) => {
    port.addEventListener("message", ({ data }) => { if ((data as { action?: string } | null)?.action === "ready") done(); });
    port.addEventListener("error", () => fail(new Error("pdf.js did not start")));
  });
  const answer = await fetch(url, { signal });
  if (!answer.ok) throw new Error(`${answer.status}`);
  const [bytes] = await Promise.all([answer.arrayBuffer(), ready]);
  const doc = await getDocument({ data: new Uint8Array(bytes), worker: new PDFWorker({ port: port as never }), wasmUrl: DECODERS }).promise, shapes: number[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const { width, height } = (await doc.getPage(n)).getViewport({ scale: 1 });
    shapes.push(height / width);
  }
  return { doc, shapes };
}

/** All pages of the PDF at `url`, one below the other. `otherwise` stands below the word that it cannot be shown. */
export function Pdf({ url, name, otherwise }: { url: string; name: string; otherwise: ReactNode }) {
  const [opened, setOpened] = useState<Opened | "failed" | null>(null), pages = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const over = new AbortController(), { signal } = over;
    open(url, signal).then((opened) => { if (!signal.aborted) setOpened(opened); }, () => { if (!signal.aborted) { over.abort(); setOpened("failed"); } });
    return () => { over.abort(); setOpened(null); };
  }, [url]);
  if (opened === null || opened === "failed") return <Note>{opened === null ? t.opening : <>{t.notShown}<br />{otherwise}</>}</Note>;
  const { doc, shapes } = opened;
  return <div ref={pages} role="document" aria-label={name} tabIndex={0} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain bg-code p-2 pb-safe outline-none">
    {shapes.map((shape, i) => <Page key={i} doc={doc} n={i + 1} label={t.pageOf(i + 1, shapes.length)} shape={shape} onPage={(n) => pages.current!.children[n]?.scrollIntoView()} />)}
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
      const scale = width / page.getViewport({ scale: 1 }).width, viewport = page.getViewport({ scale: scale * devicePixelRatio });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      layer.style.setProperty("--total-scale-factor", String(scale));
      const picture = page.render({ canvas, viewport }), text = new TextLayer({ textContentSource: page.streamTextContent(), container: layer, viewport: page.getViewport({ scale }) });
      stop = () => { picture.cancel(); text.cancel(); };
      // each by itself: a page whose words cannot be read is still seen
      const [found] = await Promise.all([linksOf(doc, page).catch(() => []), picture.promise.catch(() => {}), text.render().catch(() => {})]);
      if (!over) setLinks(found);
      return page;
    });
    return () => {
      over = true;
      stop();
      layer.replaceChildren();
      canvas.width = canvas.height = 0;
      drawn.then((page) => page.cleanup(), () => {});
    };
  }, [doc, n, near, width]);
  const over = "absolute rounded-sm outline-accent focus-visible:outline-2";
  return <div ref={box} role="group" aria-label={label} className="relative w-full flex-none overflow-hidden bg-[#fff]" style={{ aspectRatio: `1 / ${shape}` }}>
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
