import { afterEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import type { Transport, WebSocketLike } from "../lib/transport.ts";
import { linkSupport } from "../lib/fap/support.ts";
import { FapThreadView } from "./FapThreadView.tsx";

function fakeSocket() {
  const sent: Record<string, unknown>[] = [];
  const waiters: ((frame: Record<string, unknown>) => void)[] = [];
  let closedCount = 0;
  const socket = {
    CONNECTING: 0,
    OPEN: 1,
    CLOSING: 2,
    CLOSED: 3,
    readyState: 0,
    bufferedAmount: 0,
    binaryType: "blob" as BinaryType,
    onopen: null as ((event: Event) => void) | null,
    onmessage: null as ((event: MessageEvent) => void) | null,
    onclose: null as ((event: CloseEvent) => void) | null,
    onerror: null as ((event: Event) => void) | null,
    send(data: string) {
      const frame = JSON.parse(data) as Record<string, unknown>;
      const waiter = waiters.shift();
      if (waiter) waiter(frame);
      else sent.push(frame);
    },
    close() {
      closedCount += 1;
      socket.readyState = 3;
      socket.onclose?.({ code: 1000 } as CloseEvent);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  return {
    socket: socket as unknown as WebSocketLike,
    get closedCount() {
      return closedCount;
    },
    open() {
      socket.readyState = 1;
      socket.onopen?.({} as Event);
    },
    refuse() {
      socket.readyState = 3;
      socket.onerror?.({} as Event);
      socket.onclose?.({ code: 1006 } as CloseEvent);
    },
    answer(frame: object) {
      socket.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
    },
    next: () =>
      sent.length > 0
        ? Promise.resolve(sent.shift() as Record<string, unknown>)
        : new Promise<Record<string, unknown>>((resolve) => waiters.push(resolve)),
  };
}

function waitForDom<T>(
  page: Page,
  check: () => T | null | undefined,
  label: string,
  timeoutMs = 5_000,
): Promise<T> {
  const initial = check();
  if (initial !== null && initial !== undefined) return Promise.resolve(initial);
  return new Promise<T>((resolve, reject) => {
    const observer = new page.window.MutationObserver(() => {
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
    observer.observe(page.container as unknown as Parameters<typeof observer.observe>[0], {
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

const HELLO_OPERATE = {
  link: 1,
  wire: 1,
  ops: [
    "thread_send",
    "thread_interrupt",
    "thread_set_model",
    "thread_set_reasoning",
    "request_answer",
    "entity_cancel",
  ],
  access: "operate",
  preset_ceiling: "auto",
  vocabularies: [1, 2],
};

describe("FapThreadView", () => {
  let page: Page | undefined;

  afterEach(async () => {
    if (page !== undefined) {
      await page.close();
      page = undefined;
    }
  });

  function findButton(label: string): HTMLButtonElement | undefined {
    return [...page!.container.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === label || btn.getAttribute("aria-label") === label,
    );
  }

  it("renders graceful fallback notice when the host does not offer the structured agent link", async () => {
    page = openPage("https://ovis.test/");
    let switched = false;
    const support = linkSupport(
      () => {
        const fake = fakeSocket();
        queueMicrotask(() => fake.refuse());
        return fake.socket;
      },
      async () => 200,
      () => true,
    );

    await page.render(
      createElement(FapThreadView, {
        threadId: "thr-unavail",
        bootId: "boot-old",
        harness: "claude",
        support,
        onSwitchToTerminal: () => {
          switched = true;
        },
      }),
    );

    const notice = await waitForDom(
      page,
      () => page!.container.querySelector('[data-testid="fap-unavailable"]'),
      "unavailable notice",
    );
    expect(notice.textContent).toContain("Structured agent mode not offered on this host");
    expect(notice.textContent).toContain("Existing terminal and chat views remain available");

    const openTermBtn = findButton("Open Terminal View");
    expect(openTermBtn).toBeDefined();
    await act(async () => {
      openTermBtn!.click();
    });
    expect(switched).toBe(true);
  });

  it("renders V2 timeline, usage badge, plan, subagent cancel, request card, pickers, optimistic interrupt, and terminal handoff", async () => {
    page = openPage("https://ovis.test/");
    const fake = fakeSocket();
    const handoffRequests: { path: string; body: unknown }[] = [];

    const transport: Transport = {
      kind: "native",
      async fetch(input, init) {
        const path = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        handoffRequests.push({ path, body });
        if (path === "/api/fap/handoff-terminal") {
          const mode = (body as { mode?: string } | undefined)?.mode ?? "auto";
          return Response.json({
            ok: true,
            workspaceId: "ws-1",
            tabId: "tab-1",
            paneId: mode === "takeover" ? "pane-takeover" : "pane-auto",
            mode,
            requiresLock: mode === "takeover",
            warning: mode === "takeover" ? "Exclusive terminal session active." : undefined,
          });
        }
        if (path === "/api/fap/release-handoff") {
          return Response.json({ ok: true, released: true });
        }
        return Response.json({ ok: true });
      },
      openSocket: () => fake.socket,
      openEventSource: () => ({
        readyState: 0,
        onopen: null,
        onmessage: null,
        onerror: null,
        addEventListener() {},
        close() {},
      }),
      resourceUrl: (path) => path,
    };

    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    await page.render(
      createElement(FapThreadView, {
        threadId: "thr-ui",
        bootId: "boot-2",
        harness: "claude",
        model: "claude-sonnet-4-5",
        availableModels: ["claude-sonnet-4-5", "claude-opus-4-6"],
        reasoning: "medium",
        availableReasoning: ["low", "medium", "high"],
        support,
        transport,
      }),
    );

    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: helloFrame["id"], result: HELLO_OPERATE });
    });
    const subFrame = await fake.next();
    const subId = subFrame["id"] as number;
    await fake.next(); // initial credit
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: subId, result: { sub: subId } });
      fake.answer({ jsonrpc: "2.0", method: "event", params: { sub: subId, event: { kind: "cursor", seq: 0 } } });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: { kind: "turn_started", seq: 1, turn_id: "t1", at: "2026-12-11T00:00:00Z", model: "claude-sonnet-4-5" },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "message_chunk",
            v: 2,
            seq: 2,
            turn_id: "t1",
            at: "2026-12-11T00:00:01Z",
            message_id: "m1",
            role: "assistant",
            content: { type: "text", text: "Working on the UI..." },
          },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "tool_call",
            v: 2,
            seq: 3,
            turn_id: "t1",
            at: "2026-12-11T00:00:02Z",
            tool_call_id: "tc1",
            name: "read_file",
            title: "Inspecting layout",
            status: "completed",
            content: [{ type: "text", text: "ok" }],
          },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "plan",
            v: 2,
            seq: 4,
            turn_id: "t1",
            at: "2026-12-11T00:00:03Z",
            plan_id: "p1",
            entries: [
              { id: "e1", text: "Connect thread", status: "completed" },
              { id: "e2", text: "Render controls", status: "in_progress" },
            ],
          },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "subagent",
            v: 2,
            seq: 5,
            turn_id: "t1",
            at: "2026-12-11T00:00:04Z",
            thread: "sub-worker-1",
            title: "Lint helper",
            state: "running",
          },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "request",
            v: 2,
            seq: 6,
            turn_id: "t1",
            at: "2026-12-11T00:00:05Z",
            request_id: "req-42",
            request_kind: "approval",
            approval_kind: "command",
            title: "Run deploy script?",
            options: [
              { option_id: "allow", label: "Approve", value: "allow" },
              { option_id: "deny", label: "Decline", value: "deny" },
            ],
            blocking: true,
          },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "usage",
            v: 2,
            seq: 7,
            turn_id: "t1",
            at: "2026-12-11T00:00:06Z",
            context_used: 50000,
            context_size: 200000,
            cost: { usd: 0.125 },
          },
        },
      });
    });

    // Verify rendered timeline items & usage badge
    expect(page.container.textContent).toContain("Working on the UI...");
    expect(page.container.textContent).toContain("read_file");
    expect(page.container.textContent).toContain("Plan (1/2)");
    expect(page.container.textContent).toContain("Lint helper");
    expect(page.container.textContent).toContain("Run deploy script?");
    expect(page.container.querySelector('[data-testid="fap-usage-badge"]')?.textContent).toContain("50.0k / 200.0k (25%)");
    expect(page.container.querySelector('[data-testid="fap-usage-badge"]')?.textContent).toContain("$0.125");

    // Test instant model picker
    const modelSelect = page.container.querySelector<HTMLSelectElement>('select[aria-label="Model"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(page!.window.HTMLSelectElement.prototype, "value")!.set!.call(modelSelect, "claude-opus-4-6");
      modelSelect.dispatchEvent(new page!.window.Event("change", { bubbles: true }) as unknown as Event);
    });
    const setModelCall = await fake.next();
    expect(setModelCall).toMatchObject({
      method: "call",
      params: { op: "thread_set_model", params: { thread: "thr-ui", model: "claude-opus-4-6" } },
    });
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: setModelCall["id"], result: { kind: "ok" } });
    });

    // Test subagent Cancel button
    const cancelBtn = findButton("Cancel");
    expect(cancelBtn).toBeDefined();
    await act(async () => {
      cancelBtn!.click();
    });
    const cancelCall = await fake.next();
    expect(cancelCall).toMatchObject({
      method: "call",
      params: { op: "entity_cancel", params: { thread: "thr-ui", entity: "subagent", entity_id: "sub-worker-1" } },
    });
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: cancelCall["id"], result: { kind: "ok" } });
    });

    // Test V2 Request Card approval button
    const approveBtn = findButton("Approve");
    expect(approveBtn).toBeDefined();
    await act(async () => {
      approveBtn!.click();
    });
    const answerCall = await fake.next();
    expect(answerCall).toMatchObject({
      method: "call",
      params: { op: "request_answer", params: { thread: "thr-ui", request_id: "req-42", answer: "allow" } },
    });
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: answerCall["id"], result: { kind: "ok" } });
    });
    expect(page.container.querySelector('[data-request-id="req-42"]')).toBeNull();

    // Test optimistic Stop -> "Interrupting..." before RPC reply
    const stopBtn = findButton("Stop");
    expect(stopBtn).toBeDefined();
    await act(async () => {
      stopBtn!.click();
    });
    expect(findButton("Interrupting...")).toBeDefined();
    expect(findButton("Interrupting...")?.disabled).toBe(true);
    const interruptCall = await fake.next();
    expect(interruptCall).toMatchObject({
      method: "call",
      params: { op: "thread_interrupt", params: { thread: "thr-ui" } },
    });
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: interruptCall["id"], result: { kind: "ok" } });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: { kind: "turn_ended", seq: 8, turn_id: "t1", at: "2026-12-11T00:00:07Z", status: "interrupted", response: "" },
        },
      });
    });
    expect(findButton("Interrupting...")).toBeUndefined();

    // Test split "Open in Terminal" -> Takeover (--resume) -> writes_held banner -> "Resume here"
    const toggleBtn = findButton("Terminal handoff options");
    expect(toggleBtn).toBeDefined();
    await act(async () => {
      toggleBtn!.click();
    });
    const takeoverBtn = [...page.container.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
      btn.textContent?.includes("Takeover (--resume)"),
    );
    expect(takeoverBtn).toBeDefined();
    await act(async () => {
      takeoverBtn!.click();
    });

    expect(handoffRequests[0]).toEqual({
      path: "/api/fap/handoff-terminal",
      body: { thread: "thr-ui", mode: "takeover" },
    });
    expect(page.container.querySelector('[data-testid="fap-handoff-banner"]')?.textContent).toContain(
      "Exclusive terminal session active.",
    );
    expect(page.container.querySelector('[data-testid="fap-writes-held-banner"]')?.textContent).toContain(
      "Handed off to terminal pane (pane-takeover)",
    );

    const textarea = page.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    expect(textarea.disabled).toBe(true);

    const resumeBtn = findButton("Resume here");
    expect(resumeBtn).toBeDefined();
    await act(async () => {
      resumeBtn!.click();
    });
    expect(handoffRequests[1]).toEqual({
      path: "/api/fap/release-handoff",
      body: { thread: "thr-ui", paneId: "pane-takeover" },
    });
    expect(page.container.querySelector('[data-testid="fap-writes-held-banner"]')).toBeNull();
    expect(textarea.disabled).toBe(false);
  });

  it("shows read-only banner and disables composer when host grants read access", async () => {
    page = openPage("https://ovis.test/");
    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    await page.render(
      createElement(FapThreadView, {
        threadId: "thr-ro",
        bootId: "boot-ro",
        support,
      }),
    );

    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: helloFrame["id"], result: { ...HELLO_OPERATE, access: "read" } });
    });
    const subFrame = await fake.next();
    await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: subFrame["id"], result: { sub: subFrame["id"] } });
    });

    expect(page.container.querySelector('[data-testid="fap-readonly-banner"]')?.textContent).toContain(
      "Read-only session",
    );
    const textarea = page.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    expect(textarea.disabled).toBe(true);
    const openInTerminalBtn = findButton("Open in Terminal");
    expect(openInTerminalBtn).toBeDefined();
    expect(openInTerminalBtn!.disabled).toBe(true);
    const handoffToggleBtn = findButton("Terminal handoff options");
    expect(handoffToggleBtn).toBeDefined();
    expect(handoffToggleBtn!.disabled).toBe(true);
  });

  it("lists existing threads and creates a new thread when mounted without a threadId", async () => {
    page = openPage("https://ovis.test/");
    const sockets: ReturnType<typeof fakeSocket>[] = [];
    const selectedEvents: Array<{ threadId: string | undefined; harness?: string }> = [];
    let switched = false;

    const support = linkSupport(
      () => {
        const next = fakeSocket();
        sockets.push(next);
        queueMicrotask(() => next.open());
        return next.socket;
      },
      async () => 426,
      () => true,
    );

    await page.render(
      createElement(FapThreadView, {
        bootId: "boot-launcher",
        harness: "codex",
        cwd: "/work/project",
        support,
        onThreadChange: (threadId, harness) => {
          selectedEvents.push({ threadId, harness });
        },
        onSwitchToTerminal: () => {
          switched = true;
        },
      }),
    );

    const launcherSocket = sockets[0]!;
    const helloFrame = await launcherSocket.next();
    await act(async () => {
      launcherSocket.answer({
        jsonrpc: "2.0",
        id: helloFrame["id"],
        result: {
          ...HELLO_OPERATE,
          ops: [...HELLO_OPERATE.ops, "thread_list", "thread_create", "harnesses"],
        },
      });
    });

    const firstCall = await launcherSocket.next();
    const secondCall = await launcherSocket.next();
    const calls = [firstCall, secondCall];
    const listCall = calls.find((frame) => (frame["params"] as { op?: string } | undefined)?.op === "thread_list");
    const harnessesCall = calls.find((frame) => (frame["params"] as { op?: string } | undefined)?.op === "harnesses");
    expect(listCall).toMatchObject({
      method: "call",
      params: { op: "thread_list", params: { all_scope: true } },
    });
    expect(harnessesCall).toBeDefined();

    await act(async () => {
      launcherSocket.answer({
        jsonrpc: "2.0",
        id: listCall!["id"],
        result: {
          kind: "ok",
          threads: [
            { thread: "thr-existing", name: "Existing Thread", harness: "claude", status: "idle", cwd: "/work/old" },
          ],
        },
      });
      launcherSocket.answer({
        jsonrpc: "2.0",
        id: harnessesCall!["id"],
        result: {
          kind: "ok",
          harnesses: [{ name: "claude" }, { name: "codex" }],
        },
      });
    });

    expect(page.container.querySelector('[data-testid="fap-launcher"]')).not.toBeNull();
    expect(page.container.textContent).toContain("Existing Thread");

    const createBtn = page.container.querySelector<HTMLButtonElement>('[data-testid="fap-new-thread-btn"]')!;
    expect(createBtn.disabled).toBe(false);
    await act(async () => {
      createBtn.click();
    });

    const createCall = await launcherSocket.next();
    expect(createCall).toMatchObject({
      method: "call",
      params: {
        op: "thread_create",
        params: { harness: "codex", cwd: "/work/project" },
      },
    });

    await act(async () => {
      launcherSocket.answer({
        jsonrpc: "2.0",
        id: createCall["id"],
        result: { kind: "ok", thread: "thr-new-1", harness: "codex" },
      });
    });

    expect(selectedEvents).toEqual([{ threadId: "thr-new-1", harness: "codex" }]);
    expect(page.container.querySelector('[data-testid="fap-thread-view"]')).not.toBeNull();

    const closeBtn = page.container.querySelector<HTMLButtonElement>('[data-testid="fap-close-btn"]')!;
    await act(async () => {
      closeBtn.click();
    });
    expect(switched).toBe(true);
  });

  it("immediately shows writes-held banner and disables composer on remount when thread_read reports handed_off_to_pane", async () => {
    page = openPage("https://ovis.test/");
    const fake = fakeSocket();
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    await page.render(
      createElement(FapThreadView, {
        threadId: "thr-remount-locked",
        bootId: "boot-remount",
        support,
      }),
    );

    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: helloFrame["id"],
        result: { ...HELLO_OPERATE, ops: [...HELLO_OPERATE.ops, "thread_read"] },
      });
    });

    const readFrame = await fake.next();
    expect(readFrame).toMatchObject({
      method: "call",
      params: { op: "thread_read", params: { thread: "thr-remount-locked", limit: 1 } },
    });
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: readFrame["id"],
        result: { kind: "ok", thread: "thr-remount-locked", handed_off_to_pane: "t3" },
      });
    });

    const subFrame = await fake.next();
    await fake.next(); // credit
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: subFrame["id"], result: { sub: subFrame["id"] } });
    });

    expect(page.container.querySelector('[data-testid="fap-writes-held-banner"]')?.textContent).toContain(
      "Handed off to terminal pane (t3). Web writes are paused.",
    );
    const textarea = page.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    expect(textarea.disabled).toBe(true);
    const sendBtn = findButton("Send")!;
    expect(sendBtn.disabled).toBe(true);
  });

  it("preserves the composer draft when send fails and clears it only after send succeeds", async () => {
    page = openPage("https://ovis.test/");
    const fake = fakeSocket();
    const transport: Transport = {
      kind: "native",
      async fetch(input) {
        const path = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (path === "/api/fap/release-handoff") {
          return Response.json({ ok: true, released: true });
        }
        return Response.json({ ok: true });
      },
      openSocket: () => fake.socket,
      openEventSource: () => ({
        readyState: 0,
        onopen: null,
        onmessage: null,
        onerror: null,
        addEventListener() {},
        close() {},
      }),
      resourceUrl: (path) => path,
    };
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    await page.render(
      createElement(FapThreadView, {
        threadId: "thr-draft",
        bootId: "boot-draft",
        support,
        transport,
      }),
    );

    const helloFrame = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: helloFrame["id"], result: HELLO_OPERATE });
    });
    const subFrame = await fake.next();
    await fake.next(); // credit
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: subFrame["id"], result: { sub: subFrame["id"] } });
    });

    const textarea = page.container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
    const setTextareaValue = (value: string) => {
      Object.getOwnPropertyDescriptor(page!.window.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, value);
      textarea.dispatchEvent(new page!.window.Event("input", { bubbles: true }) as unknown as Event);
    };

    await act(async () => {
      setTextareaValue("Keep this draft intact");
    });
    expect(textarea.value).toBe("Keep this draft intact");

    const form = page.container.querySelector<HTMLFormElement>("form.fap-composer-row")!;
    await act(async () => {
      form.dispatchEvent(new page!.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    });

    // Draft is still intact while send is in flight, and stays intact when send fails with writes_held.
    expect(textarea.value).toBe("Keep this draft intact");
    const firstSend = await fake.next();
    expect(firstSend).toMatchObject({
      method: "call",
      params: { op: "thread_send", params: { thread: "thr-draft", message: "Keep this draft intact" } },
    });
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: firstSend["id"],
        result: {
          kind: "error",
          error: {
            code: "writes_held",
            message: "Handed off to terminal pane t9",
            details: { reason: "handed_off_to_pane", pane_id: "t9" },
          },
        },
      });
    });

    expect(textarea.value).toBe("Keep this draft intact");
    expect(page.container.querySelector('[data-testid="fap-writes-held-banner"]')).not.toBeNull();

    // Release handoff, then submit again -> draft clears only once send succeeds.
    const resumeBtn = findButton("Resume here")!;
    await act(async () => {
      resumeBtn.click();
    });
    expect(textarea.disabled).toBe(false);
    expect(textarea.value).toBe("Keep this draft intact");

    await act(async () => {
      form.dispatchEvent(new page!.window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    });
    const secondSend = await fake.next();
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        id: secondSend["id"],
        result: { kind: "ok", thread: "thr-draft", turn_id: "turn-2" },
      });
    });

    expect(textarea.value).toBe("");
  });

  it("closes connecting sockets without probing when launcher or thread view unmounts mid-handshake", async () => {
    for (const threadId of [undefined, "thr-connecting"]) {
      page = openPage("https://ovis.test/");
      const fake = fakeSocket();
      let probeCalls = 0;
      const support = linkSupport(
        () => {
          queueMicrotask(() => fake.open());
          return fake.socket;
        },
        async () => {
          probeCalls += 1;
          return 200;
        },
        () => true,
      );

      await page.render(
        createElement(FapThreadView, {
          ...(threadId !== undefined ? { threadId } : {}),
          bootId: `boot-unmount-${threadId ?? "launcher"}`,
          support,
        }),
      );

      const helloFrame = await fake.next();
      expect(helloFrame["method"]).toBe("hello");
      expect(fake.closedCount).toBe(0);

      // Unmount while hello() is still unanswered.
      await page.render(null);
      expect(fake.closedCount).toBe(1);
      expect(fake.socket.readyState).toBe(3);
      expect(probeCalls).toBe(0);

      await page.close();
      page = undefined;
    }
  });

  it("renders replayed historical failures silently without alert banners or browser notifications", async () => {
    page = openPage("https://ovis.test/");
    let browserAlertCalls = 0;
    let notificationCalls = 0;
    (page.window as unknown as { alert?: () => void }).alert = () => {
      browserAlertCalls += 1;
    };
    (page.window as unknown as { Notification?: unknown }).Notification = function FakeNotification() {
      notificationCalls += 1;
    };

    const fake = fakeSocket();
    const liveEvents: unknown[] = [];
    const support = linkSupport(
      () => {
        queueMicrotask(() => fake.open());
        return fake.socket;
      },
      async () => 426,
      () => true,
    );

    await page.render(
      createElement(FapThreadView, {
        threadId: "thr-cold-fail",
        bootId: "boot-cold-fail",
        support,
        onLiveEvent: (event) => liveEvents.push(event),
      }),
    );

    const hello = await fake.next();
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: hello["id"], result: HELLO_OPERATE });
    });
    const sub = await fake.next();
    await fake.next(); // credit
    const subId = sub["id"] as number;
    await act(async () => {
      fake.answer({ jsonrpc: "2.0", id: subId, result: { sub: subId } });
    });

    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            v: 2,
            kind: "notice",
            seq: 1,
            at: "2026-12-11T00:00:01Z",
            severity: "error",
            title: "Historical crash",
            description: "Failed yesterday",
          },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: { v: 2, kind: "state", seq: 2, at: "2026-12-11T00:00:02Z", state: "failed" },
        },
      });
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: { v: 2, kind: "replay_complete", seq: 3, at: "2026-12-11T00:00:03Z" },
        },
      });
    });

    const notice = await waitForDom(
      page,
      () => page!.container.querySelector(".fap-notice"),
      "historical failure notice",
    );
    expect(notice.textContent).toContain("Historical crash");
    expect(notice.getAttribute("role")).toBe("status");
    expect(page.window.document.querySelector('[role="alert"]')).toBeNull();
    expect(liveEvents).toEqual([]);
    expect(browserAlertCalls).toBe(0);
    expect(notificationCalls).toBe(0);

    // Subsequent live notice updates the timeline and notifies live listeners cleanly.
    await act(async () => {
      fake.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            v: 2,
            kind: "notice",
            seq: 4,
            at: "2026-12-11T00:00:04Z",
            severity: "error",
            title: "Live error",
            description: "Happened now",
          },
        },
      });
    });

    expect(page.window.document.querySelectorAll(".fap-notice").length).toBe(2);
    expect(page.window.document.querySelector('[role="alert"]')).toBeNull();
    expect(liveEvents).toHaveLength(1);
    expect(browserAlertCalls).toBe(0);
    expect(notificationCalls).toBe(0);
  });
});
