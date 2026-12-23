// What each engine makes a page download: its own script (minified, brotli), its wasm and its CSS. The fonts are the same for both.
import { buildPages, compressed } from "./serve.ts";
await buildPages();
const size = async (name: string) => { const raw = Bun.file(new URL(`../dist/${name}`, import.meta.url)).size; return { raw, br: (await compressed(name)).length }; };
const rows = { "ovis js": await size("start-ovis.js"), "ovis wasm": await size("ghostty-vt.wasm"), "xterm js": await size("start-xterm.js"), "xterm css": await size("css/xterm.css"), "wterm js": await size("start-wterm.js"), "wterm wasm": await size("wterm.wasm"), "wterm css": await size("css/wterm.css"), "ovis css": await size("css/components/PaneTerminal.css") };
console.log(rows);
