import { expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserInput, BrowserWord, Piece } from "../protocol/v1.ts";
import { type Beside, Browsers, type Deed, type Pages, type Room } from "./browser.ts";
import { createNext, type Host } from "./index.ts";
import type { Runtime } from "./runtime.ts";
import type { Handed } from "./upload.ts";

const PAGE = { url: "https://example.com/", title: "Example", loading: false, back: false, forward: false, taken: false, driven: true };
const picture = (size = 10): Uint8Array => new Uint8Array(size);
/** An answer comes a few turns later. */
const answered = async (): Promise<void> => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };

/** The page beside `p`, which another window still knows as `before`, whoever has it, and what the windows here had done with it. */
function host(first: Partial<Beside> | null = {}) {
  let now: Beside | null = first && { id: "one", held: false, page: PAGE, picture: null, ...first }, changed = (): void => {}, waiting: (() => void)[] | undefined;
  const sizes: [string, Room | null][] = [], deeds: [string, Deed][] = [], within: (string | undefined)[] = [], taken = (): Promise<void> | undefined => waiting && new Promise((done) => { waiting!.push(done); });
  const files = { has: true, given: [] as [string, string, readonly string[]][], gone: [] as string[], over: (): void => {} };
  const pages: Pages = {
    of: (pane) => pane === "p" || pane === "before" ? now : null,
    listen: (hear) => { changed = hear; },
    size: async (page, room) => { sizes.push([page, room]); await taken(); },
    does: async (pane, deed, where) => { deeds.push([pane, deed]); within.push(where); await taken(); return deed.type === "open" ? { type: "failed", why: "address" } : deed.type === "copy" ? { type: "copied", n: deed.n, text: "marked" } : undefined; },
    gives: async (pane, file, paths, over) => { files.given.push([pane, file, paths]); files.over = over; return files.has; },
    left: () => [],
  };
  const hands = async (pane: string, path: string): Promise<Handed> => { if (path.includes("secret")) throw new Error("Nobody is given that"); return { path: `${pane}:${path}`, gone: () => { files.gone.push(path); } }; };
  return {
    browsers: new Browsers(pages, hands), sizes, deeds, /** The window that each of those was named with. */ within,
    /** The files that the page was given, whether it `has` them, and those that are not needed any more: it is told so of all of the last ones with `over`. */ files,
    /** Its browser takes nothing any more, but for so many as it `takes` then, the oldest first. */
    stops: (): void => { waiting = []; },
    takes: async (count = Infinity): Promise<void> => { for (const done of waiting!.splice(0, count)) done(); await answered(); },
    /** The page is another one now, and whoever listens has heard of it. */
    is: async (next: Partial<Beside> | null): Promise<void> => { now = next && { id: "one", held: false, page: PAGE, picture: null, ...now, ...next }; changed(); await Promise.resolve(); },
  };
}

/** A window that shows it. */
function open(browsers: Browsers, viewer: string, { width = 700, height = 800, sharpness = 2, ...more }: Partial<Room> & { watches?: "1"; may?: boolean; pane?: string } = {}) {
  const words: BrowserWord[] = [], pictures: Uint8Array[] = [], closed: (number | undefined)[] = [];
  const { may = true, pane = "p", ...asked } = more, query = new URLSearchParams({ viewer, width: `${width}`, height: `${height}`, sharpness: `${sharpness}`, ...asked });
  const wired = browsers.connect(pane, query, may);
  if (!wired) throw new Error("It was not let in");
  wired.bind({ send: (message) => void (typeof message === "string" ? words.push(JSON.parse(message) as BrowserWord) : pictures.push(message)), close: (code) => { closed.push(code); } });
  return { words, pictures, closed, wired, says: (word: BrowserInput) => wired.message(JSON.stringify(word)) };
}
const room = (width: number, height = 800, sharpness = 2): Room => ({ width, height, sharpness });
const moves = (x: number, buttons = 0) => ({ type: "pointer", do: "move", x, y: 0, buttons }) as const, turns = (down: number) => ({ type: "wheel", x: 0, y: 0, across: 1, down }) as const;
const presses = (what: "down" | "up") => ({ type: "pointer", do: what, x: 0.5, y: 0.5, buttons: what === "down" ? 1 : 0, clicks: 1 }) as const, writes = (text: string) => ({ type: "text", text }) as const;
/** What was done there, in short: where the mouse was, how far the wheel went, and the words themselves. */
const brief = (deeds: [string, Deed][]) => deeds.map(([, deed]) => deed.type === "pointer" ? `${deed.do} ${deed.x}` : deed.type === "wheel" ? `wheel ${deed.across} ${deed.down}` : deed.type === "text" ? deed.text : deed.type);

