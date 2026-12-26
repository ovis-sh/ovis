/**
 * A paid check of question cards (packages/protocol/ask.ts) with each agent that can be a Collie, on a disposable
 * herdr-core host it starts itself (native-matrix-host.ts). Without --live nothing starts. For each agent it opens a
 * page's connection, calls a Collie with the first message a page gives one and a task that needs one decision, answers
 * the card as a person's page does, and reads whether the answer reached the conversation and the agent acted on it.
 * Where Ovis does not type the first message it does what a person does next: Send now for one it held, Chat's box for
 * one it refused. One JSON row for each agent: its `outcome` is `works` only when the file of the pressed answer is there.
 *
 * Its test PC needs what native-agents-live.ts lists: each agent signed in, OVIS_MATRIX_FOLDER (an empty folder each
 * agent already trusts), the Ovis workspace skill, and for Pi `bun scripts/install-pi-integration.ts`.
 *
 * bun scripts/asks-live.ts --agent claude,agy,pi [--untold] [--args JSON] [--keep] --live
 * --untold: leave out the sentence that tells a Collie to use a card (lib/collie.ts collieMessage).
 * --args: more arguments for each agent's launch, a JSON array.
 * --keep: after an agent's row, leave its scratch host running for a look until Ctrl+C, then stop it as usual.
 */
import { readdirSync } from "node:fs";
import { ASK_AGENTS, ASKS_PATH, type Ask } from "../packages/protocol/ask.ts";
import { TASK_AGENTS, type TaskAgent } from "../packages/protocol/native-task.ts";
import type { NativeClient } from "../packages/sdk/core.ts";
import { ownHost } from "./native-matrix-host.ts";
import { refuseHeavyHere } from "./no-heavy-here.ts";

const ROLE = "You are the Collie of this project. Split the work, hand each part to an agent in its own worktree or tab, and check what comes back. Ask me only what I have to decide. Ask me before you delete anything that loses work, deploy or spend money.";
const CARD = "When you ask me, use an Ovis question card, not your own question tool. ovis sdk guide orchestration says how.";
const WORDS = "Before anything else, ask me whether the new file is named alpha or beta: only I can decide that. After my answer, create an empty file with that name and the extension .txt in this folder, then stop. Hand nothing to another agent for this.";
const ASK_MS = 360_000, ACT_MS = 180_000, POLL_MS = 1_500;

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string) => { const at = args.indexOf(name); return at < 0 ? undefined : args[at + 1]; };
const agents = (value("--agent") ?? TASK_AGENTS.join()).split(",").filter((agent): agent is TaskAgent => TASK_AGENTS.some(known => known === agent));
if (!flag("--live") || agents.length === 0) {
  console.log("bun scripts/asks-live.ts --agent claude,agy,pi [--untold] [--args JSON] [--keep] --live   (paid: starts real agents)");
  process.exit(flag("--live") ? 2 : 0);
}
refuseHeavyHere("question card check");

const launchArgs = value("--args") === undefined ? undefined : JSON.parse(value("--args")!) as string[];
const stop = new AbortController();
process.on("SIGINT", () => stop.abort());
const seconds = (since: number) => Math.round((Date.now() - since) / 100) / 10;
const within = (ms: number) => AbortSignal.timeout(ms);
type Frame = { type?: string } & Record<string, unknown>;
const word = (value: unknown) => typeof value === "string" ? value : "";

