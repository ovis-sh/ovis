import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInThisContext } from "node:vm";

import type { AlertPrefs } from "../../../../packages/protocol/notify-policy.ts";
import { startFakePushService, type FakePushService } from "./push.fake.ts";
import type { PushService, PushSubscriptionRecord } from "./push-payload.ts";
import { handlePushRequest } from "./push-requests.ts";
import { createPushService } from "./push.ts";

/** The browser replaces a device's subscription with no Ovis window open: the real service worker
 * (apps/web/public/sw.js) tells the real push routes. */

const WORKER_FILE = join(import.meta.dir, "..", "..", "..", "web", "public", "sw.js");
const startWorker = runInThisContext(`(function (self, fetch) {${readFileSync(WORKER_FILE, "utf8")}\n})`, { filename: WORKER_FILE }) as
  (self: unknown, fetch: (path: string, init: RequestInit) => Promise<Response | null>) => void;
const CHOSEN: AlertPrefs = { input: false, done: "off", language: "ko" };

let stateDir: string;
let fake: FakePushService;
let push: PushService;

beforeEach(async () => {
  stateDir = mkdtempSync(join(tmpdir(), "ovis-push-rotation-"));
  fake = await startFakePushService();
  push = createPushService({ loopbackHttp: true, stateDir });
  push.subscribe(fake.subscription, CHOSEN, "phone");
});

afterEach(async () => {
  await fake.stop();
  rmSync(stateDir, { recursive: true, force: true });
});

const stored = (): PushSubscriptionRecord[] => JSON.parse(readFileSync(join(stateDir, "push-subscriptions.json"), "utf8"));
const inBrowser = (subscription: { endpoint: string; keys: unknown }) => ({ endpoint: subscription.endpoint, options: { applicationServerKey: null }, toJSON: () => subscription });

async function rotate(next: { endpoint: string; keys: unknown }, answer: (method: string) => Response | null = () => null): Promise<unknown> {
  const listeners = new Map<string, (event: unknown) => void>();
  const self = {
    registration: { scope: "https://pc.test/" },
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
  };
  startWorker(self, async (path, init) =>
    answer(init.method!) ?? handlePushRequest(new Request(`https://pc.test${path}`, init), path, push, "phone"));
  let work: Promise<unknown> = Promise.resolve();
  listeners.get("pushsubscriptionchange")!({
    oldSubscription: inBrowser(fake.subscription), newSubscription: inBrowser(next), waitUntil: (done: Promise<unknown>) => { work = done; },
  });
  return work.then(() => null, (error: unknown) => error);
}

const replacement = () => ({ ...fake.subscription, endpoint: `${fake.subscription.endpoint}-next` });

it("moves the device's alert choices to the subscription that replaces its old one", async () => {
  expect(await rotate(replacement())).toBeNull();
  expect(stored()).toEqual([{ ...replacement(), alerts: CHOSEN, device_id: "phone" }]);
});

it("keeps the old subscription when the PC did not take the new one", async () => {
  expect(await rotate(replacement(), (method) => method === "POST" ? new Response(null, { status: 502 }) : null)).toBeInstanceOf(Error);
  expect(stored().map(({ endpoint }) => endpoint)).toEqual([fake.subscription.endpoint]);
});

it("keeps a subscription whose keys changed at the same endpoint", async () => {
  const renewed = { ...fake.subscription, keys: { ...fake.subscription.keys, auth: Buffer.alloc(16, 9).toString("base64url") } };
  expect(await rotate(renewed)).toBeNull();
  expect(stored()).toEqual([{ ...renewed, alerts: CHOSEN, device_id: "phone" }]);
});