it("tells what the page is now, at first and whenever it is another one, and that there is none", async () => {
  const { browsers, is } = host(null), one = open(browsers, "a");
  expect(one.words).toEqual([{ type: "page", uses: true, page: null }]);
  await is({});
  await is({});
  await is({ page: { ...PAGE, loading: true } });
  await is(null);
  expect(one.words.slice(1)).toEqual([{ type: "page", uses: true, page: PAGE }, { type: "page", uses: true, page: { ...PAGE, loading: true } }, { type: "page", uses: true, page: null }]);
  expect(open(browsers, "b", { pane: "another" }).words).toEqual([{ type: "page", uses: true, page: null }]);
});

it("sends whoever reads slowly the newest picture, and never more than two that are not shown yet", async () => {
  const { browsers, is } = host({ picture: picture(1) }), one = open(browsers, "a"), sizes = () => one.pictures.map(({ length }) => length);
  for (const size of [2, 3, 4, 5]) await is({ picture: picture(size) });
  expect(sizes()).toEqual([1, 2]);
  one.says({ type: "seen", frames: 1 });
  expect(sizes()).toEqual([1, 2, 5]);
  // it can not have shown more than came, and says nothing new
  one.says({ type: "seen", frames: 9 });
  one.says({ type: "seen", frames: 1 });
  await is({ picture: picture(6) });
  expect(sizes()).toEqual([1, 2, 5]);
  one.says({ type: "seen", frames: 3 });
  expect(sizes()).toEqual([1, 2, 5, 6]);
  // one that is there already does not come again
  one.says({ type: "seen", frames: 4 });
  await is({ page: { ...PAGE, title: "Another" } });
  expect(sizes()).toEqual([1, 2, 5, 6]);
});

it("has no large picture wait behind another one, for which the host would close the connection", async () => {
  const { browsers, is } = host({ picture: picture(400_000) }), one = open(browsers, "a");
  await is({ picture: picture(300_000) });
  expect(one.pictures).toHaveLength(1);
  one.says({ type: "seen", frames: 1 });
  // however large it is, one alone goes
  await is({ picture: picture(900_000) });
  one.says({ type: "seen", frames: 2 });
  expect(one.pictures.map(({ length }) => length)).toEqual([400_000, 300_000, 900_000]);
});

it("gives the page the room of the window that was opened or used last", async () => {
  const { browsers, sizes, is } = host(), sized = async () => { await answered(); return sizes.splice(0); }, a = open(browsers, "a", { width: 700 });
  // one that knows its pane by another name shows the same page
  const b = open(browsers, "b", { width: 500, pane: "before" });
  expect(await sized()).toEqual([["one", room(700)], ["one", room(500)]]);
  // to look, to be made larger and to have the mouse pass over it is no use of it, and nor is what the page does
  a.says({ type: "seen", frames: 0 });
  a.says({ type: "there" });
  a.says({ type: "size", ...room(720) });
  a.says({ type: "pointer", do: "move", x: 0.5, y: 0.5, buttons: 0 });
  await is({ page: { ...PAGE, title: "Another" } });
  expect(await sized()).toEqual([]);
  a.says({ type: "pointer", do: "down", x: 0.5, y: 0.5, buttons: 1 });
  expect(await sized()).toEqual([["one", room(720)]]);
  a.says({ type: "size", ...room(730) });
  expect(await sized()).toEqual([["one", room(730)]]);
  // the one before it has it again, and with the last one it goes
  a.wired.close(1000);
  expect(await sized()).toEqual([["one", room(500)]]);
  b.wired.close(1000);
  expect(await sized()).toEqual([["one", null]]);
});

