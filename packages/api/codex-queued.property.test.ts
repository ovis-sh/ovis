import { expect, it } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import { codex } from "../agents/codex/agent.ts";
import { collieFolder } from "./collie.fixture.ts";
import { Collies } from "./collie.ts";
import { inNoTime, pane } from "./talk.fixture.ts";
import { List } from "./list.ts";
import type { Runtime } from "./runtime.ts";

const recorded = (name: string): string => readFileSync(new URL(`../agents/codex/recordings/0.179.0-${name}.ansi`, import.meta.url), "utf8");
const collapsed = recorded("aside"), open = Bun.stripANSI(recorded("aside-open")), idle = recorded("input-idle");
const picked = (at: number, words = "Other"): string => open.replace(/› (?=1\.)/, "  ")
  .replace(new RegExp(`^ {4}${at}\\. `, "m"), `  › ${at}. `).replace("3. Other", `3. ${words}`);

it("queued Codex questions expose an opener for every count and safe native shortcut, never an answer (#8954)", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 32 }), fc.constantFrom(["shift+←", "shift+left"], ["alt+↑", "alt+up"], ["alt+q", "alt+q"]), fc.nat(3600), (count, [hint, key], seconds) => {
    const screen = collapsed.replace("1 question", `${count} question${count === 1 ? "" : "s"}`).replace("shift+←", hint!).replace("18s", `${seconds}s`);
    const question = codex.question!(screen);
    expect(question).toMatchObject({ away: true, write: false });
    if (!question) throw new Error("No opener");
    expect(question.options).toHaveLength(1);
    expect(codex.press!(screen, { options: [question.options[0]!.id], text: null })).toMatchObject({ key, last: true });
    expect(codex.press!(screen, { options: ["1"], text: null })).toBeNull();
    expect(codex.press!(screen, { options: [], text: "train" })).toBeNull();
    expect(codex.press!(screen.replace(`${count} question`, `${count + 1} question`), { options: [question.options[0]!.id], text: null })).toBeNull();
    expect(codex.question!(screen.replace(`${seconds}s`, `${seconds + 1}s`))).toEqual(question);
    expect(codex.question!(Bun.stripANSI(screen))).toBeFalsy();
    expect(codex.question!(screen.replace(hint!, "enter"))).toBe(false);
  }), { examples: [[1, ["shift+←", "shift+left"], 18]] });
});

it("publishes the question entity while Codex is still working, then removes it when the queue disappears", async () => {
  let screen = collapsed, fails = false;
  const none = (): never => { throw new Error("Only reads"); };
  const runtime: Runtime = {
    kind: "herdr", read: async () => ({ version: "1", workspaces: [], tabs: [], panes: [{ kind: "pane", id: "p", agent: { id: "codex", name: "Codex" }, status: "working", given: null, titled: "Test", terminal: "1", folder: "/none" }], marks: new Map([["p", "1"]]) }),
    state: async () => ({ agent: "codex", status: "working", mark: "1", since: null }), screen: async () => { if (fails) throw new Error("The runtime is slow"); return screen; },
    running: async () => ({ folder: "/none", session: null, processes: [{ pid: 2 ** 30, argv: ["codex"] }] }),
    history: async () => "", type: none, open: none, change: none, watched: none, seen: none,
  };
  const list = new List(runtime, "desk"), stands = { entities: expect.arrayContaining([expect.objectContaining({ kind: "question", pane: "p", away: true }), expect.objectContaining({ kind: "pane", id: "p", status: "working", asks: 1 })]) };
  await list.refresh();
  expect(list.all()).toMatchObject(stands);
  // a screen that cannot be read for a moment does not make it wait, however often
  fails = true;
  for (let reads = 0; reads < 2; reads++) {
    await list.refresh();
    expect(list.all()).toMatchObject(stands);
  }
  fails = false;
  screen = idle;
  await list.refresh();
  expect(list.all()).toMatchObject({ entities: expect.not.arrayContaining([expect.objectContaining({ kind: "question" })]) });
});

it("opens the queued question through the active answer API, then answers a separate card", async () => {
  await inNoTime(async () => {
    const shown = [collapsed, open, picked(2), idle], f = pane("codex", after => shown[after] ?? idle, () => ({ status: "working" }));
    const before = await f.asked();
    expect(await f.answer(null, { options: ["open-1-shift+left"] })).toBe("delivered");
    expect(f.typed).toEqual([{ key: "shift+left" }]);
    expect(await f.asked()).not.toBe(before);
    expect((await f.talk.answer("p", { request: "old", question: before, options: ["open-1-shift+left"], text: null })).result).toBe("gone");
    expect(f.typed).toHaveLength(1);
    expect(await f.answer(null, { options: ["2"] })).toBe("delivered");
    expect(f.typed).toEqual([{ key: "shift+left" }, { key: "down" }, { key: "enter" }]);
  });
});

it("types an own answer only into the open question's Other row, then verifies it before Enter", async () => {
  await inNoTime(async () => {
    const shown = [open, picked(2), picked(3), picked(3, "my own answer"), idle], f = pane("codex", after => shown[after] ?? idle, () => ({ status: "working" }));
    expect(await f.answer("my own answer")).toBe("delivered");
    expect(f.typed).toEqual([{ key: "down" }, { key: "down" }, { text: "my own answer" }, { key: "enter" }]);
  });
});

