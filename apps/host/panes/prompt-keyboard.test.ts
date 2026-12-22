import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { InteractivePrompt } from "../../../packages/protocol/protocol.ts";
import * as bridge from "../agents/pi/pi-ask-bridge.ts";
import * as omo from "../agents/omo/omo.ts";
import { parsedByPublicPrompt } from "../dialogs/shared.ts";
import * as herdr from "../herdr/client.ts";
import * as agySelection from "./agy-selection.ts";
import { beforeKey } from "./prompt-answer-keys.ts";
import { contentId, trustsAnswered } from "./prompt-askings.ts";
import { readPrompt } from "./prompt-read.ts";
import { ALLOW, answer, card, dialog, menu, OMP, omoFormScreen, RESUME, TARGETS, withPane } from "./prompt.answers.fixture.ts";
import * as recordCards from "./record-cards.ts";

// Who has the keyboard when a card is shown or answered: a key for the wrong program answers nothing, or worse.

const recorded = (name: string): string => readFileSync(new URL(`../fixtures/${name}.txt`, import.meta.url), "utf8");
const kiroApproval = ["─".repeat(71), " Echo KIRO_DENY_TEST requires approval", " shell → echo KIRO_DENY_TEST", "", " ❯ Allow once", "   Deny once",
  "   Create allow rule to approve future similar actions", "   Create deny rule to block future similar actions", "─".repeat(71),
  " esc to close · ↑↓ to navigate · ↵ to select · Tab to edit", ""].join("\n");

const hermesQuestion = ["ask 1 question", "▸ Which color?", "    ▸ 1. Red", "      2. Blue", "      3. Other (type your answer)", "",
  "0/1 answered · ↑/↓ select · Enter confirm · Esc skip", ""].join("\n");

/** What is in front of the pane: the agent, OmO, the terminal's own shell idle, that shell running a script, a program under it, or no answer. */
const FRONTS = ["agent", "omo", "shell", "script", "program", "unknown"] as const;
type Front = (typeof FRONTS)[number];
const SHELL_PID = 4100;
const AGENTS: Record<string, string[]> = {
  omp: ["omp"], pi: ["node", "/usr/local/bin/pi"], hermes: ["/usr/local/bin/hermes"], kiro: ["kiro-cli", "chat"], agy: ["agy"], devin: ["devin"], claude: ["claude"],
};
const looks = spyOn(herdr, "paneProcessInfo");
const omoLooks = spyOn(omo, "processInfo");
function inFront(agent: string, front: Front): void {
  const argv = { agent: AGENTS[agent]!, omo: ["omo"], shell: ["-zsh"], script: ["bash", "deploy.sh"], program: ["vim", "notes"], unknown: [] }[front];
  const pid = front === "shell" || front === "script" ? SHELL_PID : 4242;
  const info = { pane_id: "p_1", shell_pid: SHELL_PID, foreground_process_group_id: pid, foreground_processes: [{ pid, name: argv[0]!, argv }] };
  looks.mockReset();
  if (front === "unknown") looks.mockRejectedValue(new Error("herdr did not answer"));
  else looks.mockResolvedValue(info);
  omoLooks.mockResolvedValue({ process_info: front === "unknown" ? undefined : info });
}

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
async function on<T>(name: string, run: () => Promise<T>): Promise<T> {
  Object.defineProperty(process, "platform", { ...platform, value: name });
  try { return await run(); } finally { Object.defineProperty(process, "platform", platform); }
}

const spies = [looks, omoLooks, spyOn(bridge, "piAskActivity").mockResolvedValue("absent"), spyOn(agySelection, "agySelection").mockResolvedValue("first"),
  spyOn(recordCards, "recordRequest").mockResolvedValue(null), spyOn(herdr, "agentGet").mockResolvedValue({} as never)];
afterEach(() => { trustsAnswered.clear(); });
afterAll(() => { for (const spy of spies) spy.mockRestore(); });

const shown = (prompt: InteractivePrompt | null): string | null => (prompt && parsedByPublicPrompt.get(prompt)?.responder) ?? null;

/** One read of a pane, on either platform: this process's own herdr socket is no Windows pipe. */
async function read(agent: string, status: string, screen: string) {
  using _snapshot = spyOn(herdr, "sessionSnapshot").mockResolvedValue({ panes: [{ pane_id: "p_1", agent, agent_status: status }], agents: [], layouts: [] } as never);
  using _screen = spyOn(herdr, "paneRead").mockResolvedValue({ text: screen } as never);
  using _scroll = spyOn(herdr, "paneScrollInfo").mockResolvedValue(null);
  const found = await readPrompt("p_1");
  return { prompt: found.prompt, card: shown(found.prompt), unverified: found.inputUnverified === true };
}

