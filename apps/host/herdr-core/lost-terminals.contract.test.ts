import { expect, it } from "bun:test";
import { join } from "node:path";
import type { Pc } from "../../../next/protocol/v1.ts";
import { coreFolder, IsolatedCore, stoppedCleanly } from "../../../scripts/test-hc.ts";

const HC = process.env["OVIS_TEST_HC_BIN"], TEST_MS = 120_000;

async function until<T>(read: () => Promise<T | undefined>, what: string, ms = 40_000): Promise<T> {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await Bun.sleep(50)) {
    const value = await read();
    if (value !== undefined) return value;
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** What the new screens (next/) are told of the PC as they open. */
async function pcAt(url: string): Promise<Pc | undefined> {
  const answer = await fetch(`${url}/v1/events`).catch(() => null);
  if (!answer?.ok || !answer.body) return undefined;
  let text = "";
  for await (const bytes of answer.body) {
    text += new TextDecoder().decode(bytes);
    const line = /^data: (.*\{"type":"all".*)$/m.exec(text)?.[1];
    if (line === undefined || !text.includes("\n\n")) continue;
    return (JSON.parse(line) as { entities: { kind: string }[] }).entities.find(({ kind }) => kind === "pc") as Pc | undefined;
  }
  return undefined;
}

// Ovis opens its terminals so that a shell comes back in the place of a lost program: nothing of herdr-core tells of the loss then
it.skipIf(!HC || process.platform === "win32")("terminals that were lost while no page was open are told of once somebody opens one, though each has a shell again", async () => {
  const folder = coreFolder(), { root } = folder, env = { ...folder.env, SHELL: "/bin/sh" }, core = new IsolatedCore(HC!, { root, env });
  await core.start();
  const port = 20_000 + Math.floor(Math.random() * 40_000), url = `http://127.0.0.1:${port}`;
  const server = Bun.spawn([process.execPath, join(import.meta.dir, "../index.ts")], {
    env: { ...env, HOST: "127.0.0.1", PORT: String(port), OVIS_STATE_DIR: join(root, "ovis-state"), OVIS_RUNTIME: "herdr-core", OVIS_HC_BIN: HC!, OVIS_HC_ENV: JSON.stringify(env) }, stdin: "ignore", stdout: "ignore", stderr: "ignore",
  });
  try {
    const hc = async (...args: string[]) => JSON.parse((await core.hc(args)).out) as Record<string, unknown>;
    const { address, pid } = await hc("run", "--bg", "--no-parent", "--keep", "sleep", "600") as { address: string; pid: number };
    expect(await until(async () => await pcAt(url).then((pc) => pc?.version ? pc : undefined), "the server")).not.toHaveProperty("lost");
    const begun = Date.now(), { holder } = await hc("server", "status") as { holder: { pid: number } };
    process.kill(holder.pid, "SIGKILL");
    await until(async () => { const now = await hc("get", address); return now["pid"] && now["pid"] !== pid && !now["reason"] ? now : undefined; }, "a shell in its place");
    expect((await pcAt(url))?.lost).toBeWithin(begun, Date.now() + 1);
    core.pids = (await hc("server", "status") as { pid: number; holders: { pid: number }[] }).holders.map((one) => one.pid).concat(core.pids);
  } finally {
    server.kill();
    await server.exited;
    expect(stoppedCleanly(await core.stop())).toBe(true);
  }
}, TEST_MS);
