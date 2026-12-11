import { expect, it } from "bun:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnHcConnect } from "./hc-connect.ts";

it("says bytes written to `hc connect` were not taken once it exited, and were taken while it reads", async () => {
  // a socket of its own, never the user's core: `true` and `cat` never reach one anyway
  const env = { PATH: process.env["PATH"], HC_SOCKET: join(tmpdir(), `hc-connect-test-${process.pid}.sock`) };
  const ended = spawnHcConnect(Bun.which("true")!, env);
  await ended.exited;
  ended.write(new TextEncoder().encode("a"));
  expect(await ended.taken!()).toBe(false);
  const reading = spawnHcConnect(Bun.which("cat")!, env);
  reading.write(new TextEncoder().encode("b"));
  expect(await reading.taken!()).toBe(true);
  reading.kill();
  await reading.exited;
});
