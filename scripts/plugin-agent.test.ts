import { expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

it.each([
  { how: "--params", words: ["--params", '{"thread":"t42","message":"one task","idempotency_key":"k"}'], stdin: undefined },
  { how: "stdin", words: [], stdin: '{"thread":"t42","message":"one task","idempotency_key":"k"}' },
])("ovis agent call makes one FAP call with its parameters from $how, through the run's private door", async ({ words, stdin }) => {
  const dir = mkdtempSync(join(tmpdir(), "agent-cli-"));
  const socket = join(dir, "broker.sock"), tokenFile = join(dir, "token");
  writeFileSync(tokenFile, "test-only-token");
  const requests: unknown[] = [];
  const server = createServer(s => s.once("data", b => {
    requests.push(JSON.parse(b.toString()));
    s.end(`${JSON.stringify({ kind: "ok", thread: "t42", turn_id: "c1.1" })}\n`);
  }));
  try {
    await new Promise<void>(ready => server.listen(socket, ready));
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "plugin.ts"), "agent", "call", "thread_send", ...words], {
      env: { HOME: dir, PATH: process.env.PATH, OVIS_AGENT_SOCKET: socket, OVIS_AGENT_TOKEN_FILE: tokenFile }, stdin: stdin === undefined ? "ignore" : new Blob([stdin]), stdout: "pipe", stderr: "pipe",
    });
    const output = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    expect(JSON.parse(output)).toEqual({ kind: "ok", thread: "t42", turn_id: "c1.1" });
    expect(requests).toEqual([{ contract: "fap", id: 1, token: "test-only-token", verb: "thread_send", args: { thread: "t42", message: "one task", idempotency_key: "k" } }]);
  } finally { server.close(); rmSync(dir, { recursive: true, force: true }); }
});

it("ovis agent events streams native FAP events through the run's private door", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agent-cli-"));
  const socket = join(dir, "broker.sock"), tokenFile = join(dir, "token");
  writeFileSync(tokenFile, "test-only-token");
  const requests: unknown[] = [];
  const server = createServer(s => s.once("data", b => {
    requests.push(JSON.parse(b.toString()));
    s.end(`${JSON.stringify({ kind: "idle", thread: "t42" })}\n`);
  }));
  try {
    await new Promise<void>(ready => server.listen(socket, ready));
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "plugin.ts"), "agent", "events", "--thread", "t42", "--until-idle", "--from-turn", "c1.1"], {
      env: { HOME: dir, PATH: process.env.PATH, OVIS_AGENT_SOCKET: socket, OVIS_AGENT_TOKEN_FILE: tokenFile }, stdout: "pipe", stderr: "pipe",
    });
    const output = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    expect(JSON.parse(output)).toEqual({ kind: "idle", thread: "t42" });
    expect(requests).toEqual([{ contract: "fap", id: 1, token: "test-only-token", verb: "events", args: { thread: "t42", until_idle: true, from_turn: "c1.1" } }]);
  } finally { server.close(); rmSync(dir, { recursive: true, force: true }); }
});

it("ovis agent rejects legacy fap/1 and ovis-harness/0 verbs", async () => {
  for (const verb of ["send", "open", "start", "answer", "stop"]) {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, "plugin.ts"), "agent", verb, "t42"], {
      env: { HOME: tmpdir(), PATH: process.env.PATH }, stdout: "pipe", stderr: "pipe",
    });
    const output = await new Response(child.stdout).text();
    expect(await child.exited).toBe(2);
    expect(JSON.parse(output)).toMatchObject({ kind: "error", error: { code: "invalid_arguments" } });
  }
});

it("ovis agent call answers a call Ovis does not offer as unsupported, naming it (FAP spec: Schema)", async () => {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "plugin.ts"), "agent", "call", "thread_retract", "--params", '{"thread":"t42","turn_id":"c1.q1"}'], {
    env: { HOME: tmpdir(), PATH: process.env.PATH }, stdout: "pipe", stderr: "pipe",
  });
  const output = await new Response(child.stdout).text();
  expect(await child.exited).toBe(1);
  expect(JSON.parse(output)).toMatchObject({ kind: "error", error: { code: "unsupported", details: { op: "thread_retract" } } });
});
