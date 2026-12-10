import { afterEach, describe, expect, it } from "bun:test";
import { endLeftovers, findLeftovers, leftoverReport, parseStat, RUN_TOKEN } from "./test-leftovers.ts";

// no process group has this number: Linux pids stop at 2^22
const NO_GROUP = 2 ** 30;
const started: Bun.Subprocess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) child.kill("SIGKILL");
});

function detachedSleep(token: string | null): Bun.Subprocess {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env[RUN_TOKEN];
  if (token !== null) env[RUN_TOKEN] = token;
  const child = Bun.spawn(["sleep", "30"], { env, detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  started.push(child);
  return child;
}

describe("parseStat", () => {
  it("reads the state and group past a command name that holds a parenthesis and spaces", () => {
    expect(parseStat(42, "42 (a) b (c) S 1 777 777 0 -1 4194560")).toEqual({ pid: 42, state: "S", group: 777 });
  });
});

describe.skipIf(process.platform !== "linux")("on Linux", () => {
  it("finds a detached child, which left the group, by the run's token and names its pid and command", async () => {
    const token = `leftovers-test-${crypto.randomUUID()}`;
    const child = detachedSleep(token);
    expect(await findLeftovers(NO_GROUP, token)).toEqual([{ pid: child.pid, command: "sleep 30" }]);
  });

  it("passes over a process that neither is in the group nor carries the token", async () => {
    const child = detachedSleep(null);
    expect((await findLeftovers(NO_GROUP, `leftovers-test-${crypto.randomUUID()}`)).map(({ pid }) => pid)).not.toContain(child.pid);
  });

  it("finds a process of the group with no token", async () => {
    const child = detachedSleep(null);
    expect(await findLeftovers(child.pid, `leftovers-test-${crypto.randomUUID()}`)).toEqual([{ pid: child.pid, command: "sleep 30" }]);
  });

  it("ends what is still running after the grace and reports it", async () => {
    const token = `leftovers-test-${crypto.randomUUID()}`;
    const child = detachedSleep(token);
    const left = await endLeftovers(NO_GROUP, token, 0);
    expect(left).toEqual([{ pid: child.pid, command: "sleep 30" }]);
    await child.exited;
    expect(child.signalCode).toBe("SIGKILL");
    expect(leftoverReport(left)).toContain(`pid ${child.pid}: sleep 30`);
  });

  it("does not report a process that ends by itself within the grace", async () => {
    const token = `leftovers-test-${crypto.randomUUID()}`;
    const child = detachedSleep(token);
    const ending = endLeftovers(NO_GROUP, token, 30_000);
    child.kill("SIGTERM");
    expect(await ending).toEqual([]);
    await child.exited;
    expect(child.signalCode).toBe("SIGTERM");
  });
});
