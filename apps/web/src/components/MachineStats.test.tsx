import { afterEach, beforeEach, describe, expect, it, jest, spyOn } from "bun:test";
import { act, createElement } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { SystemReport } from "../../../../packages/protocol/system.ts";
import { setHiddenMachines } from "../lib/hiddenMachines.ts";
import { PANE_COVER_SELECTOR } from "../lib/panePresentation.ts";
import { SettingsProvider } from "../lib/settings.ts";
import type { AppActions } from "../lib/actions.ts";
import { DRAWER_QUERY, MachineSidebar } from "./MachineSidebar.tsx";
import { PcLoadStatus } from "./MachineStats.tsx";
import { MobilePcLoad } from "./MobilePcLoad.tsx";
import { StatusBar } from "./StatusBar.tsx";

const DATA_PATH = "/data/mounted-volumes/production/project-archives";
const REPORT: SystemReport = {
  sampled_at: 1_700_000_000_000,
  platform: "linux",
  cpu_count: 8,
  cpu_percent: 20,
  memory: { used: 12 * 1024 ** 3, total: 32 * 1024 ** 3, percent: 37.5 },
  load: [1.25, 0.9, 0.75],
  uptime_s: 90_000,
  disks: [
    { path: "/", used: 220 * 1024 ** 3, total: 500 * 1024 ** 3, percent: 44 },
    { path: DATA_PATH, used: 100 * 1024 ** 3, total: 1000 * 1024 ** 3, percent: 10 },
  ],
};

const GPU_REPORT: SystemReport = {
  ...REPORT,
  gpus: [
    { name: "Twin adapter", percent: 0, vram: { used: 2 * 1024 ** 3, total: 8 * 1024 ** 3 } },
    { name: "Twin adapter", percent: 61, vram: null },
    { name: "Dedicated adapter", percent: null, vram: { used: 512 * 1024 ** 2, total: 4 * 1024 ** 3 } },
    { name: "Unmeasured adapter", percent: null, vram: null },
  ],
};

const localPc = (patch: Partial<Machine> = {}): Machine =>
  ({ id: "local", kind: "local", name: "workstation", enabled: true, state: "connected", snapshot: null, error: null, remote_ovis: null, ...patch }) as unknown as Machine;

