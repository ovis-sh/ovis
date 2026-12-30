import { beforeEach, expect, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { type Entity, keyOf } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";

// it belongs to a browser: what it reads of one while it loads, and what it keeps there
const kept = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } } });
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), location: globalThis.location ?? new URL("http://localhost/next/"), innerWidth: 1280 });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { recent } = await import("./recent-folders.ts");
beforeEach(() => kept.clear());

/** `is`: what it is said to be here, by which the words of its path are chosen and nothing else goes. */
interface Folder { path: string; is: "project" | "passes" | "worktree" }
const as = (is: Folder["is"], ...paths: string[]): fc.Arbitrary<Folder> => fc.constantFrom(...paths.map((path) => ({ path, is })));
const PROJECT = as("project", "/home/me/shop", "/srv/one", "/srv/tmp/two", "/tmpfiles/three", "/home/me/.herdr", "/home/me/.herdr/worktreesmith", "/var/www", "/srv/trees/feature", "C:\\work\\app", "C:/work/app", "/home/me/AppData/notes", "/홈/가게");
const PASSES = as("passes", "/tmp", "/tmp/scratch", "/private/tmp/x", "/var/tmp/y", "/var/folders/ab/c1/T/z", "/private/var/folders/q", "C:\\Users\\me\\AppData\\Local\\Temp\\x", "C:/Users/me/AppData/Local/Temp", "/home/me/.herdr/worktrees/shop/worktree-brave-valley-7fc6", "/home/me/.herdr/worktrees", "C:\\Users\\me\\.herdr\\worktrees\\shop\\fix");
/** One that its repository says is a worktree, wherever that stands, and what lies in it. */
const LINKED = as("worktree", "/srv/trees/feat", "C:\\trees\\fix"), WITHIN = as("worktree", "/srv/trees/feat", "/srv/trees/feat/src", "C:/trees/fix", "C:\\trees\\fix\\src");
const ending: fc.Arbitrary<string> = fc.constantFrom("", "", "/", "//");
const open = fc.tuple(fc.oneof(PROJECT, PASSES, LINKED), ending), before = fc.tuple(fc.oneof({ weight: 2, arbitrary: PROJECT }, PASSES, WITHIN), ending);

/** A PC with a workspace in each of these. Where that is not told of one, its terminal says where it is. */
function working(folders: readonly (readonly [Folder, string])[], untold: readonly number[]): PcView {
  const entities: Entity[] = [{ kind: "pc", name: "box", runtime: "herdr", version: "1", problem: null, workspaces: folders.map((_, at) => `w${at}`) }];
  folders.forEach(([{ path, is }, end], at) => entities.push({ kind: "workspace", id: `w${at}`, name: `w${at}`, panes: [`p${at}`], tabs: [`t${at}`], ...untold.includes(at) ? {} : { folder: path + end }, repo: { id: "r", linked: is === "worktree" } }, { kind: "tab", id: `t${at}`, name: null, shape: { pane: `p${at}` }, alone: null }, { kind: "pane", id: `p${at}`, title: "sh", agent: null, status: "unknown", folder: path }));
  return { id: null, address: "", name: "box", connection: "live", brief: false, seen: 1, watch: false, entities: new Map(entities.map((one) => [keyOf(one), one])) };
}
const plain = (path: string): string => path.replaceAll("\\", "/").replace(/(.)\/+$/, "$1");

/** Folders with a workspace each, in which order somebody looked at some of them, the last one first, and of which its PC does not tell the folder. */
const work = fc.uniqueArray(open, { maxLength: 5, selector: ([{ path }]) => plain(path) }).chain((opened) => fc.record({ opened: fc.constant(opened), looks: fc.shuffledSubarray([...opened.keys()]), untold: fc.shuffledSubarray([...opened.keys()]) }));

test("The recent folders of new work are the projects that are open, the one looked at last first, and then those of before, each once: no worktree, and none that is there only for a while (#844, #8891)", () => {
  const project = (path: string): [Folder, string] => [{ path, is: "project" }, ""], passes = (path: string): [Folder, string] => [{ path, is: "passes" }, ""];
  fc.assert(fc.property(work, fc.array(before, { maxLength: 6 }), ({ opened, looks, untold }, begun) => {
    kept.set("ovis:next-viewed", JSON.stringify(looks.map((at) => `|p${at}`)));
    kept.set("ovis:recent-directories:local", JSON.stringify(begun.map(([{ path }, end]) => path + end)));
    const byLook = [...new Set([...looks, ...opened.keys()])].map((at) => opened[at]!);
    // what lies in a worktree is known for that only while it is open
    const trees = opened.filter(([{ is }], at) => is === "worktree" && !untold.includes(at)).map(([{ path }]) => plain(path)), isTree = (path: string): boolean => trees.some((tree) => plain(path) === tree || plain(path).startsWith(`${tree}/`));
    const wanted = [...byLook.filter(([{ is }]) => is === "project"), ...begun.filter(([{ path, is }]) => is !== "passes" && !isTree(path))].map(([{ path }]) => plain(path));
    expect(recent(working(opened, untold)).map(plain)).toEqual([...new Set(wanted)]);
  }), { examples: [
    [{ opened: [passes("/home/me/.herdr/worktrees/shop/worktree-brave-valley-7fc6"), passes("/tmp/scratch"), project("/home/me/shop")], looks: [0, 1, 2], untold: [] }, [project("/srv/one")]],
    [{ opened: [[{ path: "/srv/trees/feat", is: "worktree" }, ""], project("/home/me/shop")], looks: [], untold: [0] }, [project("/srv/one")]],
    // work was begun in both of them before, and the other one is where that was last
    [{ opened: [project("/home/me/shop"), project("/srv/one")], looks: [0, 1], untold: [] }, [project("/srv/one"), project("/home/me/shop")]],
  ] });
});
