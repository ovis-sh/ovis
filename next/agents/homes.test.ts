import { Database } from "bun:sqlite";
import { afterAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { records as claude } from "./claude/records.ts";
import { records as codex } from "./codex/records.ts";
import { homedir, homesFor } from "./homes.ts";

const root = mkdtempSync(join(tmpdir(), "homes-")), work = join(root, "a second one"), started: Bun.Subprocess[] = [];
afterAll(() => { for (const one of started) one.kill(); rmSync(root, { recursive: true, force: true }); });
/** A program that was started with this besides. */
const program = (env: Record<string, string>): { pid: number; argv: string[] } => {
  const one = Bun.spawn(["sleep", "30"], { env: { HOME: homedir(), PATH: process.env["PATH"], ...env } });
  started.push(one);
  return { pid: one.pid, argv: ["sleep", "30", JSON.stringify(env)] };
};
const put = (path: string, text = ""): string => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); return path; };

it.skipIf(process.platform === "win32")("looks for what an agent keeps in the folder that its process was given, and in all that are known where nobody tells", async () => {
  const usual = join(homedir(), ".agent"), of = (...programs: { pid: number; argv: string[] }[]) => homesFor({ processes: programs }, ".agent", "AGENT_HOME");
  expect(await of(program({ AGENT_HOME: work, LATER: "1" }))).toEqual([work]);
  expect(await of(program({}))).toEqual([usual]);
  // one that is started again is given what the server has
  expect(await homesFor({ processes: [], past: true }, ".agent", "AGENT_HOME")).toEqual([usual]);
  const over = Bun.spawn(["true"]);
  await over.exited;
  process.env["AGENT_HOME"] = join(root, "the server's");
  try { expect(await of({ pid: over.pid, argv: ["true"] })).toEqual([process.env["AGENT_HOME"], usual]); } finally { delete process.env["AGENT_HOME"]; }
});

it.skipIf(process.platform === "win32")("finds the records of a second account, and of a folder whose letters a Mac takes apart", async () => {
  const folder = "/home/u/작업", there = { folder: folder.normalize("NFD"), session: null };
  const said = put(join(work, "projects/-home-u---/a.jsonl"), "{}\n");
  expect(await claude.of({ ...there, processes: [program({ CLAUDE_CONFIG_DIR: work })] })).toEqual([said]);
  const id = "01a2a8d5-814c-7e90-9128-e86b1ea337f7", rollout = put(join(work, `sessions/2026/12/25/rollout-${id}.jsonl`)), list = new Database(join(work, "state_5.sqlite"));
  list.run("CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, source TEXT, archived INTEGER, updated_at INTEGER)");
  const add = (id: string, path: string, at: number): void => { list.run("INSERT INTO threads VALUES (?, ?, '/shop', 'Build the shop', 'cli', 0, ?)", [id, path, at]); };
  add(id, rollout, 5);
  expect(await codex.of({ ...there, processes: [program({ CODEX_HOME: work })] })).toEqual([rollout]);
  // of many the one that its command names stays, and stands where its time puts it
  const newer = Array.from({ length: 50 }, (_, at) => put(join(work, `sessions/2026/12/26/${at}.jsonl`)));
  for (const [at, path] of newer.entries()) add(`${at}`, path, 10 + at);
  const { pid } = program({ CODEX_HOME: work }), all = await codex.of({ folder: "/shop", session: null, processes: [{ pid, argv: ["codex", "resume", id] }] });
  expect([all.length, all[0], all.at(-1)]).toEqual([40, newer.at(-1), rollout]);
  list.close();
  expect(await codex.about(rollout)).toEqual({ resume: id, folder: "/shop", title: "Build the shop", at: 5_000 });
});
