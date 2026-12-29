import { afterEach, expect, test } from "bun:test";
import { networks, whereIs } from "./near.ts";

const globals = globalThis as Record<string, unknown>, before = globals["chrome"];
afterEach(() => { globals["chrome"] = before; });

/** A network in which each address answers from somewhere, as Chrome sees that: it goes only to where it is asked to go. */
const network = (from: Record<string, "local" | "loopback" | "public">) => {
  const asked: string[] = [];
  return { asked, fetches: async ({ origin }: URL, how: RequestInit): Promise<unknown> => {
    const { targetAddressSpace: space, credentials, mode } = how as { targetAddressSpace: string; credentials: string; mode: string };
    asked.push(`${credentials} ${mode}`);
    if (from[origin] !== space) throw new TypeError("Failed to fetch");
    return undefined;
  } };
};

test("an Ovis is near where it answers from a network of theirs, however it is called there", async () => {
  const near = ["http://localhost:7317", "http://127.0.0.1:7317", "http://192.168.0.7:7317", "http://[fd00::7]:7317", "http://home-pc:7317", "http://home-pc.local", "http://pc.lan:7317", "http://pc.tail1.ts.net:7317", "https://pc.tail1.ts.net", "https://ovis.my-own-name.example"];
  const { asked, fetches } = network(Object.fromEntries(near.map((at) => [at, /localhost|127/.test(at) ? "loopback" : "local"])));
  for (const at of near) expect([at, await whereIs(`${at}/settings/browser#x`, fetches)]).toEqual([at, "near"]);
  // whoever is asked hears nothing of this person
  expect(new Set(asked)).toEqual(new Set(["omit no-cors"]));
});
test("one that answers from the internet is not, whatever its name is", async () => {
  const { fetches } = network({ "https://evil.example": "public", "https://pc.tail1.ts.net": "public", "http://home-pc.local": "public", "http://93.184.215.14": "public" });
  for (const at of ["https://evil.example", "https://pc.tail1.ts.net", "http://home-pc.local", "http://93.184.215.14"]) expect([at, await whereIs(at, fetches)]).toEqual([at, "public"]);
});
test("a name of the internet that leads here for now is none that is near: the next time it may lead elsewhere", async () => {
  const { fetches } = network({ "http://evil.example": "local", "http://evil.example:7317": "loopback" });
  for (const at of ["http://evil.example", "http://evil.example:7317"]) expect([at, await whereIs(at, fetches)]).toEqual([at, "public"]);
});
test("one that does not answer is said to be so", async () => {
  expect(await whereIs("http://192.168.0.7:7317", network({}).fetches)).toBe("silent");
});
test("the networks that this computer is in are those of its addresses, and one that is all of them is none", async () => {
  const all = [{ address: "192.168.0.7", prefixLength: 24 }, { address: "2001:db8:1:2::7", prefixLength: 64 }, { address: "100.100.1.2", prefixLength: 32 }, { address: "10.8.0.2", prefixLength: 0 }, { address: "fd00::2", prefixLength: 0 }];
  globals["chrome"] = { system: { network: { getNetworkInterfaces: async () => all } } };
  expect(await networks()).toEqual(["192.168.0.7/24", "2001:db8:1:2::7/64", "100.100.1.2/32", "10.8.0.2/32", "fd00::2/128"]);
});
