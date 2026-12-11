import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act } from "react";

import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { indexedAccountStore } from "../../../packages/account/store.ts";
import { App } from "./App.tsx";
import { DeviceNoticeWire, NOTICE_SNAPSHOT } from "./lib/deviceNoticeWire.fixture.ts";
import { fapSocketPath } from "./lib/fap/link.ts";
import { GhosttyTerminal } from "./lib/ghostty/terminal.ts";
import { holdIntervals, openPage, type Page } from "./lib/page.fixture.ts";
import { SettingsProvider } from "./lib/settings.ts";
import { storeSelection } from "./lib/useSplitView.ts";

const baseSnapshot: SessionSnapshot = {
  ...NOTICE_SNAPSHOT,
  workspaces: [
    { workspace_id: "w1", label: "Alpha", active_tab_id: "t1", number: 1, tab_count: 1, pane_count: 1, focused: true, agent_status: "idle", worktree: null },
    { workspace_id: "w2", label: "Beta", active_tab_id: "t2", number: 2, tab_count: 1, pane_count: 1, focused: false, agent_status: "idle", worktree: null },
  ],
  tabs: [
    { tab_id: "t1", workspace_id: "w1", label: "Alpha tab", number: 1, pane_count: 1, focused: true, agent_status: "idle" },
    { tab_id: "t2", workspace_id: "w2", label: "Beta tab", number: 1, pane_count: 1, focused: false, agent_status: "idle" },
  ],
  panes: [
    { pane_id: "p1", workspace_id: "w1", tab_id: "t1", terminal_id: "term1", revision: 1, focused: true, agent_status: "idle", cwd: "/work/alpha", restore_error: "No test terminal" },
    { pane_id: "p2", workspace_id: "w2", tab_id: "t2", terminal_id: "term2", revision: 1, focused: false, agent_status: "idle", cwd: "/work/beta", restore_error: "No test terminal" },
  ],
};

const afterHandoffSnapshot: SessionSnapshot = {
  ...NOTICE_SNAPSHOT,
  workspaces: [
    ...baseSnapshot.workspaces,
    { workspace_id: "w-handoff", label: "Handoff Workspace", active_tab_id: "t-handoff", number: 3, tab_count: 1, pane_count: 1, focused: true, agent_status: "idle", worktree: null },
  ],
  tabs: [
    ...baseSnapshot.tabs,
    { tab_id: "t-handoff", workspace_id: "w-handoff", label: "Agent Terminal", number: 1, pane_count: 1, focused: true, agent_status: "idle" },
  ],
  panes: [
    ...baseSnapshot.panes,
    { pane_id: "p-handoff", workspace_id: "w-handoff", tab_id: "t-handoff", terminal_id: "term-handoff", revision: 1, focused: true, agent_status: "idle", cwd: "/work/demo", restore_error: "No test terminal" },
  ],
};

interface FakeFapWire {
  readonly sent: Record<string, unknown>[];
  readonly waiters: Array<(frame: Record<string, unknown>) => void>;
  answer(frame: object): void;
  next(): Promise<Record<string, unknown>>;
}