async function check(agent: TaskAgent): Promise<void> {
  const host = await ownHost("herdr-core", process.env["OVIS_MATRIX_FOLDER"], stop.signal);
  const url = host.url!;
  const pc = host.client as unknown as NativeClient;
  /** As a person's page asks: no SDK caller's header. */
  const page = async (path: string, body?: unknown) => {
    const response = await fetch(url + path, body === undefined ? { signal: within(20_000) }
      : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: within(90_000) });
    return { status: response.status, body: await response.json().catch(() => null) as Record<string, unknown> | null };
  };
  // a folder the operator named is one for every agent of the run: a file an earlier one left is not this one's
  const there = new Set(readdirSync(host.folder).filter(name => name.endsWith(".txt")));
  const told = !flag("--untold") && ASK_AGENTS[agent] === "work";
  const row: Record<string, unknown> = { agent, cards: ASK_AGENTS[agent], told };
  const prompts: string[] = [];
  const frames: Frame[] = [];
  let closeSocket = () => {};
  let screen: () => Promise<string | undefined> = async () => undefined;
  try {
    const made = await pc.workspaces.create({ cwd: host.folder, label: `asks ${agent}`, agent: null, signal: stop.signal });
    // a page's connection: a first message is typed by itself only for the page that asked for it (apps/host/core/pending.ts)
    const socket = new WebSocket(`${url.replace(/^http/, "ws")}/ws`);
    closeSocket = () => socket.close();
    socket.addEventListener("message", event => { frames.push(JSON.parse(String(event.data)) as Frame); });
    const frame = async (found: (frame: Frame) => boolean, ms: number) => {
      for (const deadline = Date.now() + ms; Date.now() < deadline; await Bun.sleep(50)) { const got = frames.find(found); if (got) return got; }
      return undefined;
    };
    const connection = (await frame(got => got.type === "snapshot" && typeof got["connection"] === "string", 30_000))?.["connection"];
    if (typeof connection !== "string") { row["outcome"] = "no_page_connection"; return; }
    const began = Date.now();
    const tab = await page("/api/tab/create", { workspace_id: made.workspace_id, cwd: host.folder, label: "collie", agent: { kind: agent, ...(launchArgs && { args: launchArgs }) }, collie: true,
      first_message: `${ROLE}${told ? ` ${CARD}` : ""}\n\n${WORDS}`, first_message_connection: connection });
    const pane = tab.body?.["pane_id"] as string | undefined;
    row["called"] = tab.status;
    row["first_message"] = tab.body?.["first_message"] ?? null;
    row["agent_started"] = tab.body?.["agent_started"] ?? null;
    if (tab.body?.["error"]) row["launch_error"] = tab.body["error"];
    row["called_s"] = seconds(began);
    if (!pane) { row["outcome"] = "collie_not_called"; row["answer"] = tab.body; return; }
    socket.send(JSON.stringify({ type: "attach", pane_id: pane, cols: 160, rows: 45 }));
    const live = pc.sessions.get(pane);
    screen = async () => (await live.terminal.read({ signal: within(5_000) }).catch(() => null))?.text.trimEnd().split("\n").slice(-30).join("\n");
    /** The agent's own menu on the pane, noted once. */
    const shownNow = async () => {
      const shown = await live.prompt({ signal: within(5_000) }).then(answer => answer.prompt, () => null);
      if (!shown) return null;
      const said = `${shown.kind}: ${shown.title} | ${shown.question} | ${shown.options.map(option => option.label).join(" / ")}`;
      if (prompts.at(-1) !== said) prompts.push(said);
      return { ...shown, said };
    };
    /** A trust or permission menu: the option that lets the agent go on, never one that ends or refuses it. */
    const pass = async (shown: { id: string; options: { label: string }[] }) => {
      const yes = shown.options.findIndex(option => /^\W*(yes|allow|approve|trust|proceed|continue)/i.test(option.label));
      if (yes >= 0) await live.answer({ prompt_id: shown.id, option_index: yes }, { signal: within(20_000) }).catch(() => {});
    };
    const isCollie = async () => (((await page("/api/session").catch(() => null))?.body?.["snapshot"] as Record<string, unknown> | undefined)?.["collies"] as string[] | undefined ?? []).includes(pane);

    /** The first message as the page is told of it: its states in order, a refusal with its code. */
    const firstStates = () => {
      const said: string[] = [];
      for (const got of frames) {
        if (got.type !== "pending-messages" || got["pane_id"] !== pane) continue;
        for (const message of (got["messages"] as { state?: string; error?: { code?: string; message?: string } }[] | undefined) ?? []) {
          const state = `${message.state}${message.error?.code ? `:${message.error.code}: ${message.error.message?.slice(0, 110)}` : ""}`;
          if (said.at(-1) !== state) said.push(state);
        }
        if (((got["messages"] as unknown[] | undefined) ?? []).length === 0 && said.length && said.at(-1) !== "gone") said.push("gone");
      }
      return said;
    };
    /** Antigravity's folder trust, which no card shows: its first line is the answer that goes on. */
    const trust = async () => {
      const text = await screen();
      if (!text || !/Do you trust the contents of this project\?/.test(text) || !/> Yes, I trust this folder/.test(text)) return false;
      if (prompts.at(-1) !== "screen: folder trust") prompts.push("screen: folder trust");
      await live.terminal.keys(["enter"], { signal: within(10_000) }).catch(() => {});
      return true;
    };

    let ask: Ask | undefined, typedByPerson = false, rested = 0;
    const presses: string[] = [];
    for (const deadline = Date.now() + ASK_MS; Date.now() < deadline && !stop.signal.aborted; await Bun.sleep(POLL_MS)) {
      ask = ((await page(ASKS_PATH).catch(() => null))?.body?.["asks"] as Ask[] | undefined)?.[0];
      if (ask) break;
      if (row["collie_s"] === undefined && await isCollie()) row["collie_s"] = seconds(began);
      const shown = await shownNow();
      if (!shown) {
        if (await trust()) continue;
        // a first message Ovis did not type, with its agent at rest: what a person does next. One it held is sent with the
        // page's Send now (up to four presses); one it refused is sent as Chat's box sends, to the conversation shown
        const first = tab.body?.["first_message"] as { id?: string; held?: string; error?: unknown } | null | undefined;
        const held = !!first?.id && (!!first.held || !!firstStates().at(-1)?.startsWith("held"));
        if ((!held && !first?.error) || typedByPerson || presses.length >= 4) continue;
        const me = (await pc.sessions.list({ signal: within(10_000) }).catch(() => [])).find(session => session.paneId === pane);
        if (me?.status !== "idle" || ++rested % 6 !== 0) continue;
        if (held) {
          const id = presses.length + 1;
          socket.send(JSON.stringify({ type: "pending-action", id, pane_id: pane, pending_id: first!.id, action: "steer" }));
          const answer = await frame(got => got.type === "pending-result" && got["id"] === id, 60_000);
          presses.push(`${seconds(began)}s: ${answer?.["ok"] === true ? "ok" : `${word(answer?.["code"]) || "no answer"}: ${word(answer?.["message"]).slice(0, 90)}`}`);
          row["send_now"] = presses;
        } else if (me.target) {
          typedByPerson = true;
          row["person_sent_s"] = seconds(began);
          row["person_sent"] = await live.send(`${ROLE}${told ? ` ${CARD}` : ""}\n\n${WORDS}`, { target: me.target, signal: within(60_000) })
            .then(() => "ok", (error: unknown) => error instanceof Error ? error.message : String(error));
        }
        continue;
      }
      // the agent's own question about the file is what a card replaces: that is the finding, not a menu to pass
      if (/alpha|beta/i.test(shown.said)) { row["outcome"] = "own_question_tool"; break; }
      await pass(shown);
    }
    row["collie"] = await isCollie();
    row["first"] = firstStates();
    const me = (await pc.sessions.list({ signal: within(10_000) }).catch(() => [])).find(session => session.paneId === pane);
    row["status"] = me?.status ?? null;
    row["bound"] = !!me?.target;
    row["target_refusal"] = me?.targetRefusal ?? null;
    if (!ask) { row["outcome"] ??= "no_card"; return; }
    row["asked_s"] = seconds(began);
    row["question"] = ask.question;
    row["choices"] = ask.choices.map(choice => choice.label);
    // the last answer, which is never the recommended one: an agent that acts on its own guess does not pass
    const choice = ask.choices.length - 1;
    const pressed = Date.now();
    const answered = await page(`${ASKS_PATH}/answer`, { id: ask.id, rev: ask.rev, choice });
    row["answer_status"] = answered.status;
    if (answered.status !== 200) { row["outcome"] = "answer_refused"; row["answer"] = answered.body; return; }
    let state = "";
    for (const deadline = Date.now() + 60_000; Date.now() < deadline && !stop.signal.aborted; await Bun.sleep(300)) {
      const now = ((await page(`${ASKS_PATH}?id=${ask.id}`)).body?.["asks"] as Ask[] | undefined)?.[0];
      state = now?.state ?? "gone";
      row["reason"] = now?.reason;
      if (state !== "sending" && state !== "open") break;
    }
    row["state"] = state;
    row["delivered_s"] = seconds(pressed);
    if (state !== "delivered") { row["outcome"] = "not_delivered"; return; }
    // the name in the pressed answer, whatever else its label says
    const picked = /alpha|beta/.exec(ask.choices[choice]!.label.toLowerCase())?.[0];
    const files = () => readdirSync(host.folder).filter(name => name.endsWith(".txt") && !there.has(name));
    for (const deadline = Date.now() + ACT_MS; Date.now() < deadline && files().length === 0 && !stop.signal.aborted; await Bun.sleep(POLL_MS)) {
      const shown = await shownNow();
      if (shown) await pass(shown);
    }
    row["files"] = files();
    row["acted_s"] = seconds(pressed);
    row["outcome"] = picked !== undefined && files().some(name => name.toLowerCase() === `${picked}.txt`) ? "works" : files().length ? "wrong_file" : "answer_not_acted_on";
  } catch (error) {
    row["outcome"] = "error";
    row["error"] = error instanceof Error ? error.message : String(error);
  } finally {
    row["prompts"] = prompts;
    if (row["outcome"] !== "works") row["screen"] = await screen().catch(() => undefined);
    closeSocket();
    if (flag("--keep") && !stop.signal.aborted) {
      console.log(JSON.stringify({ ...row, kept: { url, scratch: host.scratch, until: "Ctrl+C" } }));
      await new Promise<void>(done => stop.signal.addEventListener("abort", () => done(), { once: true }));
      console.log(JSON.stringify({ agent, left: await host.close() }));
    } else {
      row["left"] = await host.close();
      console.log(JSON.stringify(row));
    }
  }
}

for (const agent of agents) if (!stop.signal.aborted) await check(agent);
