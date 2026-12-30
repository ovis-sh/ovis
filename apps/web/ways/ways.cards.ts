import { deepEqual } from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import type { Question } from "../../../packages/wire/v1.ts";
import { gone, see, until, type Ways } from "./ways.ts";

const card = (page: Page): Locator => page.locator("section.card");
/** What the agent of "pay" asks in words of its own. */
const asks = (id: string, text: string, ...labels: string[]): Question => ({ kind: "question", id, pane: "pay", asked: Date.now() - 60_000, text, about: null, many: false, write: true, prose: true, options: labels.map((label, i) => ({ id: String(i + 1), label, detail: null })) });

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 9"><title>The relay</title><text y="8">Relay</text></svg>`;
/** What a chat draws, by how it is written: in a block of code or in a line, with either sign. */
const PICTURES = ["```mermaid\ngraph TD\nA[Local] --> B[Relay]\n```", "~~~mermaid\nflowchart LR\nOrder --> Paid\n~~~", `\`\`\`svg\n${SVG}\n\`\`\``, `\`\`\`xml\n${SVG}\n\`\`\``, `\`\`\`\n${SVG}\n\`\`\``];
const FORMULAS = ["```math\n\\int_0^1 x\\,dx\n```", "$$\na^2 + b^2\n$$", "\\[c^2\\]", "Is $d^2$ enough?", "Is \\(e_i\\) enough?"];
/** Where they may stand in a text. */
const PLACES: Record<string, (text: string) => string> = { alone: (text) => text, "in a list": (text) => `- One of them:\n\n${text.replace(/^/gm, "  ")}`, "in a quote": (text) => text.replace(/^/gm, "> ") };

const AGENTS = join(import.meta.dirname, "../../../packages/agents");
/** Of each agent the first recorded dialog on whose card Ovis has words of its own. */
const OWN = Object.values(Object.fromEntries([...new Bun.Glob("*/recordings/*.json").scanSync(AGENTS)].sort().reverse().flatMap((path) => {
  const { question } = JSON.parse(readFileSync(join(AGENTS, path), "utf8")) as { question?: Question & { cut?: true } | null }, agent = path.split(/[\\/]/)[0]!;
  return question?.ours && !question.cut ? [[agent, { ...question, kind: "question" as const, id: agent, pane: "pay", asked: Date.now() - 60_000, ours: question.ours }]] : [];
})));

export const CARD_WAYS: Ways = {
  "what Ovis writes itself on the card of an agent is in the language of whoever reads it, and what the agent says stays as it is (#1979)": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    deepEqual(OWN.map(({ id }) => id).sort(), ["claude", "devin", "gemini", "omo", "omp"]);
    await open();
    for (const language of ["en", "ko", "ja", "zh"]) {
      await page.evaluate((language) => { localStorage.setItem("ovis:settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("ovis:settings") ?? "{}"), language })); }, language);
      await open();
      for (const question of OWN) {
        const id = `${question.id}-${language}`, told = { ...question, id }, theirs = question.options.flatMap(({ label }) => question.ours.includes(label) ? [] : [label.replace(/ \(recommended\)$/i, "")]);
        pc.put(told);
        await until(async () => await card(page).locator(".option").count() === question.options.length);
        const words = (await card(page).innerText()).replace(/\s+/g, " ");
        deepEqual([id, question.ours.filter((one) => words.includes(one.trim())), theirs.filter((label) => !words.includes(label))], [id, language === "en" ? question.ours : [], []]);
        pc.gone(`question:${id}`);
        await gone(card(page));
      }
    }
  } },

  "nothing is drawn of what stands in a question, though the chat over it has the same drawn: its code is there, as in the terminal (#2320)": { async walk({ page, pc, open }) {
    const all = [...PICTURES, ...FORMULAS], drawn = (where: Locator): Promise<number[]> => Promise.all(["img", ".katex"].map((what) => where.locator(what).count()));
    /** What each of them says, but for the signs that open and close it. */
    const said = all.flatMap((text) => text.split("\n").filter((line) => !/^(?:```|~~~|\$\$)/.test(line)));
    pc.chats.set("pay", [{ type: "user", id: "a", at: Date.now() - 120_000, text: "Draw it", files: [] }, { type: "text", id: "b", at: Date.now() - 60_000, text: all.join("\n\n") }]);
    pc.gone("question:q1");
    await open();
    await until(async () => String(await drawn(page.getByRole("log"))) === String([PICTURES.length, FORMULAS.length]));
    for (const [place, put] of Object.entries(PLACES)) {
      const words = `Which way, ${place}?`;
      pc.put(asks("q2", `${words}\n\n${all.map(put).join("\n\n")}`, "Take $d^2$", "Take **\\(e_i\\)**"));
      await see(card(page).getByText(words));
      // what draws has had time for it
      await Bun.sleep(1_000);
      const told = await card(page).innerText();
      deepEqual([place, await drawn(card(page)), [...said, "Take $d^2$", "Take \\(e_i\\)"].filter((line) => !told.includes(line))], [place, [0, 0], []]);
    }
  } },
};
