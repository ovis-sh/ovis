import { afterAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  write("app/web/src/pay.ts", "app/api/src/pay.ts", "app/api/src/prepay.ts", "app/web/shots/first run.png", "app/web/shots/결과.png".normalize("NFD"));
  const folder = join(home, "app"), named = new Named([join(folder, "closed")]);
  writeFileSync(join(folder, ".gitignore"), "shots\n");
  write("app/closed/pay.ts");
  expect(Bun.spawnSync(["git", "-C", folder, "init", "-q"]).exitCode).toBe(0);
  expect(await Promise.all(["pay.ts", "src/pay.ts", "api/src/pay.ts", "ay.ts", "PAY.ts", "first run.png"].map((end) => named.ending(folder, end))))
    .toEqual([["api/src/pay.ts", "web/src/pay.ts"], ["api/src/pay.ts", "web/src/pay.ts"], ["api/src/pay.ts"], [], [], ["web/shots/first run.png"]]);
  expect(await named.ending(folder, "결과.png")).toEqual(["web/shots/결과.png".normalize("NFD")]);
  // behind @ only what is somebody's own is offered, as before
  expect(await named.find(folder, "first run")).toEqual([]);
});