it("gives it to another page of the pane too, and takes it from the one before", async () => {
  const { browsers, sizes, is } = host(null), sized = async () => { await answered(); return sizes.splice(0); };
  open(browsers, "a");
  expect(await sized()).toEqual([]);
  await is({ id: "one" });
  expect(await sized()).toEqual([["one", room(700)]]);
  await is({ id: "two" });
  expect(await sized()).toEqual([["one", null], ["two", room(700)]]);
  await is(null);
  expect(await sized()).toEqual([["two", null]]);
});

it("keeps the place of a window whose connection was lost, and tells it all anew when it is back", async () => {
  const { browsers, sizes, is } = host({ picture: picture(1) }), a = open(browsers, "a", { width: 700 });
  open(browsers, "b", { width: 500 });
  a.says({ type: "pointer", do: "down", x: 0, y: 0, buttons: 1 });
  await answered();
  sizes.length = 0;
  a.wired.close();
  await answered();
  expect(sizes).toEqual([]);
  await is({ picture: picture(2) });
  const back = open(browsers, "a", { width: 710 });
  await answered();
  expect(sizes).toEqual([["one", room(710)]]);
  expect([back.words, back.pictures.map(({ length }) => length)]).toEqual([[{ type: "page", uses: true, page: PAGE }], [2]]);
  // nothing that still comes on a connection counts once another one has followed it
  const again = open(browsers, "a", { width: 720 });
  expect(back.closed).toEqual([1000]);
  back.says({ type: "size", ...room(100) });
  back.wired.close(1000);
  await answered();
  expect(sizes.at(-1)).toEqual(["one", room(720)]);
  again.says({ type: "there" });
  expect(again.words).toHaveLength(2);
});

it("does what a person says there, and tells the one who asked why it could not", async () => {
  const { browsers, deeds } = host(), one = open(browsers, "a"), other = open(browsers, "b");
  one.says({ type: "take" });
  one.says({ type: "open", url: "nowhere" });
  one.says({ type: "key", do: "down", key: "a", code: "KeyA", number: 65 });
  other.says({ type: "copy", n: 7 });
  one.wired.message("not a word");
  one.wired.message(JSON.stringify({ type: "another word" }));
  one.wired.message(new Uint8Array([1]));
  await answered();
  expect(deeds).toEqual([["p", { type: "take" }], ["p", { type: "open", url: "nowhere" }], ["p", { type: "key", do: "down", key: "a", code: "KeyA", number: 65 }], ["p", { type: "copy", n: 7 }]]);
  expect([one.words.slice(1), other.words.slice(1)]).toEqual([[{ type: "failed", why: "address" }], [{ type: "copied", n: 7, text: "marked" }]]);
});

it("gives the page all of the files that somebody picked for it, or none, and says so to them alone", async () => {
  const { browsers, files } = host(), one = open(browsers, "a"), other = open(browsers, "b"), gives = async (...paths: string[]): Promise<void> => { one.says({ type: "files", file: "3", files: paths }); await answered(); };
  await gives("a.pdf", "/b.pdf");
  expect([files.given.splice(0), files.gone, one.words.length]).toEqual([[["p", "3", ["p:a.pdf", "p:/b.pdf"]]], [], 1]);
  files.over();
  expect(files.gone.splice(0)).toEqual(["a.pdf", "/b.pdf"]);
  // one of them cannot be had, and then the page does not take them
  await gives("a.pdf", "secret", "c.pdf");
  expect([files.given, files.gone.splice(0)]).toEqual([[], ["a.pdf"]]);
  files.has = false;
  await gives("a.pdf");
  expect([files.given.splice(0).length, files.gone]).toEqual([1, ["a.pdf"]]);
  // it has none all the same where that was all that they wanted
  await gives();
  expect(files.given).toEqual([["p", "3", []]]);
  expect([one.words.slice(1), other.words.length]).toEqual([Array(2).fill({ type: "failed", why: "file" }), 1]);
});

