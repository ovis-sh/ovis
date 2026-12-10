import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { holdPresence } from "./presence.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-presence-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function connectAndRead(path: string): Promise<{ opened: boolean; bytes: number }> {
  const ended = Promise.withResolvers<{ opened: boolean; bytes: number }>();
  let bytes = 0;
  let opened = false;
  await Bun.connect({
    unix: path,
    socket: {
      open() { opened = true; },
      data(_socket, chunk) { bytes += chunk.byteLength; },
      close() { ended.resolve({ opened, bytes }); },
      error() { ended.resolve({ opened, bytes }); },
    },
  });
  return ended.promise;
}

describe.skipIf(process.platform === "win32")("herdr-core's presence at its address", () => {
  it("is a socket of its owner's alone that ends every connection without a byte", async () => {
    const path = join(folder(), "herdr-core.sock");
    const presence = await holdPresence(path);
    cleanups.push(() => presence.stop());
    expect(statSync(path).isSocket()).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(await connectAndRead(path)).toEqual({ opened: true, bytes: 0 });
  });

  it("refuses a second presence while the first is there, and replaces a socket file a killed server left", async () => {
    const dir = folder();
    const live = join(dir, "herdr-core.sock");
    const first = await holdPresence(live);
    cleanups.push(() => first.stop());
    await expect(holdPresence(live)).rejects.toThrow(/still listening/);

    const dead = join(dir, "dead.sock");
    const gone = Bun.spawn([process.execPath, "-e", `Bun.listen({ unix: ${JSON.stringify(dead)}, socket: { data() {} } }); console.log("up")`], { stdout: "pipe" });
    cleanups.push(async () => { gone.kill("SIGKILL"); await gone.exited; });
    await gone.stdout.getReader().read();
    gone.kill("SIGKILL");
    await gone.exited;
    expect(existsSync(dead)).toBe(true);
    const replaced = await holdPresence(dead);
    cleanups.push(() => replaced.stop());
    expect(await connectAndRead(dead)).toEqual({ opened: true, bytes: 0 });
  });

  it("leaves no file once stopped", async () => {
    const path = join(folder(), "herdr-core.sock");
    const presence = await holdPresence(path);
    presence.stop();
    expect(existsSync(path)).toBe(false);
  });
});
