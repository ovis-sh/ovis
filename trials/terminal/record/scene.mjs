// The programs whose output is recorded. Run inside a terminal: `node scene.mjs <scene> <gate>`. It waits until the file
// <gate> exists, so the recorder is attached before the first byte, prints its scene, then stays until it is killed.
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { deflateSync } from "node:zlib";

const [scene, gate] = process.argv.slice(2);
const out = (text) => process.stdout.write(text);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sgr = (codes, text) => `\x1b[${codes}m${text}\x1b[0m`;

function glyphs() {
  out("\x1b[2J\x1b[H");
  const lines = [
    "ascii  The quick brown fox jumps |0O1lI| {}[]()<> => != ===",
    "korean 한글 출력 확인: 값싼 닭고기 뷁 ㅎㅏㄴ ㄱㄴㄷ 가나다|",
    "nfd    " + "한글".normalize("NFD") + "| cafe\u0301 a\u0308| Z\u0351\u0343\u0353|",
    "japan  日本語のテスト カタカナ ｶﾀｶﾅ ー、。「」|",
    "china  中文測試 简体中文 繁體，。！|",
    "emoji  😀🎉🚀✅❌⭐⚡| text ✔ ✖ ⚠ ☑ ❤ ▶|",
    "vs16   ❤️ ⚠️ ✔️ ☑️ ▶️ ℹ️| vs15 ⌚︎ ⚡︎|",
    "zwj    👨‍👩‍👧‍👦| 👩‍💻| 🏳️‍🌈| 🧑🏽‍🚀|",
    "skin   👍🏻👍🏿| flag 🇰🇷🇯🇵🇺🇸| keycap 1️⃣ #️⃣|",
    "thai   ภาษาไทย| hindi हिन्दी| arabic العربية| hebrew עברית|",
    "ambig  ±×÷°§¶…—–•→←↑↓⇒∀∑√∞≠≤≥①②③㈜℃|",
    "box    ┌──┬──┐ ╔══╦══╗ ╭──╮ ┏━━┓ ├╌╌┤ ╱╲╳",
    "       │한│글│ ║  ║  ║ │  │ ┃  ┃ └──┴──┘",
    "       └──┴──┘ ╚══╩══╝ ╰──╯ ┗━━┛ ┄┈┊┆",
    "block  ▁▂▃▄▅▆▇█ ▏▎▍▌▋▊▉█ ░▒▓ ▖▗▘▝▚▞ ▀▄",
    "braill ⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏ ⣿⣀⣤⣶ power \ue0b0\ue0b1\ue0b2\ue0b3 nerd \uf09b \uf121 \ue718|",
    "spin   ✻ ✽ ✶ ✳ ✢ · ⏺ ⎿ ❯ › » ● ○ ◐ ◯ ▸ ▾ ⏵⏵|",
    "attr   " + [["1", "bold"], ["2", "dim"], ["3", "italic"], ["4", "under"], ["4:3", "curly"], ["9", "strike"], ["7", "inverse"], ["53", "over"], ["8", "hidden"]].map(([c, t]) => sgr(c, t)).join(" "),
    "color  " + Array.from({ length: 8 }, (_, i) => sgr(`3${i}`, "■") + sgr(`9${i}`, "■") + sgr(`4${i}`, " ") + sgr(`10${i}`, " ")).join(""),
    "256    " + Array.from({ length: 36 }, (_, i) => sgr(`48;5;${16 + i * 6}`, " ")).join("") + " " + Array.from({ length: 12 }, (_, i) => sgr(`38;5;${232 + i * 2}`, "▓")).join(""),
    "rgb    " + Array.from({ length: 48 }, (_, i) => sgr(`48;2;${i * 5};${120};${255 - i * 5}`, " ")).join(""),
    "ulcol  " + sgr("4;58;2;255;80;80", "red underline") + " " + sgr("4:3;58;5;45", "cyan curly") + " " + sgr("1;38;2;255;255;255;48;2;30;60;90", " white on blue "),
    "korattr" + sgr("1;32", "굵은 초록") + " " + sgr("2", "흐린 글") + " " + sgr("7", "반전 한글") + " " + sgr("4;33", "밑줄 노랑") + "|",
    "tab\tone\ttwo\t세\t넷|",
  ];
  out(lines.join("\r\n") + "\r\n");
  out("cursor 여기>");
}

function screen() {
  // a full-screen program: alternate screen, scroll region, insert and delete, erase, origin mode, saved cursor
  const rows = process.stdout.rows, cols = process.stdout.columns;
  out("\x1b[?1049h\x1b[2J\x1b[H");
  for (let y = 1; y <= rows; y++) out(`\x1b[${y};1H\x1b[48;5;${234 + (y % 4)}m${`줄 ${y} `.padEnd(8)}${"·".repeat(Math.max(0, cols - 9))}\x1b[0m`);
  out(`\x1b[5;${rows - 4}r\x1b[${rows - 4};1H`);
  for (let i = 0; i < 30; i++) out(`\n\x1b[3${(i % 6) + 1}m스크롤 region ${i} ✻\x1b[0m`);
  out("\x1b[7;1H\x1b[2L\x1b[7;3H두 줄 삽입 inserted\x1b[12;1H\x1b[3M\x1b[r");
  out("\x1b[9;5H\x1b[4@끼움\x1b[10;5H\x1b[6P\x1b[11;5H\x1b[10X\x1b[3;1H\x1b[K\x1b[2;4H한\x1b[2;5Hx\x1b[4;4H한\x1b[4;4Hy");
  out(`\x1b[?6h\x1b[?6l\x1b7\x1b[${rows};1H\x1b[7m ESC to exit · 상태 줄 ${" ".repeat(Math.max(0, cols - 30))}\x1b[0m\x1b8`);
  out("\x1b[6;12H\x1b[5 q");
}