describe("PC load details", () => {
  let page: Page;
  const browserGlobals = ["HTMLElement", "Element", "Node", "Event", "CustomEvent", "MouseEvent", "KeyboardEvent", "PointerEvent", "MutationObserver", "CSS", "localStorage", "requestAnimationFrame", "cancelAnimationFrame"] as const;
  const saved = new Map(browserGlobals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));

  beforeEach(() => {
    page = openPage("http://localhost:7317/");
    Object.defineProperties(page.window, {
      matchMedia: {
        configurable: true,
        writable: true,
        value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
      },
      innerWidth: { configurable: true, value: 1440 },
      innerHeight: { configurable: true, value: 900 },
    });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    for (const key of browserGlobals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: page.window[key] });
  });

  afterEach(async () => {
    await page.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const mockSystem = (report = REPORT, details = report) => {
    const pending: Promise<void>[] = [];
    const requests: string[] = [];
    const spy = spyOn(globalThis, "fetch").mockImplementation(((input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (!url.includes("/system")) return Promise.resolve(Response.json({}, { status: 404 }));
      requests.push(url);
      const res = Response.json(url.endsWith("?gpu=1") ? details : report);
      const read = res.json.bind(res);
      const parsed = Promise.withResolvers<void>();
      res.json = () => read().finally(() => parsed.resolve());
      pending.push(parsed.promise);
      return Promise.resolve(res);
    }) as typeof fetch);
    const settle = async () => {
      await act(async () => {
        while (pending.length > 0) await Promise.all(pending.splice(0));
      });
    };
    return { settle, calls: () => spy.mock.calls.length, requests: () => requests, restore: () => spy.mockRestore() };
  };

  it("opens a non-dialog details region from the status bar with real PC casing, memory bytes, load averages, uptime and disks, and closes on Escape or outside press", async () => {
    const styleEl = page.window.document.createElement("style");
    styleEl.textContent = [
      readFileSync(join(import.meta.dir, "..", "styles.css"), "utf8"),
      readFileSync(join(import.meta.dir, "StatusBar.css"), "utf8"),
    ].join("\n");
    page.window.document.head.appendChild(styleEl);

    const api = mockSystem(REPORT, GPU_REPORT);
    try {
      await page.render(createElement(SettingsProvider, null,
        createElement(StatusBar, {
          machineId: "local",
          workspaceId: "w1",
          machine: "workstation",
          place: "ovis",
          path: "/home/dev/ovis",
          session: null,
          pcLoad: createElement(PcLoadStatus, { machine: localPc() }),
          watching: false,
          waiting: 0,
          onNextWaiting: null,
          connection: "live",
          connectionWord: "Connected",
        })));
      await api.settle();

      const trigger = page.one<HTMLButtonElement>("button.status-bar-load");
      expect(trigger.textContent).toBe("CPU 20% · Memory 38% · Disk 44%");
      expect(api.requests()).toEqual(["/api/system"]);
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      expect(page.window.document.querySelector(".pc-load-popover")).toBeNull();

      await act(async () => { trigger.click(); });
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      const popover = document.querySelector<HTMLElement>(".pc-load-popover")!;
      expect(popover).not.toBeNull();
      // non-modal read-only details card must not match PANE_COVER_SELECTOR (keeps docked browser live and marks finishes seen)
      expect(popover.getAttribute("role")).toBe("region");
      expect(popover.matches(PANE_COVER_SELECTOR)).toBe(false);
      expect(page.window.document.querySelector(PANE_COVER_SELECTOR)).toBeNull();

      // PC name keeps its real casing (no uppercase transform)
      const head = popover.querySelector<HTMLElement>(".pc-load-popover-head")!;
      expect(head.textContent).toBe("workstation");
      expect(getComputedStyle(head).textTransform).not.toBe("uppercase");

      expect(popover.textContent).toContain("12 / 32 GB");
      expect(popover.textContent).toContain("1.25 · 0.90 · 0.75");
      expect(popover.textContent).toContain("≈1.6 / 8 cores");
      expect(popover.textContent).toContain("1d 1h");
      expect(Array.from(popover.querySelectorAll(".stats-disks li"), (row) => [
        row.querySelector(".stats-meter-label")?.textContent,
        row.querySelector(".stats-meter-value")?.textContent,
        row.querySelector('[role="meter"]')?.getAttribute("aria-valuetext"),
      ])).toEqual([
        ["Disk (/)", "44%", "44% (220 / 500 GB)"],
        [`Disk (${DATA_PATH})`, "10%", "10% (100 / 1000 GB)"],
      ]);
      expect(popover.querySelector(".stats-disks li:last-child .stats-meter-label")?.getAttribute("title")).toBe(DATA_PATH);
      await api.settle();
      expect(api.requests()).toEqual(["/api/system", "/api/system?gpu=1"]);
      expect(popover.querySelectorAll('[role="meter"]')).toHaveLength(8);
      const gpuList = popover.querySelector(".stats-gpus")!;
      expect(Array.from(popover.querySelectorAll("h3"), (name) => name.textContent)).toEqual([
        "Twin adapter (1)", "Twin adapter (2)", "Dedicated adapter",
      ]);
      expect(Array.from(gpuList.querySelectorAll('[role="meter"]'), (meter) => [
        meter.getAttribute("aria-label"), meter.getAttribute("aria-valuetext"),
      ])).toEqual([
        ["GPU usage for Twin adapter (1)", "0%"],
        ["VRAM for Twin adapter (1)", "25% (2.0 / 8.0 GB)"],
        ["GPU usage for Twin adapter (2)", "61%"],
        ["VRAM for Dedicated adapter", "13% (512 MB / 4.0 GB)"],
      ]);
      expect(trigger.textContent).toBe("CPU 20% · Memory 38% · Disk 44%");

      // hover background in StatusBar.css resolves a root token (not sidebar-scoped --side-hover)
      const statusBarCss = readFileSync(join(import.meta.dir, "StatusBar.css"), "utf8");
      expect(statusBarCss).not.toContain("--side-hover");

      await act(async () => {
        (page.window.document.activeElement ?? page.window.document.body).dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      expect(page.window.document.querySelector(".pc-load-popover")).toBeNull();
      expect(page.window.document.activeElement).toBe(trigger as never);
      await api.settle();
      expect(api.requests()).toEqual(["/api/system", "/api/system?gpu=1", "/api/system"]);

      await act(async () => { trigger.click(); });
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      expect(page.window.document.querySelector(".pc-load-popover")).not.toBeNull();
      await act(async () => {
        page.window.document.body.dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true }));
        page.window.document.body.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true }));
      });
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      expect(Boolean(page.window.document.querySelector(".pc-load-popover"))).toBe(false);
    } finally {
      api.restore();
    }
  });

  it("shows compact sidebar readings on demand and dismisses the details from the trigger or outside", async () => {
    const api = mockSystem(REPORT, GPU_REPORT);
    try {
      const render = (active: boolean) => page.render(createElement(SettingsProvider, null, createElement(MobilePcLoad, { machine: localPc(), name: "workstation", options: [], active })));
      await render(false);
      expect(api.calls()).toBe(0);

      await render(true);
      await api.settle();
      expect(api.calls()).toBe(1);

      const trigger = page.one<HTMLButtonElement>(".mobile-load-trigger");
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      await act(async () => { trigger.click(); });

      const details = page.one(".mobile-load-details");
      expect(details.id).toBe(trigger.getAttribute("aria-controls")!);
      expect(details.querySelector("h2")?.textContent).toBe("workstation");
      expect(Array.from(details.querySelectorAll("dt"), (term) => term.textContent)).toEqual(["CPU ≈1.6 / 8 cores", "Memory 12 / 32 GB", "Disk 220 / 500 GB"]);
      expect(details.querySelector('[title="Fullest disk"]')?.textContent).toBe("Disk");
      expect(details.querySelector('[title="/"]')?.textContent).toBe("220 / 500 GB");
      expect(Array.from(details.querySelectorAll("dd"), (value) => value.textContent)).toEqual(["20%", "38%", "44%"]);
      expect(document.activeElement).toBe(trigger);
      await api.settle();
      expect(api.requests()).toEqual(["/api/system", "/api/system?gpu=1"]);
      expect(details.querySelector(".stats-gpu-readings h3")?.textContent).toBe("GPU");
      expect(details.querySelector(".stats-gpus")?.textContent).toContain("Dedicated adapter");
      expect(details.querySelector('.stats-gpus [aria-label="VRAM for Dedicated adapter"]')?.getAttribute("aria-valuetext")).toBe("13% (512 MB / 4.0 GB)");
      expect(trigger.querySelectorAll(".mobile-load-track")).toHaveLength(3);

      await act(async () => {
        page.window.document.activeElement?.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      expect(trigger.closest("[data-own-escape]")).toBeNull();

      await act(async () => { trigger.click(); });
      await act(async () => { page.window.document.body.dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true })); });
      expect(document.querySelector(".mobile-load-details")).toBeNull();
      await render(false);
      expect(document.querySelector(".mobile-load-trigger")).toBeNull();
    } finally {
      api.restore();
    }
  });

  it("shows PC load in a wide touch sidebar without opening a drawer and stops polling on collapse", async () => {
    const machine = localPc();
    const actions = new Proxy({}, { get: () => () => {} }) as AppActions;
    const render = (onScreen: boolean) => page.render(<SettingsProvider>
      <MachineSidebar machines={[machine]} selectedMachineId={machine.id} selectedPaneId={null}
        drawerOpen={false} widePcLoad onScreen={onScreen} actions={actions}
        onSelect={() => {}} onNew={() => {}} onUsageLogin={() => {}} />
    </SettingsProvider>);
    const api = mockSystem();
    jest.useFakeTimers({ doNotFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    try {
      await render(true);
      await api.settle();
      expect(document.querySelectorAll(".mobile-load-trigger")).toHaveLength(1);
      expect(api.calls()).toBe(1);

      await act(async () => { jest.advanceTimersByTime(5000); });
      await api.settle();
      expect(api.calls()).toBe(2);

      await act(async () => { page.one<HTMLButtonElement>(".mobile-load-trigger").click(); });
      await api.settle();
      expect(api.requests()).toEqual(["/api/system", "/api/system", "/api/system?gpu=1"]);
      await render(false);
      expect(document.querySelector(".mobile-load-trigger")).toBeNull();
      await act(async () => { jest.advanceTimersByTime(5000); });
      expect(api.calls()).toBe(3);

      await render(true);
      await api.settle();
      expect(api.requests()).toEqual(["/api/system", "/api/system", "/api/system?gpu=1", "/api/system"]);
    } finally {
      jest.useRealTimers();
      api.restore();
    }
  });

  it("inspects only the chosen PC and resets inspection on dismissal, drawer close, disconnect or session switch", async () => {
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({ matches: query === DRAWER_QUERY, media: query, addEventListener() {}, removeEventListener() {} }),
    });
    const current = localPc();
    const remote = localPc({ id: "remote", name: "Studio", kind: "address", server_id: "st01-123", source_boot_id: "a" });
    const other = localPc({ id: "other", name: "Studio", kind: "address", server_id: "st02-123" });
    const offline = localPc({ id: "offline", name: "Laptop", kind: "address", state: "disconnected" });
    const core = localPc({ id: "core", name: "Core", kind: "hc" });
    const hidden = localPc({ id: "hidden", name: "Hidden", kind: "address" });
    const machines = [current, remote, other, offline, core, hidden];
    setHiddenMachines([hidden.id]);
    const actions = new Proxy({}, { get: () => () => {} }) as AppActions;
    const selectSession = jest.fn();
    const render = (drawerOpen = true, roster = machines, selectedMachineId = current.id, visible = roster) => page.render(<SettingsProvider>
      <MachineSidebar machines={visible} allMachines={roster} selectedMachineId={selectedMachineId} selectedPaneId={null} drawerOpen={drawerOpen}
        actions={actions} onSelect={selectSession} onNew={() => {}} onUsageLogin={() => {}} />
    </SettingsProvider>);
    const requests: string[] = [];
    let remoteReply = Promise.withResolvers<Response>();
    using _api = spyOn(globalThis, "fetch").mockImplementation((async (input) => {
      const url = input instanceof Request ? input.url : input.toString();
      const path = url.split("?")[0]!;
      if (!path.endsWith("/system")) return Response.json({}, { status: 404 });
      requests.push(url);
      if (path.endsWith("/remote/system")) return remoteReply.promise.then((response) => response.clone());
      if (path.endsWith("/other/system")) return Response.json({}, { status: 404 });
      return Response.json(REPORT);
    }) as typeof fetch);
    const picker = () => page.one<HTMLButtonElement>(".mobile-load-source");
    const items = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
    const showOptions = async () => {
      if (!items().length) await act(async () => { picker().click(); });
      return items();
    };
    const pick = async (id: string) => {
      const index = [current, remote, other, offline].findIndex((pc) => pc.id === id);
      const item = (await showOptions())[index]!;
      await act(async () => { item.click(); });
    };
    const toggle = () => act(async () => { page.one<HTMLButtonElement>(".mobile-load-trigger").click(); });
    const cpu = () => document.querySelector(".mobile-load-details [data-metric=cpu] dd")?.textContent;
    const status = () => document.querySelector(".mobile-load-details [role=status]")?.textContent;

    jest.useFakeTimers({ doNotFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    try {
      await render();
      await toggle();
      expect(picker().title).toBe(current.name);
      expect((await showOptions()).map((item) => [item.textContent, item.getAttribute("aria-disabled") === "true"])).toEqual([
        ["workstation", false], ["Studio · st01", false], ["Studio · st02", false], ["Laptop · Offline", true],
      ]);
      expect(cpu()).toBe("20%");
      expect(requests).toEqual(["/api/system", "/api/system?gpu=1"]);
      expect(document.querySelector(".stats-gpus")).toBeNull();

      await pick(offline.id);
      expect(picker().title).toBe(current.name);
      await pick(remote.id);
      expect(picker().title).toBe("Studio · st01");
      expect(page.one(".mobile-load-trigger").getAttribute("aria-label")).toBe("Hide system details for Studio · st01");
      expect(cpu()).toBeUndefined();
      expect(status()).toBe("Loading…");
      await act(async () => { remoteReply.resolve(Response.json({ ...GPU_REPORT, cpu_percent: 70 })); });
      expect(cpu()).toBe("70%");
      expect(document.querySelector(".mobile-load-details .stats-gpus")?.textContent).toContain("Twin adapter (2)");
      expect(page.one(".mobile-load-glance [data-metric=cpu]").style.getPropertyValue("--load-fill")).toBe("20%");
      await act(async () => { jest.advanceTimersByTime(5000); });
      expect(requests).toEqual(["/api/system", "/api/system?gpu=1", "/api/machines/remote/system?gpu=1", "/api/machines/remote/system?gpu=1"]);

      for (let i = 0; i < 12; i += 1) await act(async () => { jest.advanceTimersByTime(5000); });
      expect(page.one(".mobile-load-glance [data-metric=cpu]").hasAttribute("data-unmeasured")).toBe(true);
      expect(cpu()).toBe("70%");

      remoteReply = Promise.withResolvers<Response>();
      await render(true, [current, { ...remote, source_boot_id: "b" }, other, offline, core]);
      expect(picker().title).toBe("Studio · st01");
      expect(cpu()).toBeUndefined();
      await pick(other.id);
      expect(picker().title).toBe("Studio · st02");
      expect(status()).toBe("Unavailable");
      await act(async () => { remoteReply.resolve(Response.json({ ...REPORT, cpu_percent: 90 })); });
      expect(cpu()).toBeUndefined();
      expect(status()).toBe("Unavailable");
      expect(document.querySelector(".stats-gpus")).toBeNull();

      await act(async () => {
        picker().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      await toggle();
      expect(picker().title).toBe(current.name);
      await pick(remote.id);
      await toggle();
      await toggle();
      expect(picker().title).toBe(current.name);
      await pick(remote.id);
      await render(false);
      await render();
      await toggle();
      expect(picker().title).toBe(current.name);

      await pick(remote.id);
      await render(true, [current, { ...remote, state: "disconnected" }, other, offline, core]);
      expect(picker().title).toBe(current.name);
      await render();
      expect(picker().title).toBe(current.name);
      await pick(remote.id);
      await render(true, [current, other, offline, core]);
      expect(picker().title).toBe(current.name);
      await pick(other.id);
      await render(true, machines, remote.id);
      expect(document.querySelector(".mobile-load-details")).toBeNull();
      await toggle();
      expect(picker().title).toBe("Studio · st01");
      expect(cpu()).toBe("90%");
      await render(true, machines, remote.id, [current, other, offline, core]);
      expect(picker().title).toBe("Studio · st01");
      expect((await showOptions()).map((item) => item.textContent)).toContain("Studio · st02");
      expect(selectSession).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    { change: "local carrier loss", machine: localPc(), lost: true },
    { change: "carrier loss on a host-routed PC", machine: localPc({ id: "remote", kind: "address" }), lost: true },
    { change: "a new boot", machine: localPc(), lost: false },
  ])("drops cached mobile readings after $change", async ({ machine, lost }) => {
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({ matches: query === DRAWER_QUERY, media: query, addEventListener() {}, removeEventListener() {} }),
    });
    const actions = new Proxy({}, { get: () => () => {} }) as AppActions;
    const render = (drawerOpen: boolean, changed = false) => page.render(<SettingsProvider>
      <MachineSidebar machines={[{ ...machine, source_boot_id: changed && !lost ? "b" : "a" }]}
        selectedMachineId={machine.id} selectedPaneId={null} drawerOpen={drawerOpen} actions={actions}
        carrierLost={changed && lost ? { at: Date.now(), retry() {} } : null}
        onSelect={() => {}} onNew={() => {}} onUsageLogin={() => {}} />
    </SettingsProvider>);
    let available = true;
    using _api = spyOn(globalThis, "fetch").mockImplementation((async (input) => {
      if (!(input instanceof Request ? input.url : input.toString()).includes("/system")) return Response.json({}, { status: 404 });
      return available ? Response.json(REPORT) : Response.json({}, { status: 503 });
    }) as typeof fetch);
    await render(true);
    expect(document.querySelector(".mobile-load-trigger")).not.toBeNull();
    await render(false);
    available = false;
    await render(false, true);
    await render(true, true);
    expect(document.querySelector(".mobile-load-trigger")).toBeNull();
  });

  it.each([
    {
      description: "uses the fuller disk when rounded percentages tie",
      report: { disks: [
        { path: "/", used: 80 * 1024 ** 3, total: 100 * 1024 ** 3, percent: 80 },
        { path: "/home", used: 1639 * 1024 ** 3, total: 2048 * 1024 ** 3, percent: 80 },
      ] },
      terms: ["CPU ≈1.6 / 8 cores", "Memory 12 / 32 GB", "Disk 1.6 / 2.0 TB"],
      values: ["20%", "38%", "80%"],
    },
    {
      description: "distinguishes idle CPU from unmeasured memory and disk",
      report: { cpu_percent: 0, memory: null, disks: [] },
      terms: ["CPU ≈0 / 8 cores", "Memory", "Disk"],
      values: ["0%", "—Not measured", "—Not measured"],
    },
    {
      description: "rounds busy cores and keeps both byte units when they differ",
      report: {
        cpu_percent: 19.9,
        memory: { used: 500 * 1024 ** 2, total: 2 * 1024 ** 3, percent: 24 },
        disks: [{ path: "/data", used: 500 * 1024 ** 2, total: 2 * 1024 ** 3, percent: 24 }],
      },
      terms: ["CPU ≈1.59 / 8 cores", "Memory 500 MB / 2.0 GB", "Disk 500 MB / 2.0 GB"],
      values: ["20%", "24%", "24%"],
    },
    {
      description: "keeps total cores when CPU use is unavailable and omits unreported memory",
      report: { cpu_percent: null, memory: null },
      terms: ["CPU 8 cores", "Memory", "Disk 220 / 500 GB"],
      values: ["—Not measured", "—Not measured", "44%"],
    },
    {
      description: "omits capacity when no disk is reported",
      report: { disks: [] },
      terms: ["CPU ≈1.6 / 8 cores", "Memory 12 / 32 GB", "Disk"],
      values: ["20%", "38%", "—Not measured"],
    },
  ])("$description in mobile details", async ({ report, terms, values }) => {
    const api = mockSystem({ ...REPORT, ...report, disks: [...(report.disks ?? REPORT.disks)] });
    try {
      await page.render(createElement(SettingsProvider, null, createElement(MobilePcLoad, { machine: localPc(), name: "workstation", options: [], active: true })));
      await api.settle();
      const tracks = document.querySelectorAll(".mobile-load-glance .mobile-load-track");
      expect(Array.from(tracks, (track) => track.hasAttribute("data-unmeasured"))).toEqual(values.map((value) => value === "—Not measured"));
      await act(async () => { page.one<HTMLButtonElement>(".mobile-load-trigger").click(); });

      const details = page.one(".mobile-load-details");
      expect(Array.from(details.querySelectorAll("dt"), (term) => term.textContent)).toEqual([...terms]);
      expect(Array.from(details.querySelectorAll("dd"), (value) => value.textContent)).toEqual([...values]);
    } finally {
      api.restore();
    }
  });
});
