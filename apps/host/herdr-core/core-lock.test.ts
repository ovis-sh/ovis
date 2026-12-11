import { afterEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { HcConnection } from "../../../packages/hc/connection.ts";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";
import { coreLockPath, parseServer, refusalText, SERVER_DOC, ServerRecord, serverUrl, takeCoreLock } from "./core-lock.ts";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

function folder(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "core-lock-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function line(core: FakeHcCore): HcConnection {
  const hc = new HcConnection(() => core.transport());
  cleanups.push(() => hc.close());
  return hc;
}

it.skipIf(process.platform === "win32")("names one lock file for every spelling of one socket, beside it", () => {
  const dir = folder();
  mkdirSync(join(dir, "run"));
  symlinkSync(join(dir, "run"), join(dir, "linked"));
  const socket = join(dir, "run", "hc.sock");
  const spellings = [socket, join(dir, "linked", "hc.sock"), relative(process.cwd(), socket)];
  expect(new Set(spellings.map((spelling) => coreLockPath(spelling, "linux")))).toEqual(new Set([`${socket}.ovis-server.lock`]));
});

it.skipIf(process.platform === "win32")("makes the socket's folder for a core that is not started yet", () => {
  const socket = join(folder(), "not-yet", "herdr-core", "s.sock");
  expect(coreLockPath(socket, "linux")).toBe(`${socket}.ovis-server.lock`);
});

it("names a Windows pipe's lock in the user's folder, one for every case of its name", () => {
  const env = { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" };
  const lock = coreLockPath("\\\\.\\pipe\\herdr-core-u-default.sock", "win32", env);
  expect(lock).toStartWith("C:\\Users\\u\\AppData\\Local\\Ovis\\core-locks\\");
  expect(coreLockPath("\\\\.\\PIPE\\Herdr-Core-U-Default.sock", "win32", env)).toBe(lock);
});

it("lets one holder have the core's lock at a time, and the next take it once it let go", () => {
  const lock = join(folder(), "hc.sock.ovis-server.lock");
  const release = takeCoreLock(lock);
  expect(release).not.toBeNull();
  expect(takeCoreLock(lock)).toBeNull();
  release!();
  const next = takeCoreLock(lock);
  expect(next).not.toBeNull();
  next!();
});

it("says which Ovis holds the core and where to open it, or how to go on when its record names none", () => {
  expect(refusalText({ pid: 7, state: "/s", desktop: true, url: "http://[::1]:7420" }, "/run/hc.sock", "/run/hc.sock.ovis-server.lock"))
    .toBe("Another Ovis already serves this herdr-core (/run/hc.sock): the Ovis app (pid 7, state folder /s), open at http://[::1]:7420. Close it to serve the core from this one, or open that one");
  expect(refusalText(null, "/run/hc.sock", "/run/hc.sock.ovis-server.lock"))
    .toBe("Another Ovis already serves this herdr-core (/run/hc.sock; it holds /run/hc.sock.ovis-server.lock): close it to serve the core from this one, or open that one");
});

it("opens a server listening on a wildcard at loopback, and an IPv6 address in brackets", () => {
  expect([serverUrl("0.0.0.0", 1), serverUrl("::", 2), serverUrl("::1", 3), serverUrl("fd7a::5", 4), serverUrl("127.0.0.1", 5)])
    .toEqual(["http://127.0.0.1:1", "http://127.0.0.1:2", "http://[::1]:3", "http://[fd7a::5]:4", "http://127.0.0.1:5"]);
});

it("publishes this server's record over one a killed server left, with its URL once it listens, and clears it at the end", async () => {
  const core = new FakeHcCore();
  core.docs.set(SERVER_DOC, { value: { pid: 1, state: "/old", desktop: false, url: "http://127.0.0.1:1" }, version: 3 });
  const record = new ServerRecord(line(core), { pid: 2, state: "/s", desktop: false });
  await record.publish(null);
  await record.publish("http://127.0.0.1:7420");
  expect(parseServer(core.docs.get(SERVER_DOC)?.value)).toEqual({ pid: 2, state: "/s", desktop: false, url: "http://127.0.0.1:7420" });
  await record.clear();
  expect(core.docs.get(SERVER_DOC)?.value).toBeNull();
});

it("leaves a later server's record when it clears its own", async () => {
  const core = new FakeHcCore();
  const record = new ServerRecord(line(core), { pid: 2, state: "/s", desktop: false });
  await record.publish(null);
  const later = new ServerRecord(line(core), { pid: 3, state: "/t", desktop: false });
  await later.publish(null);
  await record.clear();
  expect(parseServer(core.docs.get(SERVER_DOC)?.value)?.pid).toBe(3);
});