it("gives a page a file of somebody's own device, sent as one for a message is, and one of the folder of its pane, but no key", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "page-files-"))), shop = join(root, "shop"), state = join(root, "ovis"), until = async (is: () => boolean): Promise<void> => { while (!is()) await Bun.sleep(5); };
  try {
    for (const folder of [shop, state]) mkdirSync(folder);
    for (const name of ["cv.pdf", ".env"]) writeFileSync(join(shop, name), name);
    const given: (readonly string[])[] = [], words: BrowserWord[] = [], over: (() => void)[] = [];
    const pages: Pages = { of: () => ({ id: "one", held: true, page: PAGE, picture: null }), listen: () => {}, size: async () => {}, does: async () => undefined, left: () => [], gives: async (_, __, paths, gone) => { given.push(paths); over.push(gone); return true; } };
    const runtime = { kind: "herdr", running: async (pane: string) => { if (pane !== "p") throw new Error("It is gone"); return { folder: shop }; } } as unknown as Runtime, host = { usage: () => false, hidden: () => null, order: () => [], kept: [], others: () => [], muted: () => false, finish: () => undefined, pages } as unknown as Host;
    const next = createNext(runtime, state, host), sends = async (from: typeof next, at: number, text: string) => { const answer = (await from.fetch(new Request(`http://pc/v1/panes/p/browser/pieces?${new URLSearchParams({ name: "이력서.pdf", of: "of-one-file", by: "w", size: "6", at: `${at}` })}`, { method: "POST", body: text })))!; return answer.ok ? await answer.json() as Piece : answer.status; };
    const says = async (pane: string, ...files: string[]): Promise<void> => {
      const wired = next.socket(new URL(`http://pc/v1/panes/${pane}/browser?viewer=a&width=700&height=800&sharpness=1`), true)!, before = given.length + words.length;
      wired.bind({ send: (message) => { const word = JSON.parse(String(message)) as BrowserWord; if (word.type === "failed") words.push(word); }, close: () => {} });
      wired.message(JSON.stringify({ type: "files", file: "3", files } satisfies BrowserInput));
      await until(() => given.length + words.length > before);
      wired.close();
    };
    expect(await sends(next, 0, "one")).toEqual({ there: 3 });
    const { path = "" } = await sends(next, 3, "two") as Piece;
    expect([path.startsWith(state), path.endsWith("이력서.pdf"), readFileSync(path, "utf8")]).toEqual([true, true, "onetwo"]);
    await says("p", path, "cv.pdf");
    expect(given.splice(0)).toEqual([[path, join(shop, "cv.pdf")]]);
    // nobody has it a second time, nor by its path what Ovis keeps there
    await says("p", path);
    await says("p", ".env");
    expect([given, words.splice(0)]).toEqual([[], Array(2).fill({ type: "failed", why: "file" })]);
    over[0]!();
    await until(() => !existsSync(path));
    expect(existsSync(join(shop, "cv.pdf"))).toBe(true);
    // a page may be there after its terminal: a whole path is one all the same
    await says("gone", join(shop, "cv.pdf"));
    await says("gone", "cv.pdf");
    expect([given, words.length]).toEqual([[[join(shop, "cv.pdf")]], 1]);
    // a PC that shows no pages takes no files for them
    expect(await sends(createNext(runtime, state, { ...host, pages: undefined } as unknown as Host), 0, "one")).toBe(404);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("has nothing that somebody pressed or wrote go to a window that came in front of what they see, or behind it", async () => {
  const { browsers, deeds, is } = host({ picture: picture(1), front: "page", drawnIn: "page" }), one = open(browsers, "a"), typed = { type: "key", do: "down", key: "a", code: "KeyA", number: 65 } as const;
  // they may still see one of before, as after a connection that was lost for long
  for (const word of [writes("nothing is shown yet"), presses("down")] as const) one.says(word);
  one.says({ type: "seen", frames: 1 });
  one.says(presses("down"));
  await is({ front: "window" });
  // a button that is down comes up; the one that is not pressed there does not
  for (const word of [presses("up"), presses("down"), presses("up"), writes("secret"), { type: "composing", text: "s" }, typed] as const) one.says(word);
  // where they point and where they go is what they see next
  for (const word of [moves(0.2), { type: "reload" }] as const) one.says(word);
  expect(brief(deeds.splice(0))).toEqual(["down 0.5", "up 0.5", "move 0.2", "reload"]);
  await is({ picture: picture(2), drawnIn: "window" });
  one.says(writes("it came, and is not shown yet"));
  one.says({ type: "seen", frames: 2 });
  one.says(writes("Kim"));
  one.wired.close();
  // what they see is the same after a connection that was lost
  const again = open(browsers, "a");
  await is({ front: "page" });
  again.says(typed);
  await is({ picture: picture(3), drawnIn: "page" });
  again.says({ type: "seen", frames: 2 });
  again.says(writes("back"));
  expect(brief(deeds)).toEqual(["Kim", "back"]);
});

it("takes no window for seen whose first picture could not be shown", async () => {
  const { browsers, deeds, is } = host({ picture: picture(1), front: "page", drawnIn: "page" }), one = open(browsers, "a");
  one.says({ type: "seen", frames: 1 });
  await is({ picture: picture(2), front: "window", drawnIn: "window" });
  one.says({ type: "seen", frames: 2, missed: true });
  one.says(writes("they see the page still"));
  // the next one comes all the same
  await is({ picture: picture(3) });
  one.says({ type: "seen", frames: 3 });
  one.says(writes("Kim"));
  expect([one.pictures.map(({ length }) => length), brief(deeds)]).toEqual([[1, 2, 3], ["Kim"]]);
});

it("has a button come up where it went down, whoever else has pressed the same one in another window since", async () => {
  const { browsers, deeds, within, is } = host({ picture: picture(1), front: "page", drawnIn: "page" }), one = open(browsers, "a"), other = open(browsers, "b");
  one.says({ type: "seen", frames: 1 });
  one.says(presses("down"));
  await is({ picture: picture(2), front: "window", drawnIn: "window" });
  other.says({ type: "seen", frames: 2 });
  // two buttons are down in it: the mouse is where the last one went down
  for (const word of [presses("down"), { ...presses("down"), button: 2, buttons: 3 }, moves(0.6, 3)] as const) other.says(word);
  await answered();
  one.says(moves(0.7, 1));
  await answered();
  one.says(presses("up"));
  other.says(presses("up"));
  // and as its window goes
  other.wired.close();
  expect([brief(deeds), within]).toEqual([["down 0.5", "down 0.5", "down 0.5", "move 0.6", "move 0.7", "up 0.5", "up 0.5", "up -1"], [undefined, undefined, undefined, "window", "page", "page", "window", "window"]]);
});

it("says that what is in front has drawn nothing yet, and sends the picture of before once more when that is there again", async () => {
  const before = picture(3), { browsers, is } = host({ picture: before }), one = open(browsers, "a"), watches = open(browsers, "b", { may: false }), window = { ...PAGE, window: "login" };
  await is({ picture: null, page: { ...window, blank: true } });
  await is({ picture: before, page: PAGE });
  expect([one.words.map((word) => word.type === "page" && word.page), one.pictures]).toEqual([[PAGE, { ...window, blank: true }, PAGE], [before, before]]);
  // whoever sees none hears nothing of that
  expect(watches.words.map((word) => word.type === "page" && word.page)).toEqual([PAGE, window, PAGE]);
});

it("lets a device that only watches hear of the page, with no picture of it, and not where it is while a person has it", async () => {
  const { browsers, sizes, deeds, files, is } = host({ picture: picture() });
  for (const [viewer, watching] of [["a", { may: false }], ["b", { watches: "1" }]] as const) {
    const { words, pictures, says } = open(browsers, viewer, watching);
    says({ type: "take" });
    says({ type: "size", ...room(100) });
    says({ type: "open", url: "https://example.com/" });
    says({ type: "files", file: "9", files: ["a.pdf"] });
    await is({ held: true, page: { ...PAGE, taken: true, shape: "pointer", dialog: { id: "7", kind: "alert", from: "example.com", says: "Your balance is 30" }, pick: { id: "8", kind: "list", x: 0, y: 0, width: 0.1, height: 0.1, value: "0", options: [{ label: "Main account" }] }, file: { id: "9", from: "example.com", takes: ".pdf" } }, picture: picture() });
    // the last picture is still of where the person was
    await is({ held: false, page: { ...PAGE, pictured: "https://example.com/of-the-person" } });
    const { url: _, title: __, ...rest } = PAGE;
    expect(words).toEqual([{ type: "page", uses: false, page: PAGE }, { type: "page", uses: false, page: { ...rest, taken: true } }, { type: "page", uses: false, page: PAGE }]);
    expect(pictures).toEqual([]);
  }
  expect([sizes, deeds, files.given]).toEqual([[], [], []]);
});

it("is left when the right to it ends", async () => {
  const { browsers, sizes, deeds } = host();
  let end = (): void => {};
  const wired = browsers.connect("p", new URLSearchParams({ viewer: "a", width: "700", height: "800", sharpness: "1" }), true, (ends) => { end = ends; return () => {}; })!;
  wired.bind({ send: () => {}, close: () => {} });
  end();
  wired.message(JSON.stringify({ type: "take" }));
  await answered();
  expect([sizes.at(-1), deeds]).toEqual([["one", null], []]);
});

it("has the moves, the turns of the wheel and the sizes that wait for the page's browser be one, and no other word", async () => {
  const { browsers, sizes, deeds, stops, takes } = host(), one = open(browsers, "a"), other = open(browsers, "b");
  await answered();
  sizes.length = 0;
  stops();
  for (const width of [710, 720, 730]) other.says({ type: "size", ...room(width) });
  for (const x of [0.1, 0.2, 0.3]) one.says(moves(x));
  for (const down of [10, -3, 5]) other.says(turns(down));
  expect([brief(deeds), sizes]).toEqual([["move 0.1"], [["one", room(710)]]]);
  // what is pressed or written goes at once, and after them
  other.says(presses("down"));
  for (const text of ["a", "b"]) other.says(writes(text));
  expect(brief(deeds.splice(0))).toEqual(["move 0.1", "move 0.3", "wheel 3 12", "down 0.5", "a", "b"]);
  for (const x of [0.4, 0.5]) other.says(moves(x, 1));
  expect(deeds).toEqual([]);
  await takes();
  expect([brief(deeds), sizes]).toEqual([["move 0.5"], [["one", room(710)], ["one", room(730)]]]);
});

it("has a move wait only so long for one that the page's browser does not take", async () => {
  const { browsers, deeds, stops } = host(), one = open(browsers, "a"), from = performance.now();
  stops();
  one.says(moves(0.1));
  one.says(moves(0.2));
  for (let tries = 0; tries < 300 && deeds.length < 2; tries++) await Bun.sleep(10);
  expect(brief(deeds)).toEqual(["move 0.1", "move 0.2"]);
  // a clock that counts whole milliseconds may show one less
  expect(performance.now() - from).toBeGreaterThanOrEqual(498);
});

it("has the answer to a dialog wait for nothing, as the page stands still until it comes", async () => {
  const { browsers, deeds, stops } = host({ picture: picture() }), one = open(browsers, "a"), answer = { type: "answer", dialog: "7", accept: true, text: "" } as const;
  one.says({ type: "seen", frames: 1 });
  stops();
  for (let n = 0; n < 2_001; n++) one.says(writes("a"));
  one.says(answer);
  await answered();
  expect([one.words.at(-1), deeds.length, deeds.at(-1)]).toEqual([{ type: "failed", why: "stuck" }, 2_001, ["p", answer]]);
});

it("takes no more than so many words for a page whose browser takes none, from all who use it together, says so, and goes on once half of them are done", async () => {
  const { browsers, deeds, stops, takes } = host(), one = open(browsers, "a"), other = open(browsers, "b");
  one.says(presses("down"));
  await answered();
  stops();
  for (let n = 0; n < 2_000; n++) (n % 2 ? one : other).says(writes("a"));
  expect([deeds.length, one.words.length, other.words.length]).toEqual([2_001, 1, 1]);
  other.says(writes("too much"));
  other.says({ type: "key", do: "down", key: "a", code: "KeyA", number: 65 });
  expect([deeds.length, one.words.length, other.words.splice(1)]).toEqual([2_001, 1, [{ type: "failed", why: "stuck" }, { type: "failed", why: "stuck" }]]);
  // where it is sent and who has it waits for none of that, and a button that is down comes up
  one.says(presses("up"));
  one.says({ type: "reload" });
  for (const type of ["give", "take"] as const) other.says({ type });
  expect(brief(deeds.splice(0).slice(2_001))).toEqual(["up 0.5", "reload", "give", "take"]);
  await takes(990);
  other.says(writes("not yet"));
  await takes(20);
  other.says(writes("again"));
  expect([brief(deeds), other.words.splice(1)]).toEqual([["again"], [{ type: "failed", why: "stuck" }]]);
});

it("takes no more letters than so many either, however few words they are", async () => {
  const { browsers, deeds, stops, takes } = host(), one = open(browsers, "a"), long = writes("a".repeat(100_000));
  stops();
  for (let n = 0; n < 12; n++) one.says(long);
  one.says({ type: "open", url: "https://example.com/" });
  expect([deeds.length, one.words.splice(1).length]).toEqual([10, 3]);
  await takes();
  one.says(long);
  expect([deeds.length, one.words.slice(1)]).toEqual([11, [{ type: "failed", why: "address" }]]);
});

it("lets go of a button that a window held down as it went, and presses nothing by that", async () => {
  const gone = { type: "pointer", do: "up", x: -1, y: -1, button: 0, buttons: 0, clicks: 0 }, does = (deeds: [string, Deed][]) => deeds.splice(0).map(([, deed]) => deed);
  for (const goes of ["is lost", "leaves", "is followed by another one", "sees the page given back"] as const) {
    const { browsers, deeds, stops } = host(), one = open(browsers, "a"), other = open(browsers, "b");
    stops();
    one.says(presses("down"));
    one.says(moves(0.6, 1));
    one.says(moves(0.7, 1));
    if (goes === "is lost") one.wired.close();
    else if (goes === "leaves") one.wired.close(1000);
    else if (goes === "sees the page given back") other.says({ type: "give" });
    else open(browsers, "a");
    // after the last place where the mouse was
    expect(does(deeds).slice(2), goes).toMatchObject([{ do: "move", x: 0.7 }, gone, ...goes === "sees the page given back" ? [{ type: "give" }] : []]);
    // and once is enough
    one.wired.close(1000);
    expect(does(deeds), goes).toEqual([]);
  }
  const { browsers, deeds } = host(), one = open(browsers, "a");
  one.says(presses("down"));
  one.says(presses("up"));
  one.wired.close();
  expect(brief(deeds)).toEqual(["down 0.5", "up 0.5"]);
});

it("lets nobody in who does not say who looks and with what room", () => {
  const { browsers } = host(), asks = (query: Record<string, string>) => browsers.connect("p", new URLSearchParams(query), true) !== null, all = { viewer: "a", width: "700", height: "800", sharpness: "1.25" };
  expect([asks(all), asks({ width: "700", height: "800", sharpness: "1" }), asks({ ...all, width: "0" }), asks({ ...all, height: "99999" }), asks({ ...all, sharpness: "0" }), asks({ ...all, width: "7.5" })]).toEqual([true, false, false, false, false, false]);
});
