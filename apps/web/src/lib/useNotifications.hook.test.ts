import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { act, createElement } from "react";
import { DEFAULT_ALERTS } from "../../../../packages/protocol/notify-policy.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { ensurePushSubscription } from "./push.ts";
import { useNotificationSwitch } from "./useNotifications.ts";

const PC = "https://app.test/s/0123456789abcdef0123456789abcdef/";
const OTHER_PC = "https://app.test/s/fedcba9876543210fedcba9876543210/";

/** One PC's worker in a stand-in browser: `endpoint` is its live subscription. */
class Worker {
  endpoint: string | null = null;
  made = 0;
  /** what stands between the browser's answer and the end of the subscription */
  beforeAnswer: () => Promise<void> = async () => {};
  ends = true;
  constructor(readonly scope: string) {}
  readonly #subscription = (endpoint: string, key: ArrayBuffer) => ({
    endpoint, options: { applicationServerKey: key }, toJSON: () => ({ endpoint, keys: { p256dh: "p", auth: "a" } }),
    unsubscribe: async () => { if (!this.ends) return false; this.endpoint = null; return true; },
  });
  readonly pushManager = {
    getSubscription: async () => {
      const endpoint = this.endpoint;
      await this.beforeAnswer();
      return endpoint === null ? null : this.#subscription(endpoint, KEY.slice().buffer);
    },
    subscribe: async () => this.#subscription(this.endpoint = `${this.scope}push/${String(++this.made)}`, KEY.slice().buffer),
  };
}
const KEY = new Uint8Array(65).fill(4);

let page: Page;
let own: Worker, other: Worker, foreign: Worker;
let registrations: string[], removed: string[], pushOn: boolean[];
/** the PC's answer to a registration: a status, or null while it is off */
let answer: number | null;
const saved = { fetch: globalThis.fetch, PushManager: (globalThis as { PushManager?: unknown }).PushManager, Notification: (globalThis as { Notification?: unknown }).Notification };

beforeEach(() => {
  page = openPage();
  [own, other, foreign] = [new Worker(PC), new Worker(OTHER_PC), new Worker("https://app.test/another-app/")];
  [registrations, removed, pushOn, answer] = [[], [], [], 204];
  Object.defineProperty(globalThis.navigator, "serviceWorker", { configurable: true, value: {
    ready: Promise.resolve(own), getRegistration: async () => own, getRegistrations: async () => [own, other, foreign],
  } });
  Object.assign(globalThis, { PushManager: class {}, Notification: { permission: "granted" } });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/push") return Response.json({ public_key: Buffer.from(KEY).toString("base64url") });
    if (url !== "/api/push/subscribe") return new Response(null, { status: 404 });
    const body = JSON.parse(init?.body as string) as { endpoint: string; subscription: { endpoint: string } };
    if (init?.method === "DELETE") { removed.push(body.endpoint); return new Response(null, { status: 204 }); }
    registrations.push(body.subscription.endpoint);
    if (answer === null) throw new TypeError("Failed to fetch");
    return new Response(null, { status: answer });
  }) as typeof fetch;
});
afterEach(async () => {
  jest.useRealTimers();
  await page.close();
  Object.assign(globalThis, saved);
});

function Switch({ alertsOn }: { alertsOn: boolean }) {
  useNotificationSwitch({ updateSettings: () => {}, locked: false, notifications: "granted", setNotifications: () => {}, alerts: DEFAULT_ALERTS, alertsRef: { current: DEFAULT_ALERTS }, alertsOn,
    setPushOn: (value) => { if (typeof value === "boolean") pushOn.push(value); } });
  return null;
}
const settle = async (): Promise<void> => { await act(async () => { for (let turn = 0; turn < 200; turn += 1) await Promise.resolve(); }); };
const show = async (alertsOn: boolean): Promise<void> => { await page.render(createElement(Switch, { alertsOn })); await settle(); };
const comeBack = async (): Promise<void> => {
  Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
  await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
  await settle();
};

describe("alerts turned off", () => {
  it("end on this PC when they were turned off on another PC's page", async () => {
    const endpoint = await ensurePushSubscription();
    await show(false);
    expect(removed).toEqual([endpoint!]);
    expect(own.endpoint).toBeNull();
  });

  it("end for the PCs whose pages are not open, and for nothing else on the site", async () => {
    other.endpoint = foreign.endpoint = "https://push.example/held";
    await show(false);
    expect(other.endpoint).toBeNull();
    expect(foreign.endpoint).not.toBeNull();
  });

  it("end the next time the page is in view where the browser could not end one", async () => {
    other.endpoint = "https://push.example/held";
    other.ends = false;
    await show(false);
    expect(other.endpoint).not.toBeNull();
    other.ends = true;
    await comeBack();
    expect(other.endpoint).toBeNull();
  });

  it("leave another PC alone once they are on again", async () => {
    other.endpoint = "https://push.example/held";
    const asked = Promise.withResolvers<void>();
    other.beforeAnswer = () => asked.promise;
    await show(false);
    await show(true);
    asked.resolve();
    await settle();
    expect(other.endpoint).not.toBeNull();
  });
});

describe("a registration at the start of a page", () => {
  it("that fails leaves alerts on: the PC keeps the subscription and pushes, so the page must not tell the same", async () => {
    await ensurePushSubscription();
    answer = 502;
    await show(true);
    expect(own.endpoint).not.toBeNull();
    expect(pushOn.at(-1)).toBe(true);
  });

  it("that fails for a subscription the PC never had leaves the page to tell, until the PC takes it", async () => {
    jest.useFakeTimers();
    answer = null;
    await show(true);
    expect(pushOn.at(-1)).toBe(false);
    answer = 204;
    await act(async () => { jest.advanceTimersByTime(30_000); });
    await settle();
    expect(registrations).toHaveLength(2);
    expect(pushOn.at(-1)).toBe(true);
  });

  it("is made again when the page is back in view, if it failed", async () => {
    answer = 400;
    await show(true);
    expect(pushOn.at(-1)).toBe(false);
    answer = 204;
    await comeBack();
    expect(pushOn.at(-1)).toBe(true);
    await comeBack();
    expect(registrations).toHaveLength(2);
  });

  it("counts as off where the PC calls the subscription retired and the browser keeps it", async () => {
    await ensurePushSubscription();
    own.ends = false;
    const answered = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => url === "/api/push/subscribe" && init?.method === "POST"
      ? Response.json({ error: { code: "subscription_gone", message: "retired" } }, { status: 410 }) : answered(url, init)) as typeof fetch;
    await show(true);
    expect(pushOn.at(-1)).toBe(false);
  });

  it("is made again when another PC's page ended the subscription meanwhile", async () => {
    await show(true);
    own.endpoint = null;
    await comeBack();
    expect(own.endpoint).not.toBeNull();
    expect(registrations.at(-1)).toBe(own.endpoint!);
  });
});
