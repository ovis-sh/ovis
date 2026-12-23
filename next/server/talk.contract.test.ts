import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import type { Entity, Question, Receipt } from "../protocol/v1.ts";
import { createNext, type Until } from "./index.ts";
import { LIVE, until } from "./live.fixture.ts";
import { scripted } from "./scripted.fixture.ts";

/** The promises of the way from a tap to a terminal, each against a real runtime and an agent that keeps every byte it was typed. */
const DOWN = "\x1b[B", ENTER = "\r", pasted = (text: string) => `\x1b[200~${text}\x1b[201~`;

// herdr-core is there with OVIS_TEST_HC_BIN
for (const { name, here, start } of LIVE) describe.skipIf(!here)(name, () => {
  /** An agent in a pane, and Ovis: `post` sends a request, `restart` ends Ovis and starts it again. */
  async function open() {
    const live = await start();
    const socket = join(live.root, "agent.sock");
    const pane = await live.open(live.root, [process.execPath, join(import.meta.dir, "scripted.fixture.ts"), socket]);
    const agent = scripted(socket);
    await agent();
    let next = createNext(live.runtime, live.root);
    /** What a client is told first. */
    const entities = async (): Promise<Entity[]> => {
      const reader = (await next.fetch(new Request("http://pc/v1/events")))!.body!.getReader();
      const { value } = await reader.read();
      await reader.cancel();
      return (JSON.parse(new TextDecoder().decode(value).slice("data: ".length)) as { entities: Entity[] }).entities;
    };
    const post = async (what: string, body: object, access?: Until): Promise<Receipt> => {
      const request = new Request(`http://pc/v1/panes/${encodeURIComponent(pane)}/${what}`, { method: "POST", body: JSON.stringify({ request: crypto.randomUUID(), ...body }) });
      return await (await next.fetch(request, access))!.json() as Receipt;
    };
    return {
      agent, post,
      /** The question the list shows, once it can be read. */
      asked: () => until(async () => (await entities()).find((entity): entity is Question => entity.kind === "question" && entity.options.length > 0)) as Promise<Question>,
      answer: (question: string, option: number, more: object = {}) => post("answer", { question, options: [String(option)], text: null, ...more }),
      message: (text: string, more: object = {}) => post("message", { text, files: [], ...more }),
      stop: () => post("stop", {}),
      restart() { next = createNext(live.runtime, live.root); },
      [Symbol.asyncDispose]: () => live[Symbol.asyncDispose](),
    };
  }

  it("types nothing twice for one tap, however often it is sent and also after a restart of Ovis", async () => {
    await using ovis = await open();
    await ovis.agent({ ask: ["npm test"] });
    const { id } = await ovis.asked();
    ovis.restart();
    expect((await ovis.asked()).id).toBe(id);
    const request = crypto.randomUUID(), delivered = { request, result: "delivered" } as const;
    expect(await Promise.all([ovis.answer(id, 3, { request }), ovis.answer(id, 3, { request })])).toEqual([delivered, delivered]);
    ovis.restart();
    expect(await ovis.answer(id, 3, { request })).toEqual(delivered);
    expect(await ovis.agent()).toMatchObject({ typed: DOWN + DOWN + ENTER, answers: ["npm test: No"] });
  }, 60_000);

  it("sends a message once, also twice at the same moment, after a restart, and to an agent at work, which it stops", async () => {
    await using ovis = await open();
    const request = crypto.randomUUID(), delivered = { request, result: "delivered" } as const;
    expect(await Promise.all([ovis.message("Fix it", { request }), ovis.message("Fix it", { request })])).toEqual([delivered, delivered]);
    ovis.restart();
    expect(await ovis.message("Fix it", { request })).toEqual(delivered);
    // another tap with the same words is another message, and two devices do not mix theirs
    expect((await Promise.all([ovis.message("Fix it"), ovis.message("and\nthis")])).map(({ result }) => result)).toEqual(["delivered", "delivered"]);
    expect((await ovis.agent()).messages).toEqual(["Fix it", "Fix it", "and\nthis"]);
    // and it stops when it is told to, once
    expect(await ovis.stop()).toMatchObject({ result: "delivered" });
    expect(await ovis.stop()).toMatchObject({ result: "delivered" });
    expect((await ovis.agent()).typed).toEndWith(`${ENTER}\x1b`);
  }, 60_000);

  it("types over nobody's words, and no message into a question", async () => {
    await using ovis = await open();
    await ovis.agent({ draft: "half a thou" });
    expect(await ovis.message("Fix it")).toMatchObject({ result: "refused", why: "draft" });
    await ovis.agent({ draft: "", ask: ["npm test"] });
    await ovis.asked();
    expect(await ovis.message("Fix it")).toMatchObject({ result: "refused", why: "question" });
    expect(await ovis.agent()).toMatchObject({ typed: "", messages: [], answers: [] });
  }, 60_000);

  it("never says delivered for a message that was not taken", async () => {
    await using ovis = await open();
    await ovis.agent({ deaf: "enter" });
    expect(await ovis.message("Fix it")).toMatchObject({ result: "unclear" });
    expect(await ovis.agent({ draft: "", deaf: "paste" })).toMatchObject({ typed: pasted("Fix it") + ENTER, messages: [] });
    // the words never came to stand in the line: no Enter for whatever stands there
    expect(await ovis.message("Fix it")).toMatchObject({ result: "unclear" });
    // a question came up over them: Enter would answer it
    await ovis.agent({ interrupt: ["rm -r build"] });
    expect(await ovis.message("Fix it")).toMatchObject({ result: "unclear" });
    expect(await ovis.agent()).toMatchObject({ typed: pasted("Fix it") + ENTER + pasted("Fix it") + pasted("Fix it"), messages: [], answers: [] });
  }, 60_000);

  it("takes no earlier message for the one it sent, when a question came up over that", async () => {
    await using ovis = await open();
    expect(await ovis.message("Fix it")).toMatchObject({ result: "delivered" });
    await ovis.agent({ working: false, deaf: "enter", interrupt: ["rm -r build"] });
    expect(await ovis.message("Fix it")).toMatchObject({ result: "unclear" });
    expect(await ovis.agent()).toMatchObject({ messages: ["Fix it"], answers: [] });
  }, 60_000);

  it("gives no answer to another question, also not to the same one asked again at once", async () => {
    await using ovis = await open();
    await ovis.agent({ ask: ["ls", "ls", "rm -r build"], after: 100 });
    const first = await ovis.asked();
    expect(await ovis.answer(first.id, 1)).toMatchObject({ result: "delivered" });
    const late = await ovis.answer(first.id, 1);
    expect(late).toMatchObject({ result: "gone", now: { text: "Do you want to proceed?", about: "Bash command\n\nls" } });
    // two devices with the same card: the second comes too late
    const { id } = await ovis.asked();
    expect((await Promise.all([ovis.answer(id, 1), ovis.answer(id, 1)])).map(({ result }) => result)).toEqual(["delivered", "gone"]);
    expect((await ovis.agent()).answers).toEqual(["ls: Yes", "ls: Yes"]);
  }, 60_000);

  it("types nothing for a device whose access ended while its request waited", async () => {
    await using ovis = await open();
    const ended: Until = (end) => { queueMicrotask(end); return () => {}; };
    expect(await ovis.post("message", { text: "hello", files: [] }, ended)).toMatchObject({ result: "refused", why: "failed" });
    await ovis.agent({ ask: ["ls"] });
    const { id } = await ovis.asked();
    expect(await ovis.post("answer", { question: id, options: ["1"], text: null }, ended)).toMatchObject({ result: "refused" });
    expect(await ovis.agent()).toMatchObject({ typed: "", answers: [] });
  }, 60_000);

  it("never says delivered for an answer that was not taken", async () => {
    await using ovis = await open();
    await ovis.agent({ ask: ["npm test"], deaf: "enter" });
    const { id } = await ovis.asked();
    expect(await ovis.answer(id, 1)).toMatchObject({ result: "unclear" });
    // it still stands there: another tap may answer it, the old card may not
    const again = await ovis.answer(id, 1);
    expect(again).toMatchObject({ result: "gone", now: { about: "Bash command\n\nnpm test" } });
    expect(await ovis.answer(again.result === "gone" ? again.now!.id : "", 1)).toMatchObject({ result: "delivered" });
    expect(await ovis.agent()).toMatchObject({ typed: ENTER + ENTER, answers: ["npm test: Yes"] });
  }, 60_000);
});
