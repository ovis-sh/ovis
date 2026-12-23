// Builds the trial pages into dist/ and serves them: bun run/serve.ts [port] [folder for the phone page's answers] [address to listen on]
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";

const root = resolve(import.meta.dir, "..");
/** TRIAL_DIST: a page left open for its owner is not swept away by the next check */
const dist = process.env["TRIAL_DIST"] ?? join(root, "dist");
const web = resolve(root, "../../apps/web/src");
const WASM = resolve(root, "../../packages/ghostty-wasm/ghostty-vt.wasm");

/** compresses what a page loads before anybody waits for it */
export const warm = (): Promise<unknown> => Promise.all(["start-ovis.js", "start-xterm.js", "start-wterm.js", "ghostty-vt.wasm", "wterm.wasm", "css/xterm.css", "css/wterm.css", "css/fonts/fonts.css", "css/components/PaneTerminal.css"].map(compressed));

export async function buildPages(): Promise<void> {
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });
  const pages = ["trial", "phone", "start-ovis", "start-xterm", "start-wterm"].filter((page) => existsSync(join(root, `page/${page}.ts`)));
  const built = await Bun.build({ entrypoints: pages.map((page) => join(root, `page/${page}.ts`)), outdir: dist, target: "browser", minify: true, define: { "import.meta.env.DEV": "false" } });
  if (!built.success) throw new AggregateError(built.logs, "the trial page did not build");
  cpSync(join(root, "recordings"), join(dist, "recordings"), { recursive: true });
  const html = readFileSync(join(root, "page/trial.html"), "utf8");
  for (const page of pages) writeFileSync(join(dist, `${page}.html`), existsSync(join(root, `page/${page}.html`)) ? readFileSync(join(root, `page/${page}.html`)) : html.replace("trial.js", `${page}.js`));
  // the stylesheets as they are, their fonts as files beside them: bundled, every font would be inside the CSS
  cpSync(join(web, "fonts"), join(dist, "css/fonts"), { recursive: true });
  const hangul = readFileSync(join(web, "fonts/pretendard/pretendard-hangul.css"), "utf8");
  writeFileSync(join(dist, "css/fonts/pretendard/wide.css"), hangul.replaceAll("Ovis Hangul Mono", "Ovis Hangul Mono Wide").replaceAll("font-style: normal;", "font-style: normal; size-adjust: 116%;"));
  cpSync(join(web, "components/PaneTerminal.css"), join(dist, "css/components/PaneTerminal.css"));
  cpSync(join(root, "node_modules/@xterm/xterm/css/xterm.css"), join(dist, "css/xterm.css"));
  cpSync(join(root, "node_modules/@wterm/dom/src/terminal.css"), join(dist, "css/wterm.css"));
  cpSync(join(root, "node_modules/@wterm/ghostty/wasm/ghostty-vt.wasm"), join(dist, "wterm.wasm"));
  cpSync(WASM, join(dist, "ghostty-vt.wasm"));
}

/** as a release serves them: the text and the wasm compressed ahead */
const packed = new Map<string, Uint8Array<ArrayBuffer>>();
export async function compressed(name: string): Promise<Uint8Array<ArrayBuffer>> {
  let bytes = packed.get(name);
  if (!bytes) packed.set(name, bytes = new Uint8Array(brotliCompressSync(await Bun.file(join(dist, name)).bytes(), { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } })));
  return bytes;
}

export function servePages(port = 0, hostname = "127.0.0.1", results?: (body: unknown) => void) {
  return Bun.serve({ port, hostname, async fetch(request) {
    const { pathname } = new URL(request.url);
    if (request.method === "POST" && pathname === "/results" && results) {
      if (Number(request.headers.get("content-length") ?? 0) > 5_000_000) return new Response("too long", { status: 413 });
      results(await request.json());
      return new Response(null, { status: 204 });
    }
    const name = pathname === "/" ? "phone.html" : decodeURIComponent(pathname.slice(1));
    if (name.includes("..") || request.method !== "GET") return new Response("no", { status: 400 });
    const file = Bun.file(join(dist, name.endsWith("ghostty-vt.wasm") ? "ghostty-vt.wasm" : name));
    if (!(await file.exists())) return new Response("not found", { status: 404 });
    if (/\.(js|css|wasm)$/.test(name) && request.headers.get("accept-encoding")?.includes("br")) return new Response(await compressed(name.endsWith("ghostty-vt.wasm") ? "ghostty-vt.wasm" : name), { headers: { "content-type": file.type, "content-encoding": "br", "cache-control": "no-store" } });
    // a recording is a gzip file the page opens itself, not a compressed answer
    return new Response(file, { headers: { "cache-control": "no-store", ...(name.endsWith(".gz") ? { "content-type": "application/octet-stream" } : {}) } });
  } });
}

// Serves the phone page to its owner: every answer sent is one file in the folder given
if (import.meta.main) {
  const [port = "0", folder, address = "127.0.0.1"] = process.argv.slice(2);
  await buildPages();
  if (folder) mkdirSync(folder, { recursive: true });
  const server = servePages(Number(port), address, folder ? (body) => writeFileSync(join(folder, `${new Date().toISOString().replaceAll(":", "-")}.json`), JSON.stringify(body, null, 1)) : undefined);
  console.log(`http://${address}:${server.port}/  and /trial.html`);
}
