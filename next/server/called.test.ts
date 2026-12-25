import { expect, it } from "bun:test";
import type { Pane } from "../protocol/v1.ts";
import { Called } from "./called.ts";

const pane = (id: string): Pane => ({ kind: "pane", id, agent: { id: "claude", name: "Claude Code" }, status: "idle", title: "shop", folder: "/shop" });

it("calls agents of one folder that have no name by what their conversations are called, and asks once for each turn", async () => {
  const titles: Record<string, string | null> = { a: "Fix the login", b: null, c: `Look at ${"every file ".repeat(20)}` }, asked: string[] = [];
  const called = new Called({ called: async (id) => { asked.push(id); return titles[id]!; } });
  const now = async (mark = "1", bare = ["a", "b", "c"], terminal = "t"): Promise<string[]> => {
    const given = called.of(["a", "b", "c", "d"].map(pane), new Map(bare.map((id) => [id, terminal])), new Map(bare.map((id) => [id, mark])));
    await Bun.sleep(0);
    return given.map(({ title }) => title);
  };
  expect(await now()).toEqual(["shop", "shop", "shop", "shop"]);
  const [first, second, third] = await now();
  expect([first, second]).toEqual(["Fix the login", "shop"]);
  expect(third).toMatch(/^Look at (?:every file )+every…$/);
  expect(third!.length).toBeLessThan(82);
  expect(asked).toEqual(["a", "b", "c"]);
  // the next conversation there. Until it is read the pane is called as before
  titles["a"] = "Fix the cart";
  expect((await now("2"))[0]).toBe("Fix the login");
  expect((await now("2"))[0]).toBe("Fix the cart");
  // it has a name by now, and none again in another terminal
  expect((await now("2", ["b"]))[0]).toBe("shop");
  titles["a"] = null;
  await now("3", ["a"], "u");
  expect((await now("3", ["a"], "u"))[0]).toBe("shop");
});
