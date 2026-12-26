import { afterEach, expect, it } from "bun:test";
import { COLLIE } from "../protocol/v1.ts";
import { Collie } from "./collie.ts";
import { collieFolder, runtimeOf, until } from "./collie.fixture.ts";
import { Receipts } from "./receipts.ts";
import { Turns } from "./turns.ts";

// it runs in a pipe with a name, which Windows has otherwise
const runs = it.skipIf(process.platform === "win32"), open: (() => unknown)[] = [];
afterEach(async () => { await Promise.all(open.splice(0).reverse().map((close) => close())); });
function there(...workspaces: Parameters<typeof runtimeOf>) {
  const program = collieFolder();
  program.ranIn(`w${workspaces.length}:0`);
  const collie = new Collie(runtimeOf(...workspaces, [program.called(), program.home]), program.place);
  open.push(program.clear, () => collie.stop());
  const question = async () => (await collie.questions.look(COLLIE))!.question;
  /** The question that comes up. */
  const first = async () => { await until(async () => await question() !== null); return (await question())!; };
  /** An Ovis that starts after this one. */
  const anew = async () => { await collie.stop(); const next = new Collie(runtimeOf([program.called(), program.home]), program.place); open.push(() => next.stop()); return next; };
  return { program, anew, collie, talk: collie.talk(collie.runtime, collie.questions, collie.chats, new Receipts(null), new Turns()), question, first };
}

runs("is one more pane of the PC, and leaves out the workspace it runs in and none that is somebody's", async () => {
  const { program, collie } = there(["Shop", "/shop"], ["Collie", "/dogs"]), { workspaces, panes } = await collie.runtime.read();
  expect(workspaces.map(({ id }) => id)).toEqual(["w0", "w1"]);
  expect(panes.map(({ id, folder }) => [id, folder])).toEqual([["w0:0", "/shop"], ["w1:0", "/dogs"], [COLLIE, program.home]]);
  expect([collie.isQuiet(COLLIE), collie.isQuiet("w0:0"), collie.agentIn(COLLIE, COLLIE)?.name, collie.agentIn("w0:0", "claude")?.name]).toEqual([true, false, "Collie", "Claude Code"]);
});

runs("shows all of what it asks for, and hands on Yes with what was shown, No with a word that it may not do it otherwise", async () => {
  const { program, talk, question, first } = there(), edit = { file_path: "/shop/a.ts", old_string: "one\ntwo\n", new_string: "three", replace_all: true };
  program.says(program.asks("a", "Bash", { command: "rm -r build" }, "Delete the build"), program.asks("b", "Edit", edit), program.asks("c", "Later", { some: "thing" }));
  const one = await first();
  expect(one).toMatchObject({ pane: COLLIE, tool: "Bash", about: "Delete the build\nrm -r build", command: "rm -r build", options: [{ id: "yes" }, { id: "no" }] });
  const answer = async (options: string[]) => { const { id } = (await question())!, answered = talk.answer(COLLIE, { request: crypto.randomUUID(), question: id, options, text: null }); return [await answered, ...await program.hears(1)]; };
  expect(await answer(["yes"])).toMatchObject([{ result: "delivered" }, { response: { request_id: "a", response: { behavior: "allow", updatedInput: { command: "rm -r build" } } } }]);
  expect((await question())!.about).toBe("/shop/a.ts\n- one\n- two\n+ three\nreplace_all");
  expect(await answer(["no"])).toMatchObject([{ result: "delivered" }, { response: { request_id: "b", response: { behavior: "deny", message: expect.stringContaining("another way") } } }]);
  // of a tool that is not known here all is shown as it is
  expect((await question())!.about).toBe('{\n "some": "thing"\n}');
  // an answer to the one before goes to no other
  expect(await talk.answer(COLLIE, { request: "late", question: one.id, options: ["yes"], text: null })).toMatchObject({ result: "gone", now: { tool: "Later" } });
  // and nothing is said past a question
  expect(await talk.message(COLLIE, { request: "words", text: "go on", files: [] })).toMatchObject({ result: "refused", why: "question" });
});

runs("asks what it wants to know one after the other, and answers it once, with the words of all", async () => {
  const { program, talk, question, first } = there(), options = [{ label: "Red", description: "Seen from far" }, { label: "Blue" }];
  program.says(program.asks("q", "AskUserQuestion", { questions: [{ question: "Which colour?", options }, { question: "Where?", multiSelect: true, options }] }));
  const one = await first();
  expect(one).toMatchObject({ text: "Which colour?", place: "1/2", many: false, write: true, options: [{ id: "1", label: "Red", detail: "Seen from far" }, { id: "2", label: "Blue", detail: null }] });
  expect(await talk.answer(COLLIE, { request: "1", question: one.id, options: [], text: " Green " })).toMatchObject({ result: "delivered" });
  const second = (await question())!;
  expect(second).toMatchObject({ text: "Where?", place: "2/2", many: true });
  expect(await talk.answer(COLLIE, { request: "2", question: second.id, options: [], text: null })).toMatchObject({ result: "refused" });
  expect(await talk.answer(COLLIE, { request: "3", question: second.id, options: ["1", "2"], text: null })).toMatchObject({ result: "delivered" });
  expect(await program.hears(1)).toMatchObject([{ response: { request_id: "q", response: { behavior: "allow", updatedInput: { answers: { "Which colour?": "Green", "Where?": "Red, Blue" } } } } }]);
  expect(await question()).toBeNull();
});

runs("takes one answer to each question, whoever else gives one at the same moment", async () => {
  const { program, talk, first } = there();
  program.says(program.asks("a", "Bash", { command: "rm -r build" }));
  const { id } = await first(), answer = (request: string, option: string) => talk.answer(COLLIE, { request, question: id, options: [option], text: null });
  expect(await Promise.all([answer("one", "yes"), answer("two", "no")])).toMatchObject([{ result: "delivered" }, { result: "gone" }]);
  expect(await program.hears(1)).toMatchObject([{ response: { request_id: "a", response: { behavior: "allow" } } }]);
  await expect(program.hears(1)).rejects.toThrow("Only 0 of 1");
}, 10_000);

runs("goes on with the second question after a restart, and tells the answer to the first with it", async () => {
  const { program, talk, anew, first } = there(), options = [{ label: "Red" }, { label: "Blue" }];
  program.says(program.asks("q", "AskUserQuestion", { questions: [{ question: "Which colour?", options }, { question: "Where?", options }] }));
  expect(await talk.answer(COLLIE, { request: "1", question: (await first()).id, options: ["2"], text: null })).toMatchObject({ result: "delivered" });
  const { questions } = await anew(), { question } = (await questions.look(COLLIE))!;
  expect(question).toMatchObject({ text: "Where?", place: "2/2" });
  await questions.answer({ request: "2", question: question!.id, options: ["1"], text: null });
  expect(await program.hears(1)).toMatchObject([{ response: { response: { updatedInput: { answers: { "Which colour?": "Blue", "Where?": "Red" } } } } }]);
});

runs("does nothing for a device that has no access any more", async () => {
  const { program, talk, question, first } = there(), access = AbortSignal.abort();
  program.says(program.asks("a", "Bash", { command: "rm -r build" }));
  const { id } = await first();
  expect(await talk.answer(COLLIE, { request: "one", question: id, options: ["yes"], text: null }, access)).toMatchObject({ result: "refused" });
  expect((await question())?.id).toBe(id);
});
