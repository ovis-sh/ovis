import { expect, it } from "bun:test";

it("writes down no line that looks like a key, as its terminal is gone", async () => {
  const kept: Record<string, string> = { "ovis:pane-lifetime:local": "first", "ovis:terminal-line:w1:p1": "export TOKEN=ghp_0123456789abcdefghijklmnopqrstuvwxyz" };
  const storage = Object.create({
    getItem: (key: string) => kept[key] ?? null, setItem: (key: string, value: string) => { kept[key] = value; storage[key] = value; }, removeItem: (key: string) => { delete kept[key]; delete storage[key]; },
  }) as Record<string, string>;
  Object.assign(storage, kept);
  Object.assign(globalThis, { localStorage: storage, window: { addEventListener() {} } });
  try {
    const { inWords, settle } = await import("./earlier.ts"), left: string[] = [];
    const line = (text: string) => ({ pane: "w1:p2", text: { kind: "line" as const, text }, left: () => left.push(text) }), key = "curl -H 'Authorization: Bearer sk-ant-REDACTED'";
    expect(await settle("", "second", [line(key), line("npm test")], () => undefined)).toEqual({ left: 1, were: 0, all: true });
    expect(left).toEqual([key, "npm test"]);
    expect(kept).toEqual({ "ovis:pane-lifetime:local": "second", "ovis:pane-lifetimes-retired:local": '["first"]', [Object.keys(kept).find((name) => name.startsWith("ovis:unsent:"))!]: expect.stringContaining('"npm test"') });
    expect(await inWords({ text: "look at", files: [new File(["one\ntwo"], "pasted-text-2.txt"), new File(["x"], "shot.png")] })).toBe("look at\n\none\ntwo\n\n[shot.png]");
    // a stale tab on a retired run leaves the newer one alone, whereas a runtime switch clears the retired list and recovers its draft
    localStorage.setItem("ovis:next-runtime:local", "herdr-core");
    localStorage.setItem("ovis:composer-draft:w1:p1", "written on core");
    expect(await settle("", "first", [], () => undefined, "herdr-core")).toEqual({ left: 0, were: 0, all: true });
    expect(kept["ovis:composer-draft:w1:p1"]).toBe("written on core");
    expect(await settle("", "first", [], () => undefined, "herdr")).toEqual({ left: 1, were: 0, all: true });
    expect(kept["ovis:pane-lifetime:local"]).toBe("first");
    expect(kept["ovis:pane-lifetimes-retired:local"]).toBe('["second"]');
    expect(kept["ovis:next-runtime:local"]).toBe("herdr");
    expect(kept["ovis:composer-draft:w1:p1"]).toBeUndefined();
    expect(Object.entries(kept).filter(([name]) => name.startsWith("ovis:unsent:")).some(([, value]) => value.includes('"written on core"'))).toBe(true);
  } finally { for (const name of ["localStorage", "window"]) Reflect.deleteProperty(globalThis, name); }
});
