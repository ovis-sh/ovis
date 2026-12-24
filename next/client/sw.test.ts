import { beforeEach, expect, it } from "bun:test";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import type { Alert } from "../protocol/v1.ts";

interface Shown { title: string; body: string; tag: string; silent: boolean; actions?: { action: string; title: string }[]; data: { mark?: string }; close(): void; closed: boolean }
type Handler = (event: object) => void;

/** The worker in a browser that shows what it is told, as Chrome does: one alert for each tag. */
let shown: Shown[], handlers: Record<string, Handler>, pages: { url: string; visibilityState: string; focused: boolean; heard: unknown[]; postMessage(said: unknown): void; focus(): Promise<void> }[], opened: string[], asked: { path: string; body: Record<string, unknown> }[], answer: () => Response, told: object | null;
const source = await Bun.file(join(import.meta.dir, "public/sw.js")).text();

beforeEach(() => {
  [shown, handlers, pages, opened, asked, told, answer] = [[], {}, [], [], [], null, () => Response.json({ request: "r", result: "delivered" })];
  const standing = (): Shown[] => shown.filter(({ closed }) => !closed);
  const self = {
    addEventListener: (name: string, handler: Handler) => { handlers[name] = handler; },
    clients: { matchAll: async () => pages, openWindow: async (url: string) => { opened.push(url); } },
    registration: {
      pushManager: { getSubscription: async () => ({ unsubscribe: async () => { opened.push("unsubscribed"); } }), subscribe: async ({ applicationServerKey }: { applicationServerKey: string }) => ({ toJSON: () => ({ endpoint: "https://push/new", keys: { auth: `for ${applicationServerKey}` } }) }) },
      getNotifications: async ({ tag }: { tag?: string } = {}) => standing().filter((one) => tag === undefined || one.tag === tag),
      showNotification: async (title: string, options: Omit<Shown, "title">) => {
        for (const old of standing()) if (old.tag === options.tag) old.closed = true;
        shown.push({ ...options, title, closed: false, close() { this.closed = true; } });
      },
    },
  };
  const ask = async (path: string, { body }: { body: string } = { body: "null" }): Promise<Response> => { asked.push({ path, body: JSON.parse(body) as Record<string, unknown> }); return answer(); };
  runInNewContext(source, { self, URL, crypto, AbortSignal, caches: { open: async () => ({ match: async () => told && Response.json(told) }) }, location: { origin: "https://pc" }, fetch: ask, setTimeout: (go: () => void) => setTimeout(go, 0) });
});

const happen = async (name: string, event: object): Promise<void> => { let done: unknown; handlers[name]!({ ...event, waitUntil: (work: unknown) => { done = work; } }); await done; };
const push = (alert: Alert) => happen("push", { data: { json: () => alert } });
const tap = (at: number, action = "") => happen("notificationclick", { notification: shown[at], action });
const standing = () => shown.filter(({ closed }) => !closed).map(({ tag, body }) => `${tag}: ${body}`);
const call = (tag: string, mark: string): Alert => ({ kind: "call", language: "en", tag, mark, pane: tag, title: "Fix", text: `Run ${mark}?`, question: `q-${mark}`, buttons: [{ option: "0", label: "Yes" }, { option: "2", label: "No" }] });
const over = (tag: string, mark: string): Alert => ({ kind: "over", language: "en", tag, mark });

it("takes back only the call that is over, and shows a push that would leave nothing a word of its own for a while", async () => {
  await push(call("a", "1"));
  await push(call("b", "2"));
  await push(over("a", "1"));
  expect(standing()).toEqual(["b: Run 2?"]);
  // the pane asks something else already, and the word of the first comes late
  await push(call("b", "3"));
  await push(over("b", "2"));
  expect(standing()).toEqual(["b: Run 3?"]);
  await push(over("b", "3"));
  expect(standing()).toEqual([]);
  expect(shown.at(-1)).toMatchObject({ title: "Fix", body: "Answered elsewhere.", silent: true });
  // also where the person had wiped the call away
  await push(over("c", "9"));
  expect(shown.at(-1)).toMatchObject({ body: "Answered elsewhere.", tag: "c", closed: true });
});

it("answers with the button's option, the same request again where nobody replied, and says so when it did not arrive", async () => {
  await push(call("a:1", "1"));
  expect(shown[0]!.actions).toEqual([{ action: "0", title: "Yes" }, { action: "2", title: "No" }]);
  let tries = 0;
  answer = () => { if (++tries === 1) throw new Error("offline"); return Response.json({ request: "r", result: "delivered" }); };
  await tap(0, "2");
  expect(asked).toEqual([1, 2].map(() => ({ path: "/v1/panes/a%3A1/answer", body: { request: asked[0]!.body["request"], question: "q-1", options: ["2"], text: null } })));
  expect(standing()).toEqual([]);
  await push(call("a", "2"));
  answer = () => Response.json({ request: "r", result: "gone", now: null });
  await tap(1, "0");
  expect(standing()).toEqual(["a: The question changed or was answered already. Tap to see it."]);
  expect(asked).toHaveLength(3);
});

it("opens the pane in the window that is there, and never in one of today's Ovis", async () => {
  const page = (url: string) => ({ url, visibilityState: "hidden", focused: false, heard: [] as unknown[], postMessage(said: unknown) { this.heard.push(said); }, focus: async () => {} });
  pages = [page("https://pc/")];
  await push(call("a", "1"));
  await tap(0);
  expect(opened).toEqual(["/next/pane/a"]);
  pages.push(page("https://pc/next"));
  await push(call("a", "2"));
  await tap(1);
  expect([opened.length, pages[0]!.heard.length, pages[1]!.heard[0]]).toEqual([1, 0, { open: "/next/pane/a" }]);
});

it("tells the PC the new address a browser gave this device, with the wishes it had, and nothing where alerts are off", async () => {
  answer = () => Response.json({ key: "k" });
  await happen("pushsubscriptionchange", {});
  expect(asked).toEqual([]);
  told = { endpoint: "https://push/old", keys: { auth: "old" }, language: "ko" };
  await happen("pushsubscriptionchange", {});
  expect(asked.at(-1)).toEqual({ path: "/v1/alerts", body: { endpoint: "https://push/new", keys: { auth: "for k" }, language: "ko" } });
  // turned off while it was under way
  asked = [];
  answer = () => { told = null; return Response.json({ key: "k" }); };
  await happen("pushsubscriptionchange", {});
  expect([asked.length, opened]).toEqual([1, ["unsubscribed"]]);
});
