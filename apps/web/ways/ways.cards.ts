import { deepEqual } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { Question } from "../../../packages/wire/v1.ts";
import { see, until, type Ways } from "./ways.ts";

const card = (page: Page): Locator => page.getByRole("region", { name: "Question" });
/** What the agent of "pay" asks in words of its own. */
const asks = (id: string, text: string, ...labels: string[]): Question => ({ kind: "question", id, pane: "pay", asked: Date.now() - 60_000, text, about: null, many: false, write: true, prose: true, options: labels.map((label, i) => ({ id: String(i + 1), label, detail: null })) });

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 9"><title>The relay</title><text y="8">Relay</text></svg>`;
/** What a chat draws, by how it is written: in a block of code or in a line, with either sign. */
const PICTURES = ["```mermaid\ngraph TD\nA[Local] --> B[Relay]\n```", "~~~mermaid\nflowchart LR\nOrder --> Paid\n~~~", `\`\`\`svg\n${SVG}\n\`\`\``, `\`\`\`xml\n${SVG}\n\`\`\``, `\`\`\`\n${SVG}\n\`\`\``];
const FORMULAS = ["```math\n\\int_0^1 x\\,dx\n```", "$$\na^2 + b^2\n$$", "\\[c^2\\]", "Is $d^2$ enough?", "Is \\(e_i\\) enough?"];
/** Where they may stand in a text. */
const PLACES: Record<string, (text: string) => string> = { alone: (text) => text, "in a list": (text) => `- One of them:\n\n${text.replace(/^/gm, "  ")}`, "in a quote": (text) => text.replace(/^/gm, "> ") };

export const CARD_WAYS: Ways = {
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