const itself: Front[] = ["agent"];
const all: readonly Front[] = FRONTS;
const none: Front[] = [];
const notIdleShell = FRONTS.filter((front) => front !== "shell");
/** [agent, herdr's status, the screen, its card, in front of what it is offered on Linux, and on Windows]; elsewhere no card at all, a generic one included */
const TABLE: [agent: string, status: string, screen: string, card: string, linux: readonly Front[], windows: readonly Front[]][] = [
  ["omp", "blocked", OMP(TARGETS, 0), "omp-question", itself, all],
  ["omp", "idle", OMP(TARGETS, 0), "omp-question", itself, all],
  ["omp", "blocked", recorded("omp-approval-18.13.2-unicode-narrow"), "omp-approval", itself, all],
  ["omp", "blocked", menu(RESUME), "fallback-keys", itself, all],
  ["pi", "blocked", dialog("Allow?", ALLOW, 0), "pi-question", ["agent", "omo"], all],
  ["pi", "idle", dialog("Allow?", ALLOW, 0), "pi-question", ["agent", "omo"], all],
  ["pi", "blocked", omoFormScreen(), "omo-question", all, all],
  ["pi", "blocked", menu(RESUME), "fallback-keys", ["omo"], ["omo"]],
  ["hermes", "blocked", recorded("hermes-approval/once-120"), "hermes-approval", itself, none],
  ["hermes", "idle", recorded("hermes-approval/once-120"), "hermes-approval", itself, none],
  ["hermes", "blocked", hermesQuestion, "hermes-question", all, all],
  ["hermes", "blocked", menu(RESUME), "fallback-keys", all, all],
  ["kiro", "blocked", kiroApproval, "kiro-approval", itself, all],
  ["kiro", "idle", kiroApproval, "kiro-approval", itself, all],
  ["kiro", "blocked", menu(RESUME), "fallback-keys", all, all],
  ["agy", "blocked", recorded("agy-1.5.6-ask"), "agy-question", notIdleShell, notIdleShell],
  ["agy", "blocked", recorded("agy-1.5.20-trust"), "agy-trust", notIdleShell, notIdleShell],
  ["agy", "blocked", menu(RESUME), "fallback-keys", notIdleShell, notIdleShell],
  ["devin", "blocked", recorded("devin-3000.12.43-trust"), "devin-trust", notIdleShell, notIdleShell],
  ["devin", "idle", recorded("devin-3000.12.43-trust"), "devin-trust", notIdleShell, notIdleShell],
  ["devin", "blocked", menu(RESUME), "fallback-keys", notIdleShell, notIdleShell],
];

describe("a card is offered only while its agent has the keyboard", () => {
  test.each(TABLE)("%s, %s", async (agent, status, screen, name, linux, windows) => {
    for (const [os, offered] of [["linux", linux], ["win32", windows]] as const) for (const front of FRONTS) {
      inFront(agent, front);
      const found = await on(os, () => read(agent, status, screen));
      const card = offered.includes(front) ? name : null;
      // omp alone says its input is unverified: the screen can still hold a draft of its form
      expect([os, front, found.card, found.unverified]).toEqual([os, front, card, agent === "omp" && card === null]);
    }
  });

  test("a trust answered before is told apart before agy, Devin and pi are looked at, and after omp, Hermes and Kiro are", async () => {
    for (const [agent, screen, trustFirst] of [
      ["omp", OMP(TARGETS, 0), false], ["hermes", recorded("hermes-approval/once-120"), false], ["kiro", kiroApproval, false],
      ["agy", recorded("agy-1.5.20-trust"), true], ["devin", recorded("devin-3000.12.43-trust"), true], ["pi", dialog("Allow?", ALLOW, 0), true],
    ] as const) await on("linux", async () => {
      inFront(agent, "agent");
      const { prompt } = await read(agent, "blocked", screen);
      // this very card was just answered: it is not offered again
      trustsAnswered.set("p_1", { content: contentId(prompt)!, at: Date.now() });
      inFront(agent, "agent");
      expect([agent, (await read(agent, "blocked", screen)).card, looks.mock.calls.length]).toEqual([agent, null, trustFirst ? 0 : 1]);
      // another was, and a shell is in front now
      trustsAnswered.set("p_1", { content: "another card", at: Date.now() });
      inFront(agent, "shell");
      expect([agent, (await read(agent, "blocked", screen)).card, trustsAnswered.has("p_1")]).toEqual([agent, null, !trustFirst]);
    });
  });
});

describe("an answer sends no key once a shell has the keyboard", () => {
  test.skipIf(process.platform === "win32").each([
    ["omp", OMP(TARGETS, 0)], ["pi", dialog("Allow?", ALLOW, 0)], ["hermes", recorded("hermes-approval/once-120")], ["kiro", kiroApproval],
    ["agy", recorded("agy-1.5.20-trust")], ["devin", recorded("devin-3000.12.43-trust")],
  ])("%s", async (agent, screen) => {
    await withPane(agent, "blocked", screen, async (pane) => {
      inFront(agent, "agent");
      const prompt = (await card())!;
      for (const front of ["shell", ...agent === "agy" || agent === "devin" ? [] : ["script", "program", "unknown"]] as Front[]) {
        inFront(agent, front);
        expect([front, await answer(prompt.id, { option_index: 0 })]).toEqual([front, { status: 409, code: "prompt_changed" }]);
        expect(pane.sent).toEqual([]);
      }
      inFront(agent, "agent");
      expect(await answer((await card())!.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent.length).toBeGreaterThan(0);
    });
  });
});

describe("the look right before each key", () => {
  const look = (agent: string, signal = new AbortController().signal) => beforeKey("p_1", agent, signal).then(() => true, () => false);

  test.each(["omp", "pi", "hermes", "kiro", "agy", "devin", "claude"])("%s", async (agent) => {
    for (const os of ["linux", "win32"]) for (const front of FRONTS) {
      inFront(agent, front);
      // omp alone is asked about here; pi's own look is the answer's (prompt-answer.ts)
      const asked = agent === "omp" && os === "linux";
      expect([os, front, await on(os, () => look(agent)), looks.mock.calls.length]).toEqual([os, front, !asked || front === "agent", asked ? 1 : 0]);
    }
  });

  test("omp's ends with the answer's deadline, and sends nothing then", async () => {
    looks.mockReset();
    looks.mockReturnValue(new Promise(() => undefined));
    const deadline = new AbortController();
    const looked = on("linux", () => look("omp", deadline.signal));
    deadline.abort();
    expect(await looked).toBe(false);
  });
});
