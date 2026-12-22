/**
 * How soon a page that stayed open is back after its PC (docs/relay.md, "Attempts and the wait" and "Regional relays"): a
 * real relay service, two real relays on this machine in the place of Ovis's, and the page's own transport.
 */
import { afterEach, expect, it } from "bun:test";
import { GLOBAL_RELAY, SEOUL_RELAY } from "../../../packages/protocol/relay-regions.ts";
import { cleanUp, fastClock, FASTER, setUp, until } from "./page-and-pc.test-helpers.ts";

afterEach(cleanUp);

it("through the relay the PC moved to, when its regional relay goes away", async () => {
  const f = setUp({ regional: true });
  const pc = await f.startPc();
  const { code: _code, ...saved } = await pc.offer();
  // a page that signed in, so its session is held for a resume
  (await f.openPage(await pc.offer())).close();
  const page = await f.openPage(saved);
  expect([page.activeRelay, page.resumable]).toEqual([SEOUL_RELAY, true]);
  await f.stopRelay(SEOUL_RELAY);
  expect(await until(() => pc.onlineOn(GLOBAL_RELAY), 20_000)).not.toBeNull();
  expect(await until(() => page.route !== undefined, 5_000)).not.toBeNull();
  expect(page.activeRelay).toBe(GLOBAL_RELAY);
}, 60_000);

it("after its PC was without a network: all along the page waits at the relay, 25 s at a time with a second between", async () => {
  const f = setUp();
  const pc = await f.startPc();
  const { code: _code, ...saved } = await pc.offer();
  (await f.openPage(await pc.offer())).close();
  const page = await f.openPage(saved, fastClock);
  expect(page.resumable).toBe(true);
  f.lasted.length = 0;
  pc.loseNetwork();
  // one whole wait went by, and the next one began
  expect(await until(() => f.lasted.some((ms) => ms * FASTER > 20_000) && f.waitsAt().includes(GLOBAL_RELAY), 15_000)).not.toBeNull();
  pc.findNetwork();
  expect(await until(() => pc.onlineOn(GLOBAL_RELAY), 30_000)).not.toBeNull();
  expect(await until(() => page.route !== undefined, 5_000)).not.toBeNull();
  expect(f.longestWithoutASocket() * FASTER).toBeLessThan(4_000);
}, 60_000);

it("after a restart of Ovis, also a page with no session to resume: it waits at each relay, and not only at one its PC never comes to", async () => {
  const f = setUp();
  const pc = await f.startPc();
  // just paired: its session can't be resumed
  const page = await f.openPage(await pc.offer());
  expect(page.resumable).toBe(false);
  await pc.stop();
  expect(await until(() => f.waitsAt().length === 2, 5_000)).not.toBeNull();
  expect(f.waitsAt()).toEqual([GLOBAL_RELAY, SEOUL_RELAY].sort());
  await f.startPc();
  expect(await until(() => page.route !== undefined, 5_000)).not.toBeNull();
}, 60_000);
