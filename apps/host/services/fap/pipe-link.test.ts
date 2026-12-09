import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Delivered } from "../../../../packages/fap-link/link.ts";
import { type ChildPipe, spawnLinkServe } from "./link-serve.ts";
import { LinkError, pipeLink } from "./pipe-link.ts";

const fake = fileURLToPath(new URL("./link-serve.fake.ts", import.meta.url));
const UUID = "00000000-0000-7000-8000-0000000000c1";

function start(argv: readonly string[] = [process.execPath, fake], env: Record<string, string> = {}): ChildPipe {
  const dir = mkdtempSync(join(tmpdir(), "fap-pipe-"));
  const child = spawnLinkServe(argv, { env: { ...process.env, ...env }, cwd: dir });
  if ("reason" in child) throw new Error(child.detail);
  void child.exited.finally(() => rmSync(dir, { recursive: true, force: true }));
  return child;
}

describe("the Link over a link serve child", () => {
  it("round-trips hello, calls and a stream through a child process, and the child ends on close", async () => {
    const child = start();
    const link = pipeLink(child);

    expect(await link.hello()).toMatchObject({ link: 1, ops: ["thread_create", "thread_list", "thread_send"], access: "operate", skill_head: "fake" });
    expect(await link.call("thread_list", {})).toMatchObject({ kind: "ok", threads: [{ thread: UUID, name: "codex-c1" }] });
    // the fake refuses a thread op sent without its selector or env_given, as a host does
    expect(await link.call("thread_send", { thread: UUID, message: "hi" })).toEqual({ kind: "ok", thread: UUID, turn_id: "t0002", status: "queued" });

    const seen: Delivered[] = [];
    for await (const event of link.subscribe({ thread: UUID, replay: true })) seen.push(event);
    expect(seen.map((event) => event.kind)).toEqual(["cursor", "turn_started", "assistant", "turn_ended"]);
    expect(seen[2]).toMatchObject({ seq: 2, text: "héllo 🌍" });

    await link.close();
    expect(await child.exited).toBe(0);
    expect(await link.call("thread_list", {})).toMatchObject({ kind: "error", error: { code: "device_unavailable", details: { reason: "link_closed", link: { phase: "not_reached" } } } });
  });

  it("refuses an op the host did not list, naming the host's revision, and keeps serving", async () => {
    const child = start();
    const link = pipeLink(child);
    expect(await link.call("install", { ref: "main" })).toEqual({
      kind: "error", error: { code: "unsupported", message: "The agent host does not answer install.", details: { op: "install", host_revision: "fake" } },
    });
    expect(await link.call("thread_list", {})).toMatchObject({ kind: "ok" });
    await link.close();
    expect(await child.exited).toBe(0);
  });

  it("refuses params that are not an object before anything is sent", async () => {
    const child = start();
    const link = pipeLink(child);
    expect(await link.call("thread_list", [1, 2])).toMatchObject({ kind: "error", error: { code: "invalid_arguments", details: { reason: "params_not_object" } } });
    await link.close();
    expect(await child.exited).toBe(0);
  });

  it("answers hello_failed, not reached, when the child ends without a hello", async () => {
    const child = start([process.execPath, "-e", "process.exit(2)"]);
    const link = pipeLink(child);
    expect(await link.call("thread_list", {})).toMatchObject({ kind: "error", error: { code: "device_unavailable", details: { reason: "hello_failed", link: { phase: "not_reached", route: "pipe" } } } });
    expect(link.hello()).rejects.toBeInstanceOf(LinkError);
    expect(await child.exited).toBe(2);
    await link.close();
  });

  it("ends a stream whose pipe was lost by throwing link_lost", async () => {
    const child = start();
    const link = pipeLink(child);
    await link.hello();
    child.kill();
    let thrown: unknown;
    try {
      for await (const event of link.subscribe({ thread: UUID })) expect(event.kind).toBeString();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(LinkError);
    expect((thrown as LinkError).error.code).toBe("device_unavailable");
    await link.close();
  });

  it("takes a pipe that sent nothing back for a call's whole deadline for stalled, and ends it", async () => {
    const child = start([process.execPath, fake], { FAKE_MODE: "stall" });
    const link = pipeLink(child, { callMs: 300 });
    await link.hello();
    expect(await link.call("thread_list", {})).toMatchObject({ kind: "error", error: { details: { reason: "delivery_unknown", lost: "ended" } } });
    expect(await child.exited).not.toBe(0);
    await link.close();
  });
});
