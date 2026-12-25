import { expect, it } from "bun:test";
import type { Entry } from "../../protocol/v1.ts";
import { ChatReader, type ChatView, met } from "./reader.ts";

it("joins the part that stood apart to the rest only where nothing is left out in between", () => {
  const said = (...ids: string[]): Entry[] => ids.map((id) => ({ type: id.startsWith("n") ? "note" : "text", id, at: 1, text: id }) as Entry);
  const of = (there: Entry[], here: Entry[], { before = "50", after = "99" as string | null, known = true } = {}): string => {
    const { entries, apart, before: first } = met({ from: "record", conversation: "c", entries: here, before: before as string | null, after, apart: { entries: there, before: known ? "10" : undefined, end: "20", newer: [] } } satisfies ChatView);
    return `${apart ? `${apart.entries.map(({ id }) => id).join("")}|` : ""}${entries.map(({ id }) => id).join("")} ${first}`;
  };
  expect(of(said("a", "b"), said("x", "y"))).toBe("ab|xy 50");
  expect(of(said("a", "b"), said("b", "x"))).toBe("abx 10");
  expect(of(said("b"), said("a", "b", "x"))).toBe("abx 50");
  expect(of(said("a", "b"), said("x", "y"), { before: "20" })).toBe("abxy 10");
  // two helpers that said the same have one id
  expect(of(said("a", "n1", "b"), said("n1", "x"))).toBe("an1b|n1x 50");
  // the device kept only the end of it
  expect(of(said("a"), said("x"), { before: null as unknown as string, after: null })).toBe("a|x null");
  // what was taken back since is in the rest no more
  expect([of(said("a", "b", "c"), said("b", "x")), of(said("b", "c"), said("a", "b", "x"))]).toEqual(["abx 10", "abx 50"]);
  // what came before a part that was here already comes with what came before the rest
  expect([of(said("a", "b"), said("x", "y"), { known: false }), of(said("a", "b"), said("b", "x"), { known: false })]).toEqual(["ab|xy 50", "abx 50"]);
});

it("does not know what is new until it was read again, though what failed without its PC is no trouble any more", async () => {
  const fetched = globalThis.fetch;
  let isThere = false;
  globalThis.fetch = (async () => isThere ? Response.json({ from: "record", conversation: "c", fresh: true, entries: [], before: null, after: "1", helper: "h" }) : Promise.reject(new Error("The PC is gone"))) as unknown as typeof fetch;
  try {
    const reader = new ChatReader("", "p", "h"), is = (): unknown => ({ failed: reader.failed(), troubled: reader.troubled() });
    await reader.read();
    expect(is()).toEqual({ failed: true, troubled: true });
    reader.back();
    expect(is()).toEqual({ failed: true, troubled: false });
    await reader.read();
    expect(is()).toEqual({ failed: true, troubled: true });
    reader.back();
    isThere = true;
    await reader.read();
    expect(is()).toEqual({ failed: false, troubled: false });
  } finally { globalThis.fetch = fetched; }
});

it("tells at once that the agent makes the conversation shorter, also where the PC cannot tell what is new in it", async () => {
  const fetched = globalThis.fetch;
  let isThere = true;
  globalThis.fetch = (async () => isThere ? Response.json({ from: "record", conversation: "c", fresh: true, entries: [{ type: "user", id: "a", at: 1, text: "Go on", files: [] }], before: null, after: "1", helper: "h" }) : Promise.reject(new Error("The PC is gone"))) as unknown as typeof fetch;
  try {
    const reader = new ChatReader("", "p", "h");
    await reader.read();
    reader.hear({ conversation: "c", after: "a", text: "What it writes", compacts: undefined });
    isThere = false;
    reader.hear({ conversation: "c", after: "a", text: "", compacts: true });
    // what it wrote stays until the record has it
    const is = (): unknown => { const { writing, compacts } = reader.view()!; return [writing?.text, compacts]; };
    expect(is()).toEqual(["What it writes", true]);
    await reader.read();
    expect(is()).toEqual(["What it writes", true]);
  } finally { globalThis.fetch = fetched; }
});
