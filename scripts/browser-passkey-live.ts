// A page of a real Chrome asks for a passkey, as Google does where it wants to know who somebody is: in a window that it opens, in itself and in
// a frame of another site. Chrome would do that in a box of its own, and drop each press and key that comes over the DevTools Protocol for as long as
// that is open. A headless one has no such box, so these have windows, for which this needs Xvfb. Here they reach the page, in the browser of Ovis and in the person's own behind the real gate.
//
//   bun scripts/check.ts run bun scripts/browser-passkey-live.ts [ovis | own]
//
// Exits 1 when a check fails.
import assert from "node:assert/strict";
import type { ControlledPage, PageWindow } from "../apps/host/services/browser/controlled-page.ts";
import { clicked, pressed } from "../apps/host/services/browser/page-input.ts";
import { inBrowsers, until } from "./live-browsers.ts";

// before its first box Chrome asks that computer for Bluetooth, for up to 25 s where nobody answers: here it hears at once that there is none
process.env["DBUS_SYSTEM_BUS_ADDRESS"] = "unix:path=/nowhere";

let hits: string[] = [];
/** It asks as it comes. Its button says that it was pressed, and its field which key. */
const ASKS = `<button style="position: fixed; left: 0; top: 0; width: 200px; height: 100px" onclick="fetch('/hit?press'); q.focus()">Try another way</button><input id="q" style="position: fixed; top: 150px" onkeydown="fetch('/hit?key-' + event.key)">
<script>fetch("/hit?asks"); navigator.credentials.get({ publicKey: { challenge: new Uint8Array(32), timeout: 120000, allowCredentials: [{ type: "public-key", id: new Uint8Array(16) }] } }).catch((error) => fetch("/hit?" + error.name));</script>`;
const PAGES: Record<string, () => string> = {
  "/asks": () => ASKS,
  "/opens": () => `<button style="position: fixed; left: 0; top: 0; width: 200px; height: 100px" onclick="open('/asks', 'its', 'width=600,height=600')">Begin</button>`,
  "/frames": () => `<body style="margin: 0"><iframe src="http://127.0.0.1:${site.port}/inner" allow="publickey-credentials-get *" style="border: 0; width: 600px; height: 400px"></iframe>`,
  "/inner": () => `<body style="margin: 0"><iframe src="http://localhost:${site.port}/asks" allow="publickey-credentials-get *" style="border: 0; width: 500px; height: 300px"></iframe>`,
};
const site = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  fetch(request): Response {
    const { pathname, search } = new URL(request.url), page = PAGES[pathname];
    if (pathname === "/hit") hits.push(search.slice(1));
    return new Response(page && `<!doctype html><title>${pathname}</title>${page()}`, { status: page || pathname === "/hit" ? 200 : 404, headers: { "content-type": "text/html" } });
  },
});
let failed = 0;

async function goes(browser: string, page: ControlledPage): Promise<void> {
  const check = async (name: string, run: () => Promise<void>): Promise<void> => {
    hits = [];
    try { await run(); console.log(`ok: ${browser}: ${name}`); } catch (error) { failed += 1; console.log(`FAIL: ${browser}: ${name}: ${error instanceof Error ? error.message : String(error)} (${hits.join(", ")})`); }
  };
  const to = (path: string): Promise<void> => page.navigate(`http://localhost:${site.port}${path}`);
  /** Chrome's box comes a while after the page has asked: each press is to be there until long after that. */
  const takes = async (window: PageWindow): Promise<void> => {
    await until("it has asked", () => hits.includes("asks"));
    const presses = (): number => hits.filter((hit) => hit === "press").length;
    for (const end = Date.now() + 2_500; Date.now() < end;) {
      const before = presses();
      await window.input(clicked(50, 50));
      await until("the press is there", () => presses() > before);
    }
    await window.input(pressed("a"));
    await until("the key is there", () => hits.includes("key-a"));
    // it waits still, as for somebody who looks for their key, and has not failed for another reason
    assert.deepEqual(hits.slice(hits.indexOf("asks")).filter((hit) => hit.endsWith("Error")), []);
  };
  await check("a page that asks for a passkey takes presses and keys, also once it is loaded anew", async () => {
    await to("/asks");
    await takes(page);
    hits = [];
    await page.go("reload");
    await takes(page);
  });
  await check("so does a frame of its site in one of another", async () => {
    await to("/frames");
    await takes(page);
  });
  await check("so does a window that asks as it comes", async () => {
    await to("/opens");
    await page.input(clicked(50, 50));
    await until("the window is in front", () => page.front() !== page);
    const window = page.front();
    await takes(window);
    window.close();
    await until("it is closed", () => page.front() === page);
  });
}

try { await inBrowsers(goes, undefined, true); } finally { await site.stop(true); }
if (failed > 0) process.exit(1);