function links() {
  out("\x1b[2J\x1b[H");
  out("osc8   \x1b]8;;https://example.com/osc8\x1b\\label of a link\x1b]8;;\x1b\\ and \x1b]8;;file:///tmp/a.txt\x1b\\a file\x1b]8;;\x1b\\\r\n");
  out("plain  see https://example.com/path?q=1&x=한글 (https://example.org/a_(b)).\r\n");
  out("path   src/lib/terminal.ts:42:7 and /etc/hosts and ./README.md\r\n");
  out(`long   https://example.com/${"wrapped-address/".repeat(9)}end\r\n`);
}

function wrap() {
  out("\x1b[2J\x1b[H");
  for (let i = 0; i < 30; i++) out(`${i}: ${"이 줄은 화면보다 길어서 접힙니다. This line is longer than the screen and wraps. ".repeat(3)}\r\n`);
  out("$ ");
}

function history() {
  for (let i = 1; i <= 5000; i++) out(`\x1b[3${(i % 6) + 1}m${String(i).padStart(5, "0")}\x1b[0m history line ${"가나다라마바사".slice(0, i % 7)} ${"x".repeat(i % 50)}\r\n`);
  out("$ ");
}

async function flood() {
  // an unasked-for `cat` of a big log: 6 MB of coloured lines, one in three Korean
  let block = "";
  for (let i = 0; i < 90000; i++) {
    block += i % 3 === 0 ? `\x1b[90m  └ 한글 로그 출력 ${i} 값을 확인합니다\x1b[0m \x1b[44m\ue0b0\x1b[0m ${"#".repeat(i % 24)}\r\n`
      : `\x1b[3${(i % 7) + 1}m${String(i).padStart(6, "0")}\x1b[0m \x1b[1mok\x1b[22m build step ${i} \x1b[32m✓\x1b[0m passed in ${(i * 7) % 97} ms\r\n`;
    if (block.length > 60000) { if (!process.stdout.write(block)) await new Promise((r) => process.stdout.once("drain", r)); block = ""; }
  }
  out(block);
  await sleep(500);
  out("\x1b[2J");
  await sleep(300);
  out("\x1b[HFLOOD-END\r\n$ ");
}

async function redraw() {
  // a full-screen agent redrawing at 30 frames a second for 6 s inside synchronized updates, as Claude Code's full-screen view does
  const rows = process.stdout.rows, cols = process.stdout.columns;
  out("\x1b[?1049h\x1b[2J");
  for (let f = 0; f < 180; f++) {
    let frame = "\x1b[?2026h\x1b[H";
    for (let y = 0; y < rows - 1; y++) {
      const n = f + y;
      frame += `\x1b[${y + 1};1H\x1b[K\x1b[38;5;${(n % 200) + 20}m⏺\x1b[0m ${n % 4 === 0 ? "\x1b[1m설명\x1b[0m 이 파일을 고쳤습니다 " : "Edited src/lib/file"}${n} \x1b[32m+${n % 90}\x1b[0m \x1b[31m-${n % 40}\x1b[0m`.slice(0, cols * 4);
    }
    frame += `\x1b[${rows};1H\x1b[K\x1b[33m✻ 생각하는 중… (${f}s · esc to interrupt)\x1b[0m\x1b[?2026l`;
    out(frame);
    await sleep(33);
  }
  // herdr 1 sends only cells that changed: a cleared screen makes the marker one run of text
  out("\x1b[2J");
  await sleep(300);
  out("\x1b[HREDRAW-END");
}

function png(width, height, pixel) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let c = 0xffffffff; for (const b of body) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const crc = Buffer.alloc(4); crc.writeUInt32BE((c ^ 0xffffffff) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * (width * 3 + 1) + 1 + x * 3);
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

function pictures() {
  out("\x1b[2J\x1b[H");
  const image = (tint) => png(120, 60, (x, y) => [(x * 2) & 255, (y * 4) & 255, tint]).toString("base64");
  out("kitty (red corner):\r\n");
  out(`\x1b_Ga=T,f=100,t=d,c=16,r=4;${image(40)}\x1b\\\r\n\r\n\r\n\r\n`);
  out("iterm2 (blue):\r\n");
  out(`\x1b]1337;File=inline=1;width=16;height=4;preserveAspectRatio=0:${image(220)}\x07\r\n`);
  out("sixel (stripes):\r\n");
  let sixel = "\x1bPq\"1;1;120;60#0;2;90;10;10#1;2;10;80;20#2;2;20;30;90";
  for (let band = 0; band < 10; band++) sixel += `#${band % 3}!120~-`;
  out(`${sixel}\x1b\\\r\n`);
  out("after pictures");
}

function password() {
  out("\x1b[2J\x1b[H$ sudo true\r\n");
  spawnSync("sh", ["-c", "printf '[sudo] password for user: '; stty -echo; sleep 600"], { stdio: "inherit" });
}

const scenes = { glyphs, screen, links, wrap, history, flood, redraw, pictures, password, async less() {
  spawnSync("less", ["-R", new URL("./less.txt", import.meta.url).pathname], { stdio: "inherit" });
} };
while (!existsSync(gate)) await sleep(20);
void readFileSync;
await scenes[scene]();
setInterval(() => {}, 60_000);
