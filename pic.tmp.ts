// how long one picture in true colours holds the server up
import { herdrTerminal } from "./next/server/herdr-terminal.ts";
const [columns, rows] = [120, 40]; let print: (s: string) => void = () => {}, asked = 0;
const esc = "\x1b", n = () => Math.floor(Math.random() * 256);
const frame = () => Array.from({ length: rows }, (_, r) => `${esc}[${r + 1};1H` + Array.from({ length: columns }, () => `${esc}[0;38;2;${n()};${n()};${n()};48;2;${n()};${n()};${n()}m\u2580`).join("")).join("");
const plain = () => Array.from({ length: rows }, () => Array.from({ length: columns }, () => `${esc}[38;2;1;2;3m${esc}[48;2;4;5;6m\u2580`).join("")).join("\n");
const t = await herdrTerminal({ size: async () => ({ columns, rows }), place: async () => "", screen: async () => { asked++; return plain(); }, arrow: async () => {},
  hold: (_: unknown, __: unknown, took: (s: string) => void) => { print = (s) => took(Buffer.from(`${esc}[?2026h${s}${esc}[?2026l`).toString("latin1")); return { over: new Promise(() => {}), type() {}, size() {}, paint() {}, leave() {}, kill() {} }; } } as never, null, false);
t.look({ screen() {}, print() {}, shown() {}, end() {} } as never, 0);
const frames = Array.from({ length: 60 }, frame); let most = 0, sum = 0, last = performance.now(), gap = 0;
const beat = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last); last = now; }, 1);
Bun.gc(true); const before = process.memoryUsage().rss;
for (const f of frames) { const a = performance.now(); print(f); const d = performance.now() - a; most = Math.max(most, d); sum += d; await Bun.sleep(50); }
clearInterval(beat); Bun.gc(true);
console.log(JSON.stringify({ perFrameMostMs: +most.toFixed(1), perFrameMeanMs: +(sum / 60).toFixed(1), longestGapMs: +gap.toFixed(1), asked, rssGrowMB: +((process.memoryUsage().rss - before) / 1e6).toFixed(1) }));
process.exit(0);
