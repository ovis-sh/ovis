import { expect, it } from "bun:test";
import type { BrowserInput, BrowserWord } from "../protocol/v1.ts";
import { type Beside, Browsers, type Deed, type Pages, type Room } from "./browser.ts";

const PAGE = { url: "https://example.com/", title: "Example", loading: false, back: false, forward: false, taken: false, driven: true };
const picture = (size = 10): Uint8Array => new Uint8Array(size);

/** The page beside `p`, whoever has it, and what the windows here had done with it. */
function host(first: Partial<Beside> | null = {}) {
  let now: Beside | null = first && { id: "one", held: false, page: PAGE, picture: null, ...first }, changed = (): void => {};
  const sizes: [string, Room | null][] = [], deeds: [string, Deed][] = [];
  const pages: Pages = {
    of: (pane) => pane === "p" ? now : null,
    listen: (hear) => { changed = hear; },
    size: (page, room) => void sizes.push([page, room]),
    does: async (pane, deed) => { deeds.push([pane, deed]); return deed.type === "open" ? "address" : undefined; },
  };
  return {
    browsers: new Browsers(pages), sizes, deeds,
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
  const { browsers, sizes } = host(), a = open(browsers, "a", { width: 700 });
  const b = open(browsers, "b", { width: 500 });
  expect(sizes.splice(0)).toEqual([["one", room(700)], ["one", room(500)]]);
  // to look, to be made larger and to have the mouse pass over it is no use of it
  a.says({ type: "seen", frames: 0 });
  a.says({ type: "there" });
  a.says({ type: "size", ...room(720) });
  a.says({ type: "pointer", do: "move", x: 0.5, y: 0.5, buttons: 0 });
  expect(sizes.splice(0).at(-1)).toEqual(["one", room(500)]);
  a.says({ type: "pointer", do: "down", x: 0.5, y: 0.5, buttons: 1 });
  expect(sizes.splice(0)).toEqual([["one", room(720)]]);
  a.says({ type: "size", ...room(730) });
  expect(sizes.splice(0)).toEqual([["one", room(730)]]);
  // the one before it has it again, and with the last one it goes
  a.wired.close(1000);
  expect(sizes.splice(0)).toEqual([["one", room(500)]]);
  b.wired.close(1000);
  expect(sizes.splice(0)).toEqual([["one", null]]);
});

it("gives it to another page of the pane too, and takes it from the one before", async () => {
  const { browsers, sizes, is } = host(null);
  open(browsers, "a");
  expect(sizes).toEqual([]);
  await is({ id: "one" });
  await is({ id: "two" });
  expect(sizes.splice(0)).toEqual([["one", room(700)], ["one", null], ["two", room(700)]]);
  await is(null);
  expect(sizes.splice(0)).toEqual([["two", null]]);
});

it("keeps the place of a window whose connection was lost, and tells it all anew when it is back", async () => {
  const { browsers, sizes, is } = host({ picture: picture(1) }), a = open(browsers, "a", { width: 700 });
  open(browsers, "b", { width: 500 });
  a.says({ type: "pointer", do: "down", x: 0, y: 0, buttons: 1 });
  sizes.length = 0;
  a.wired.close();
  expect(sizes).toEqual([]);
  await is({ picture: picture(2) });
  const back = open(browsers, "a", { width: 710 });
  expect(sizes.at(-1)).toEqual(["one", room(710)]);
  expect([back.words, back.pictures.map(({ length }) => length)]).toEqual([[{ type: "page", uses: true, page: PAGE }], [2]]);
  // nothing that still comes on a connection counts once another one has followed it
  const again = open(browsers, "a", { width: 720 });
  expect(back.closed).toEqual([1000]);
  back.says({ type: "size", ...room(100) });
  back.wired.close(1000);
  expect(sizes.at(-1)).toEqual(["one", room(720)]);
  again.says({ type: "there" });
  expect(again.words).toHaveLength(2);
});

it("does what a person says there, and tells the one who asked why it could not", async () => {
  const { browsers, deeds } = host(), one = open(browsers, "a"), other = open(browsers, "b");
  one.says({ type: "take" });
  one.says({ type: "open", url: "nowhere" });
  one.says({ type: "key", do: "down", key: "a", code: "KeyA", number: 65 });
  one.wired.message("not a word");
  one.wired.message(JSON.stringify({ type: "another word" }));
  one.wired.message(new Uint8Array([1]));
  // the answer comes a few turns later
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
  expect(deeds).toEqual([["p", { type: "take" }], ["p", { type: "open", url: "nowhere" }], ["p", { type: "key", do: "down", key: "a", code: "KeyA", number: 65 }]]);
  expect(one.words.slice(1)).toEqual([{ type: "failed", why: "address" }]);
  expect(other.words).toHaveLength(1);
});

it("lets a device that only watches hear of the page, with no picture of it, and not where it is while a person has it", async () => {
  const { browsers, sizes, deeds, is } = host({ picture: picture() });
  for (const [viewer, watching] of [["a", { may: false }], ["b", { watches: "1" }]] as const) {
    const { words, pictures, says } = open(browsers, viewer, watching);
    says({ type: "take" });
    says({ type: "size", ...room(100) });
    says({ type: "open", url: "https://example.com/" });
    await is({ held: true, page: { ...PAGE, taken: true }, picture: picture() });
    await is({ held: false, page: PAGE });
    const { url: _, title: __, ...rest } = PAGE;
    expect(words).toEqual([{ type: "page", uses: false, page: PAGE }, { type: "page", uses: false, page: { ...rest, taken: true } }, { type: "page", uses: false, page: PAGE }]);
    expect(pictures).toEqual([]);
  }
  expect([sizes, deeds]).toEqual([[], []]);
});

it("is left when the right to it ends", () => {
  const { browsers, sizes, deeds } = host();
  let end = (): void => {};
  const wired = browsers.connect("p", new URLSearchParams({ viewer: "a", width: "700", height: "800", sharpness: "1" }), true, (ends) => { end = ends; return () => {}; })!;
  wired.bind({ send: () => {}, close: () => {} });
  end();
  wired.message(JSON.stringify({ type: "take" }));
  expect([sizes.at(-1), deeds]).toEqual([["one", null], []]);
});

it("lets nobody in who does not say who looks and with what room", () => {
  const { browsers } = host(), asks = (query: Record<string, string>) => browsers.connect("p", new URLSearchParams(query), true) !== null, all = { viewer: "a", width: "700", height: "800", sharpness: "1.25" };
  expect([asks(all), asks({ width: "700", height: "800", sharpness: "1" }), asks({ ...all, width: "0" }), asks({ ...all, height: "99999" }), asks({ ...all, sharpness: "0" }), asks({ ...all, width: "7.5" })]).toEqual([true, false, false, false, false, false]);
});