function waitForDom<T>(
  win: Page["window"],
  check: () => T | null | undefined,
  label: string,
  timeoutMs = 5_000,
): Promise<T> {
  const initial = check();
  if (initial !== null && initial !== undefined) return Promise.resolve(initial);
  return new Promise<T>((resolve, reject) => {
    const observer = new win.MutationObserver(() => {
      const found = check();
      if (found !== null && found !== undefined) {
        clearTimeout(timer);
        observer.disconnect();
        resolve(found);
      }
    });
    const timer = setTimeout(() => {
      observer.disconnect();
      reject(new Error(`Timed out waiting for ${label}`));
    }, timeoutMs);
    observer.observe(win.document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
    const after = check();
    if (after !== null && after !== undefined) {
      clearTimeout(timer);
      observer.disconnect();
      resolve(after);
    }
  });
}

const HELLO_FULL = {
  link: 1,
  wire: 1,
  ops: [
    "thread_list",
    "thread_create",
    "thread_send",
    "thread_interrupt",
    "thread_set_model",
    "thread_set_reasoning",
    "harnesses",
    "models",
    "request_answer",
    "entity_cancel",
  ],
  access: "operate",
  preset_ceiling: "auto",
  vocabularies: [1, 2],
};

interface HeldRequest {
  readonly signal: AbortSignal | null | undefined;
  readonly body: unknown;
  readonly release: () => void;
}

describe("App FAP surface integration", () => {
  let page: Page;

  beforeEach(() => {
    page = openPage("http://localhost:4884/");
    holdIntervals(page.window);
  });

  afterEach(async () => {
    await page.close();
  });

  async function mountApp(
    url: string,
    check: (ctx: {
      readonly fapSockets: FakeFapWire[];
      readonly nextFapSocket: (timeoutMs?: number) => Promise<FakeFapWire>;
      readonly setHandedOff: (value: boolean) => void;
      readonly handoffBodies: unknown[];
      readonly holdNextHandoff: () => Promise<HeldRequest>;
      readonly holdNextMachinesRefresh: () => Promise<HeldRequest>;
    }) => Promise<void>,
  ): Promise<void> {
    await page.close();
    page = openPage(url);
    holdIntervals(page.window);

    const undo: Array<() => void> = [];
    const install = (key: string, value: unknown): void => {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key);
      undo.push(() => {
        if (previous) Object.defineProperty(globalThis, key, previous);
        else Reflect.deleteProperty(globalThis, key);
      });
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    };

    const fapSockets: FakeFapWire[] = [];
    const socketWaiters: Array<(wire: FakeFapWire) => void> = [];
    let nextSocketIndex = 0;
    const nextFapSocket = (timeoutMs = 5_000): Promise<FakeFapWire> => {
      if (nextSocketIndex < fapSockets.length) {
        return Promise.resolve(fapSockets[nextSocketIndex++]!);
      }
      return new Promise<FakeFapWire>((resolve, reject) => {
        const onSocket = (wire: FakeFapWire) => {
          clearTimeout(timer);
          resolve(wire);
        };
        const timer = setTimeout(() => {
          const idx = socketWaiters.indexOf(onSocket);
          if (idx >= 0) socketWaiters.splice(idx, 1);
          reject(new Error(`Timed out waiting for agent socket #${nextSocketIndex}`));
        }, timeoutMs);
        socketWaiters.push(onSocket);
      });
    };

    const agentSocketPath = fapSocketPath();
    let handedOff = false;
    const handoffBodies: unknown[] = [];

    let pendingHandoffHold:
      | {
          readonly started: ReturnType<typeof Promise.withResolvers<HeldRequest>>;
          readonly gate: ReturnType<typeof Promise.withResolvers<void>>;
        }
      | undefined;
    let pendingMachinesHold:
      | {
          readonly started: ReturnType<typeof Promise.withResolvers<HeldRequest>>;
          readonly gate: ReturnType<typeof Promise.withResolvers<void>>;
        }
      | undefined;

    const holdNextHandoff = (): Promise<HeldRequest> => {
      const started = Promise.withResolvers<HeldRequest>();
      const gate = Promise.withResolvers<void>();
      pendingHandoffHold = { started, gate };
      return started.promise;
    };

    const holdNextMachinesRefresh = (): Promise<HeldRequest> => {
      const started = Promise.withResolvers<HeldRequest>();
      const gate = Promise.withResolvers<void>();
      pendingMachinesHold = { started, gate };
      return started.promise;
    };

    class MixedWebSocket extends DeviceNoticeWire {
      readonly CONNECTING = 0 as const;
      readonly OPEN = 1 as const;
      readonly CLOSING = 2 as const;
      readonly CLOSED = 3 as const;
      bufferedAmount = 0;
      binaryType: BinaryType = "blob";
      onopen: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onclose: ((event: CloseEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;

      readonly #isAgentSocket: boolean;
      readonly #wire?: FakeFapWire;

      constructor(targetUrl: string) {
        super(targetUrl);
        this.#isAgentSocket = targetUrl.includes(agentSocketPath);
        if (this.#isAgentSocket) {
          const sent: Record<string, unknown>[] = [];
          const waiters: Array<(frame: Record<string, unknown>) => void> = [];
          const wire: FakeFapWire = {
            sent,
            waiters,
            answer: (frame: object) => {
              const event = new MessageEvent("message", { data: JSON.stringify(frame) });
              this.onmessage?.(event);
              this.dispatchEvent(event);
            },
            next: () =>
              sent.length > 0
                ? Promise.resolve(sent.shift()!)
                : new Promise<Record<string, unknown>>((resolve) => waiters.push(resolve)),
          };
          this.#wire = wire;
          fapSockets.push(wire);
          const waiter = socketWaiters.shift();
          if (waiter) {
            nextSocketIndex += 1;
            waiter(wire);
          }
          queueMicrotask(() => {
            if (this.readyState === 0) {
              this.readyState = 1;
              const event = new Event("open");
              this.onopen?.(event);
              this.dispatchEvent(event);
            }
          });
        }
      }

      override close(): void {
        this.readyState = 3;
        const event = new CloseEvent("close", { code: 1000 });
        this.onclose?.(event);
        this.dispatchEvent(event);
      }

      override send(data: string): void {
        if (!this.#isAgentSocket || this.#wire === undefined) {
          super.send(data);
          return;
        }
        const frame = JSON.parse(data) as Record<string, unknown>;
        const waiter = this.#wire.waiters.shift();
        if (waiter) waiter(frame);
        else this.#wire.sent.push(frame);
      }
    }

    try {
      const { window } = page;
      const matchesQuery = (query: string): boolean => query === "(min-width: 769px)" || query === "(hover: hover) and (pointer: fine)";
      const matchMedia = (query: string) => Object.assign(new EventTarget(), { matches: matchesQuery(query), media: query });
      Object.defineProperty(window, "matchMedia", { configurable: true, value: matchMedia });
      window.happyDOM.setViewport({ width: 1440, height: 900 });
      Object.defineProperty(window.document, "hasFocus", { configurable: true, value: () => true });
      Object.defineProperty(window.navigator, "platform", { configurable: true, value: "Linux" });
      install("localStorage", window.localStorage);
      install("sessionStorage", window.sessionStorage);
      install("location", window.location);
      install("history", window.history);
      Object.defineProperty(window.history, "go", { configurable: true, value: () => {} });
      install("matchMedia", matchMedia);
      install("HTMLElement", window.HTMLElement);
      install("HTMLInputElement", window.HTMLInputElement);
      install("HTMLTextAreaElement", window.HTMLTextAreaElement);
      install("Element", window.Element);
      install("Node", window.Node);
      install("requestAnimationFrame", window.requestAnimationFrame.bind(window));
      install("cancelAnimationFrame", window.cancelAnimationFrame.bind(window));
      install("MutationObserver", class { observe() {} disconnect() {} });
      install("ResizeObserver", class { observe() {} disconnect() {} });
      install("WebSocket", MixedWebSocket);
      install("EventSource", class extends EventTarget { close() {} });
      install("__HERDR_TEST_HOOKS__", false);

      const terminal = spyOn(GhosttyTerminal.prototype, "open").mockImplementation(() => {});
      undo.push(() => terminal.mockRestore());
      const account = spyOn(indexedAccountStore, "get").mockResolvedValue(undefined);
      undo.push(() => account.mockRestore());
      const fetch = spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(
          async (input: RequestInfo | URL, init?: RequestInit) => {
            const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
            const { pathname } = new URL(rawUrl, window.location.href);
            if (pathname === "/api/health") {
              return Response.json({
                auth: { required: false, authenticated: true, role: "drive" },
                herdr: { version: "0.9.5", protocol: 22 },
                web_ui: { boot_id: "boot-fap-test", revision: "test" },
              });
            }
            if (pathname === "/api/machines") {
              if (pendingMachinesHold !== undefined) {
                const hold = pendingMachinesHold;
                pendingMachinesHold = undefined;
                hold.started.resolve({
                  signal: init?.signal,
                  body: undefined,
                  release: () => hold.gate.resolve(),
                });
                await hold.gate.promise;
              }
              return Response.json({
                machines: [
                  {
                    id: "local",
                    name: "Test PC",
                    kind: "local",
                    enabled: true,
                    state: "connected",
                    error: null,
                    snapshot: handedOff ? afterHandoffSnapshot : baseSnapshot,
                  },
                ],
              });
            }
            if (pathname === "/api/fap/handoff-terminal") {
              const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
              handoffBodies.push(body);
              if (pendingHandoffHold !== undefined) {
                const hold = pendingHandoffHold;
                pendingHandoffHold = undefined;
                hold.started.resolve({
                  signal: init?.signal,
                  body,
                  release: () => hold.gate.resolve(),
                });
                await hold.gate.promise;
              }
              handedOff = true;
              return Response.json({
                ok: true,
                workspaceId: "w-handoff",
                tabId: "t-handoff",
                paneId: "p-handoff",
                mode: "fork",
              });
            }
            return new Response(null, { status: 404 });
          },
          { preconnect: globalThis.fetch.preconnect },
        ),
      );
      undo.push(() => fetch.mockRestore());

      window.localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
      storeSelection("local", "p1");
      await page.render(<SettingsProvider><App /></SettingsProvider>);
      try {
        await check({
          fapSockets,
          nextFapSocket,
          setHandedOff: (value) => { handedOff = value; },
          handoffBodies,
          holdNextHandoff,
          holdNextMachinesRefresh,
        });
      } finally {
        pendingHandoffHold?.gate.resolve();
        pendingMachinesHold?.gate.resolve();
        await page.render(null);
      }
    } finally {
      for (const step of undo.reverse()) step();
    }
  }

  async function completeThreadMount(wire: FakeFapWire): Promise<void> {
    const threadHello = await wire.next();
    await act(async () => {
      wire.answer({ jsonrpc: "2.0", id: threadHello["id"], result: HELLO_FULL });
    });

    const nextFrames: Record<string, unknown>[] = [
      await wire.next(),
      await wire.next(),
      await wire.next(),
    ];
    const modelsCall = nextFrames.find((f) => f["method"] === "call");
    const subCall = nextFrames.find((f) => f["method"] === "subscribe")!;
    const subId = subCall["id"] as number;

    await act(async () => {
      if (modelsCall) {
        wire.answer({ jsonrpc: "2.0", id: modelsCall["id"], result: { kind: "ok", models: ["claude-sonnet-4-5"] } });
      }
      wire.answer({ jsonrpc: "2.0", id: subId, result: { sub: subId } });
      wire.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "message",
            v: 2,
            seq: 1,
            turn_id: "t1",
            at: "2026-12-11T00:00:00Z",
            message_id: "m1",
            role: "assistant",
            content: [{ type: "text", text: "Ready to hand off!" }],
          },
        },
      });
    });
  }

  it("does not mount FAP without ?fap=1, leaves ordinary popstate alone, and routes FAP popstate through useAddressBar", async () => {
    await mountApp("http://localhost:4884/", async ({ fapSockets, nextFapSocket }) => {
      await waitForDom(
        page.window,
        () => document.body.querySelector('[role="tablist"][aria-label="Tabs of Alpha"]'),
        "normal Alpha tab strip",
      );
      expect(document.body.querySelector('[data-testid="fap-surface"]')).toBeNull();
      expect(document.body.querySelector('[data-testid="fap-toggle-btn"]')).toBeNull();
      expect(fapSockets).toHaveLength(0);

      // Ordinary Back/Forward between panes must keep FAP unmounted and open no agent sockets.
      await act(async () => {
        page.window.history.pushState({}, "", "/?pane=p2");
        page.window.dispatchEvent(new page.window.PopStateEvent("popstate", { state: {} }));
      });
      await waitForDom(
        page.window,
        () => document.body.querySelector('[role="tablist"][aria-label="Tabs of Beta"]'),
        "Beta tab strip after ordinary popstate",
      );
      expect(document.body.querySelector('[data-testid="fap-surface"]')).toBeNull();
      expect(fapSockets).toHaveLength(0);

      // Popstate into ?fap=1 activates and mounts FAP via useAddressBar's listener.
      const launcherWirePromise = nextFapSocket();
      await act(async () => {
        page.window.history.pushState({}, "", "/?fap=1");
        page.window.dispatchEvent(new page.window.PopStateEvent("popstate", { state: {} }));
      });
      await waitForDom(
        page.window,
        () => document.body.querySelector('[data-testid="fap-launcher"]'),
        "FAP launcher after popstate into ?fap=1",
      );
      await launcherWirePromise;

      // Popstate back out of ?fap=1 closes FAP cleanly.
      await act(async () => {
        page.window.history.pushState({}, "", "/?pane=p1");
        page.window.dispatchEvent(new page.window.PopStateEvent("popstate", { state: {} }));
      });
      await waitForDom(
        page.window,
        () => (document.body.querySelector('[data-testid="fap-surface"]') === null ? true : null),
        "FAP surface closed after popstate out",
      );
    });
  });

  it("lazily mounts FapThreadView on ?fap=1, creates a thread, hands off to terminal, and focuses the new pane", async () => {
    await mountApp(
      "http://localhost:4884/?fap=1&fap_harness=claude&fap_cwd=/work/demo",
      async ({ nextFapSocket, handoffBodies }) => {
        await waitForDom(page.window, () => document.body.querySelector('[data-testid="fap-launcher"]'), "FAP launcher");
        expect(document.body.querySelector('[data-testid="fap-toggle-btn"]')).not.toBeNull();

        const launcherWire = await nextFapSocket();
        const hello = await launcherWire.next();
        await act(async () => {
          launcherWire.answer({ jsonrpc: "2.0", id: hello["id"], result: HELLO_FULL });
        });

        const initCallA = await launcherWire.next();
        const initCallB = await launcherWire.next();
        const listCall = [initCallA, initCallB].find((f) => (f["params"] as { op?: string })?.op === "thread_list")!;
        const harnessCall = [initCallA, initCallB].find((f) => (f["params"] as { op?: string })?.op === "harnesses")!;
        await act(async () => {
          launcherWire.answer({ jsonrpc: "2.0", id: listCall["id"], result: { kind: "ok", threads: [] } });
          launcherWire.answer({ jsonrpc: "2.0", id: harnessCall["id"], result: { kind: "ok", harnesses: ["claude", "codex"] } });
        });

        const createBtn = await waitForDom(
          page.window,
          () => {
            const btn = document.body.querySelector<HTMLButtonElement>('[data-testid="fap-new-thread-btn"]');
            return btn && !btn.disabled ? btn : null;
          },
          "enabled New Thread button",
        );

        await act(async () => {
          createBtn.click();
        });

        const createCall = await launcherWire.next();
        expect(createCall).toMatchObject({
          method: "call",
          params: { op: "thread_create", params: { harness: "claude", cwd: "/work/demo" } },
        });
        const threadWirePromise = nextFapSocket();
        await act(async () => {
          launcherWire.answer({
            jsonrpc: "2.0",
            id: createCall["id"],
            result: { kind: "ok", thread: "thr-e2e-1", harness: "claude" },
          });
        });

        await waitForDom(page.window, () => document.body.querySelector('[data-testid="fap-thread-view"]'), "live FapThreadView");
        expect(page.window.location.search).toContain("fap_thread=thr-e2e-1");

        const threadWire = await threadWirePromise;
        await completeThreadMount(threadWire);

        await waitForDom(
          page.window,
          () => (document.body.textContent?.includes("Ready to hand off!") ? true : null),
          "assistant message in FapThreadView",
        );

        // Click "Open in Terminal": refreshes roster, closes FAP overlay, and focuses the new workspace/pane.
        const openInTerminalBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
          (btn) => btn.textContent?.trim() === "Open in Terminal",
        )!;
        expect(openInTerminalBtn.disabled).toBe(false);
        await act(async () => {
          openInTerminalBtn.click();
        });

        expect(handoffBodies).toEqual([{ thread: "thr-e2e-1", mode: "auto" }]);
        await waitForDom(page.window, () => (document.body.querySelector('[data-testid="fap-surface"]') === null ? true : null), "FAP surface closed");
        await waitForDom(
          page.window,
          () => document.body.querySelector('[role="tablist"][aria-label="Tabs of Handoff Workspace"]'),
          "newly created Handoff Workspace focused",
        );

        // Toggle back via "Agent Link" button, then close via "Back to Terminals".
        const toggleBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="fap-toggle-btn"]')!;
        await act(async () => {
          toggleBtn.click();
        });
        await waitForDom(page.window, () => document.body.querySelector('[data-testid="fap-surface"]'), "FAP surface reopened");

        const closeBtn = await waitForDom(
          page.window,
          () => document.body.querySelector<HTMLButtonElement>('[data-testid="fap-close-btn"]'),
          "Back to Terminals button",
        );
        await act(async () => {
          closeBtn.click();
        });
        expect(document.body.querySelector('[data-testid="fap-surface"]')).toBeNull();
      },
    );
  });

  it("does not override a newer pane selection made while /api/fap/handoff-terminal is pending", async () => {
    await mountApp(
      "http://localhost:4884/?fap=1&fap_thread=thr-race-1&fap_harness=claude",
      async ({ nextFapSocket, holdNextHandoff }) => {
        await waitForDom(page.window, () => document.body.querySelector('[data-testid="fap-thread-view"]'), "live FapThreadView");
        const threadWire = await nextFapSocket();
        await completeThreadMount(threadWire);

        await waitForDom(
          page.window,
          () => document.body.querySelector<HTMLElement>('[data-pane="p2"]'),
          "Beta sidebar row",
        );

        const heldHandoffPromise = holdNextHandoff();
        const openInTerminalBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
          (btn) => btn.textContent?.trim() === "Open in Terminal",
        )!;
        await act(async () => {
          openInTerminalBtn.click();
        });

        const heldHandoff = await heldHandoffPromise;
        expect(heldHandoff.signal?.aborted).toBe(false);

        // User explicitly clicks Beta pane while the handoff HTTP request is still pending.
        const betaBtn = document.body.querySelector<HTMLElement>('[data-pane="p2"]')!;
        await act(async () => {
          betaBtn.click();
        });

        // Unmounting FapThreadView aborts the in-flight handoff request immediately.
        expect(heldHandoff.signal?.aborted).toBe(true);
        await waitForDom(
          page.window,
          () => document.body.querySelector('[role="tablist"][aria-label="Tabs of Beta"]'),
          "Beta tab strip focused",
        );

        // Even after the held handoff HTTP request resolves, user remains on Beta.
        await act(async () => {
          heldHandoff.release();
        });
        expect(document.body.querySelector('[role="tablist"][aria-label="Tabs of Beta"]')).not.toBeNull();
        expect(document.body.querySelector('[role="tablist"][aria-label="Tabs of Handoff Workspace"]')).toBeNull();
      },
    );
  });

  it("does not override a newer pane selection made while the post-handoff roster refresh is pending", async () => {
    await mountApp(
      "http://localhost:4884/?fap=1&fap_thread=thr-race-2&fap_harness=claude",
      async ({ nextFapSocket, holdNextMachinesRefresh }) => {
        await waitForDom(page.window, () => document.body.querySelector('[data-testid="fap-thread-view"]'), "live FapThreadView");
        const threadWire = await nextFapSocket();
        await completeThreadMount(threadWire);

        const betaBtn = await waitForDom(
          page.window,
          () => document.body.querySelector<HTMLElement>('[data-pane="p2"]'),
          "Beta sidebar row",
        );

        // Hold the roster refresh that handleFapHandoff triggers after /api/fap/handoff-terminal resolves.
        const heldRosterPromise = holdNextMachinesRefresh();
        const openInTerminalBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
          (btn) => btn.textContent?.trim() === "Open in Terminal",
        )!;
        await act(async () => {
          openInTerminalBtn.click();
        });

        const heldRoster = await heldRosterPromise;

        // While roster load is pending, user explicitly clicks Beta pane in the sidebar.
        await act(async () => {
          betaBtn.click();
        });
        await waitForDom(
          page.window,
          () => document.body.querySelector('[role="tablist"][aria-label="Tabs of Beta"]'),
          "Beta tab strip focused while roster refresh pending",
        );

        // Release the held roster refresh (which returns afterHandoffSnapshot with Handoff Workspace / p-handoff).
        await act(async () => {
          heldRoster.release();
        });

        // Wait until the refreshed roster's new workspace appears in the sidebar, proving load() settled.
        await waitForDom(
          page.window,
          () => document.body.querySelector('[data-pane="p-handoff"]'),
          "Handoff pane present in refreshed sidebar",
        );

        // Selection must remain on Beta, NOT be pulled to Handoff Workspace.
        expect(document.body.querySelector('[role="tablist"][aria-label="Tabs of Beta"]')).not.toBeNull();
        expect(document.body.querySelector('[role="tablist"][aria-label="Tabs of Handoff Workspace"]')).toBeNull();
      },
    );
  });
});
