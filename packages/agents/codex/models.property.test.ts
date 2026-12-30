import { expect, it } from "bun:test";
import type { Runs } from "../../wire/v1.ts";
import { fc } from "../../protocol/property.test-helpers.ts";
import { codex } from "./agent.ts";
import { banner, lowest, talk } from "./drawn.fixture.ts";

const EFFORTS = ["default", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"] as const;
/** Models as OpenAI calls them and as another provider does, also with a word in it that says how one thinks. */
const model = fc.constantFrom<string>("GPT-6-Luna", "GPT-6.3 Astra", "gpt-6.1-terra", "DeepSeek4.1flash(OpenCode)", "opus5.5(AG)", "qwen3-coder:30b", "Grok Code Fast", "stub", "phi low 4");
const items = fc.array(fc.constantFrom<string>("/srv/shop", "~/c-idle-1798042878317", "main", "Context 100% left", "The harbor 0", "notes high fast", "01a29f92-3b2c-75a0-955c-ad5789301a95"), { minLength: 1, maxLength: 4 });
const RECORDED: Runs = { model: { id: "gpt-5", name: "GPT-5" }, effort: "low" };
/** Words of the conversation that look like that line. */
const alike = "Its line said this:\n  gpt-5.4 low · /srv/old\n  gpt-5.4 low fast · /srv/old";

it("a Codex is known by the model and the effort that stand under its box before its first answer, in Fast mode too and at every width, and by no other row that looks so (#3265, #8892)", () => {
  fc.assert(fc.property(fc.record({
    name: model, effort: fc.constantFrom(...EFFORTS), speed: fc.constantFrom("", " fast", " Fast"), items, cols: fc.integer({ min: 30, max: 130 }), ruled: fc.boolean(), works: fc.boolean(),
    said: fc.boolean(), draft: fc.constantFrom(undefined, "Go on", "gpt-5.4 low · /srv/old"), covers: fc.constantFrom(undefined, undefined, undefined, "asks", "lists"), beside: fc.boolean(), recorded: fc.constantFrom(null, RECORDED),
  }), ({ name, effort, speed, items, cols, ruled, works, said, draft, covers, beside, recorded }) => {
    const rows = [...banner, ...said ? talk([{ user: "What did it say?" }, { answer: alike }, { over: true }], cols) : [],
      ...lowest({ cols, ruled, status: [`${name} ${effort}${speed}`, ...items], works, draft, ...covers === "asks" && { asks: "bun test" }, ...covers === "lists" && { lists: true } })];
    // a side chat has the other half, with a line of its own
    const screen = (beside ? rows.map((row) => `${row.padEnd(cols)}│  gpt-5.4 low · /srv/old`) : rows).join("\n");
    const { model, effort: thinks } = codex.runs!(screen, recorded);
    // a question or a menu stands in the place of that line, and what was recorded last is all that is known
    expect([model?.name, thinks]).toEqual(covers ? [recorded?.model?.name, recorded?.effort] : [name.replace(/^gpt/, "GPT"), effort === "default" ? null : effort]);
  }), { examples: [
    [{ name: "GPT-6-Astra", effort: "medium", speed: " fast", items: ["main", "Context 100% left", "0 in", "0 out", "weekly 0% left"], cols: 120, ruled: false, works: false, said: false, draft: undefined, covers: undefined, beside: false, recorded: null }],
    // the first item fills its row, and the next one says something alike
    [{ name: "GPT-6-Luna", effort: "persistent", speed: " Fast", items: ["notes high fast", "/srv/shop"], cols: 30, ruled: false, works: false, said: false, draft: undefined, covers: undefined, beside: false, recorded: null }],
    // the keys of the menu of efforts, "enter default · s session · esc back"
    [{ name: "GPT-6.3-Astra", effort: "default", speed: "", items: ["~/shop"], cols: 50, ruled: true, works: false, said: false, draft: undefined, covers: "lists", beside: false, recorded: null }],
  ] });
});
