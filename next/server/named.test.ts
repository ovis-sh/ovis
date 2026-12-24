import { afterAll, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, promises, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Named } from "./named.ts";

// not under /tmp: it is a memory disk on the PCs where this runs
const home = mkdtempSync(join(homedir(), ".next-named-"));
afterAll(() => rmSync(home, { recursive: true }));
const write = (...names: string[]): void => { for (const name of names) { mkdirSync(dirname(join(home, name)), { recursive: true }); writeFileSync(join(home, name), ""); } };

it("finds the files somebody means, in a repository without what it ignores, and in any other folder too", async () => {
  write("shop/src/orders.ts", "shop/src/orders.test.ts", "shop/docs/how to order.md", "shop/node_modules/orders/index.js", "shop/.gitignore", "shop/사과.txt".normalize("NFD"));
  writeFileSync(join(home, "shop/.gitignore"), "node_modules\n");
  const folder = join(home, "shop"), plain = new Named();
  // a plain folder leaves out what nobody wrote by hand
  expect(await plain.find(folder, "orders")).toEqual(["src/orders.ts", "src/orders.test.ts"]);
  expect(Bun.spawnSync(["git", "-C", folder, "init", "-q"]).exitCode).toBe(0);
  const named = new Named();
  expect(await named.find(folder, "ORDERS.ts")).toEqual(["src/orders.ts", "src/orders.test.ts"]);
  // one that Git still knows and nobody has any more
  expect(Bun.spawnSync(["git", "-C", folder, "add", "src"]).exitCode).toBe(0);
  rmSync(join(folder, "src/orders.test.ts"));
  expect(await new Named().find(folder, "orders")).toEqual(["src/orders.ts"]);
  write("shop/src/orders.test.ts");
  expect(await named.find(folder, "srcord")).toEqual(["src/orders.ts", "src/orders.test.ts"]);
  expect((await named.find(folder, "사과")).map((name) => name.normalize("NFC"))).toEqual(["사과.txt"]);
  // another repository inside is no file, and what is closed is not told
  expect(Bun.spawnSync(["git", "init", "-q", join(folder, "nested")]).exitCode).toBe(0);
  expect(await new Named([join(folder, "docs")]).find(folder, "e")).not.toContainEqual(expect.stringMatching(/^(?:nested|docs)/));
  write("shop/..config/keys.txt");
  expect(await new Named([join(folder, "..config")]).find(folder, "keys")).toEqual([]);
  expect(await named.find(folder, "")).toEqual([]);
  expect(await named.find(folder, "nothing like it")).toEqual([]);
  expect(await named.find(join(home, "gone"), "a")).toEqual([]);
  // of a folder that Git ignores, what is in it
  expect(await named.find(join(folder, "node_modules"), "index")).toEqual(["orders/index.js"]);
  expect([await named.find(folder, "ignore"), await named.find(folder, "ignore", { plain: true }), await named.find(folder, "orders", { most: 1 })]).toEqual([[".gitignore"], [], ["src/orders.ts"]]);
  // where keys are nobody looks, and a new file is found once the old list is forgotten
  write(".ssh/id_rsa", "shop/next.md");
  expect([await plain.find(home, "id_rsa"), await named.find(folder, "next.md")]).toEqual([[], []]);
  named.forget();
  expect(await named.find(folder, "next.md")).toEqual(["next.md"]);
});

it("finds a file by the end of its path, whole names only, also one that Git ignores and one a Mac has named", async () => {
  write("app/web/src/pay.ts", "app/api/src/pay.ts", "app/api/src/prepay.ts", "app/web/shots/first run.png", "app/web/shots/결과.png".normalize("NFD"), "app/closed/pay.ts");
  const folder = join(home, "app"), named = new Named([join(folder, "closed")]), files = async (end: string): Promise<string[]> => (await named.ending(folder, end)).files;
  writeFileSync(join(folder, ".gitignore"), "shots\n.trees\n");
  expect(Bun.spawnSync(["git", "-C", folder, "init", "-q"]).exitCode).toBe(0);
  // packages, what hidden folders have, and a second worktree: only where nobody else has the name
  write("app/node_modules/x/src/pay.ts", "app/node_modules/x/index.js", "app/.trees/one/src/pay.ts", "app/.trees/one/only.ts", "app/second/src/pay.ts", "app/second/other.ts");
  writeFileSync(join(folder, "second/.git"), "gitdir: elsewhere");
  expect(await Promise.all(["pay.ts", "src/pay.ts", "api/src/pay.ts", "ay.ts", "PAY.ts", "first run.png", "only.ts", "index.js", "other.ts"].map(files)))
    .toEqual([["api/src/pay.ts", "web/src/pay.ts"], ["api/src/pay.ts", "web/src/pay.ts"], ["api/src/pay.ts"], [], [], ["web/shots/first run.png"], [".trees/one/only.ts"], ["node_modules/x/index.js"], []]);
  expect(await files("결과.png")).toEqual(["web/shots/결과.png".normalize("NFD")]);
  // behind @ only what is somebody's own is offered, as before
  expect(await named.find(folder, "first run")).toEqual([]);
  // one made a moment ago is found though there is a list from before, once that is no longer quite new
  write("app/web/shots/second.png");
  expect(await files("second.png")).toEqual([]);
  await Bun.sleep(1_100);
  expect(await files("second.png")).toEqual(["web/shots/second.png"]);
});

it("says where it looked through a part only, and waits for no disk that hangs", async () => {
  const folder = join(home, "deep");
  write("deep/a/b.md", "deep/1/2/3/4/5/6/7/8/9/b.md");
  expect(await new Named().ending(folder, "b.md")).toEqual({ files: ["a/b.md"], more: true });
  const whole = promises.readdir, read = spyOn(promises, "readdir"), stuck = join(home, "slow", "z-stuck/");
  read.mockImplementation(((path: string, how: object) => path === stuck ? new Promise(() => {}) : (whole as (path: string, how: object) => unknown)(path, how)) as typeof promises.readdir);
  write("slow/a.md", "slow/z-stuck/b.md");
  try {
    for (let n = 0; n < 2; n++) expect(await new Named().ending(join(home, "slow"), "a.md")).toEqual({ files: ["a.md"], more: true });
    // nor does each who asks hold up a thread of its own there
    expect(read.mock.calls.filter(([path]) => path === stuck)).toHaveLength(1);
  } finally { read.mockRestore(); }
}, 20_000);