it("does not overwrite another answer or send Enter after the queued question closes during a paste", async () => {
  await inNoTime(async () => {
    const before = picked(3), f = pane("codex", after => after ? idle : before, () => ({ status: "working" }));
    expect(await f.answer("my own answer")).toBe("unclear");
    expect(f.typed).toEqual([{ text: "my own answer" }]);
    expect(codex.press!(picked(3, "somebody else's draft"), { options: [], text: "my own answer" })).toBeNull();
  });
});

it("leaves an answer that somebody writes in the terminal alone, whatever is chosen or written in Chat (#8954)", () => {
  fc.assert(fc.property(fc.stringMatching(/^[a-z]{3,12}( [a-z]{3,12}){0,2}$/), fc.integer({ min: 1, max: 3 }), fc.constantFrom("1", "2"), (draft, at, option) => {
    const screen = picked(at, draft);
    expect(codex.question!(screen)).toMatchObject({ write: true });
    expect(codex.press!(screen, { options: [option], text: null })).toBeNull();
    expect(codex.press!(screen, { options: [], text: `${draft} and more` })).toBeNull();
    expect(codex.press!(picked(at), { options: [option], text: null })).not.toBeNull();
  }), { examples: [["somebody else", 3, "2"]] });
});

it("offers the opener of now once the count or the shortcut is another one, though the runtime tells of no change (#8954)", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 2, max: 32 }), fc.constantFrom(["shift+←", "shift+left"], ["alt+↑", "alt+up"]), async (count, [hint, key]) => {
    let screen = collapsed;
    const f = pane("codex", () => screen, () => ({ status: "working" })), before = await f.asked();
    expect(await f.asked()).toBe(before);
    screen = collapsed.replace("1 question", `${count} questions`).replace("shift+←", hint!);
    const { question } = (await f.questions.look("p"))!;
    expect(question).toMatchObject({ options: [{ id: `open-${count}-${key}` }] });
    expect(question!.id).not.toBe(before);
    expect(codex.press!(screen, { options: [question!.options[0]!.id], text: null })).toMatchObject({ key });
  }), { examples: [[2, ["shift+←", "shift+left"]]] });
});

it("takes a message beside a collapsed queue where Collie is turned on, as where it is not (#8954)", async () => {
  const f = pane("codex", () => collapsed, () => ({ status: "working" })), program = collieFolder(), collies = new Collies(f.runtime, program.place);
  try {
    for (const input of [false, true]) for (const questions of [collies.questions, f.questions]) {
      const found = input ? null : expect.objectContaining({ away: true });
      expect((await questions.look("p", input))!.question).toEqual(found);
      expect((await questions.settled("p", false, input))!.question).toEqual(found);
    }
  } finally {
    await collies.stop();
    rmSync(dirname(program.home), { recursive: true });
  }
});

it("offers and answers a free-form queued question with no choices", async () => {
  const screen = open.replace(/  › 1\.[^]*?\n \n  enter/, "  Type your answer\n \n  enter");
  expect(codex.question!(screen)).toMatchObject({ text: "Which page do you like better?", options: [], write: true });
  await inNoTime(async () => {
    const shown = [screen, screen.replace("Type your answer", "the photo page"), idle], f = pane("codex", after => shown[after] ?? idle, () => ({ status: "working" }));
    expect(await f.answer("the photo page")).toBe("delivered");
    expect(f.typed).toEqual([{ text: "the photo page" }, { key: "enter" }]);
  });
});

it("takes an answer that begins with a number for words where there are no choices, and menus that are half drawn for none (#8954)", async () => {
  const free = (words: string): string => open.replace(/  › 1\.[^]*?\n \n  enter/, () => `  ${words.replaceAll("\n", "\n  ")}\n \n  enter`), question = codex.question!(free("Type your answer"));
  await inNoTime(async () => {
    for (const words of ["1. Bakery", "› 1. Bakery", "1. Bakery\n2. Florist"]) {
      const text = words.replace("› ", ""), shown = [free("Type your answer"), free(words), idle], f = pane("codex", after => shown[after] ?? idle, () => ({ status: "working" }));
      expect(codex.question!(free(words))).toEqual(question);
      expect(await f.answer(text)).toBe("delivered");
      expect(f.typed).toEqual([{ text }, { key: "enter" }]);
    }
  });
  for (const half of [open.replace("› 1.", "  1."), open.replace("    2.", "  › 2."), open.replace("    2.", "    4.")]) expect(codex.question!(half)).toBeFalsy();
});

it("never sends the words that an empty line shows by itself, as nothing tells whether they have arrived (#8954)", async () => {
  await inNoTime(async () => {
    for (const text of ["Other", " Other ", "Other (write an answer)", "Type your answer"]) for (const screen of [open, picked(3), picked(3, text.trim())]) {
      const f = pane("codex", () => screen, () => ({ status: "working" }));
      expect(await f.answer(text)).not.toBe("delivered");
      expect(f.typed).toEqual([]);
    }
  });
});

it("types no answer with an empty line in it where there are no choices, as it could not be read back (#8954)", async () => {
  const free = open.replace(/  › 1\.[^]*?\n \n  enter/, "  Type your answer\n \n  enter");
  await inNoTime(async () => {
    for (const text of ["Bakery\n\nFlorist", "Bakery\n \nFlorist"]) {
      const f = pane("codex", () => free, () => ({ status: "working" }));
      expect(await f.answer(text)).not.toBe("delivered");
      expect(f.typed).toEqual([]);
    }
  });
  expect(codex.press!(free, { options: [], text: "Bakery\nFlorist\n" })).toMatchObject({ text: "Bakery\nFlorist\n" });
});
