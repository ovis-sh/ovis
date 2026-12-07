import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import type { UpdateStatus } from "../../shared/update.ts";
import * as api from "./api.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { useUpdates } from "./updates.ts";

const PAGE_BUILD = "a".repeat(40);
const PC_RELEASE = "b".repeat(40);

const managed: UpdateStatus = {
  managed: true, auto_update: false, phase: "idle", current_revision: PC_RELEASE, latest_revision: PC_RELEASE,
  current_version: "0.5.14", latest_version: "0.5.14", available: false, checked_at: null, blocked_reason: null, error: null,
};

describe("the reload line for a PC that runs another release than this page", () => {
  let page: Page;
  let hook: ReturnType<typeof useUpdates>;
  let restore: () => void;

  beforeEach(() => {
    Object.assign(globalThis, { __APP_REVISION__: PAGE_BUILD });
    const status = spyOn(api, "fetchUpdateStatus").mockResolvedValue(managed);
    const installed = spyOn(api, "fetchInstalledNotes").mockReturnValue(new Promise(() => {}));
    restore = () => { status.mockRestore(); installed.mockRestore(); Reflect.deleteProperty(globalThis, "__APP_REVISION__"); };
  });
  afterEach(async () => {
    try { await page.close(); } finally { restore(); }
  });

  async function open(url: string, hosted: boolean): Promise<void> {
    page = openPage(url);
    if (hosted) {
      const meta = page.window.document.createElement("meta");
      meta.setAttribute("name", "ovis-shell");
      meta.setAttribute("content", "relay");
      page.window.document.head.appendChild(meta);
    }
    function Probe() { hook = useUpdates(true); return null; }
    await page.render(createElement(Probe));
    await act(async () => { await api.fetchUpdateStatus(); });
    expect(hook.status?.current_revision).toBe(PC_RELEASE);
  }

  it("asks for no reload on the hosted shell's page, whose client a reload does not change", async () => {
    await open(`http://localhost/s/${"c".repeat(32)}/`, true);
    expect(hook.reload).toBeNull();
  });

  it("still says the app was updated on the PC's own page, which a reload brings up to its release", async () => {
    await open("http://localhost/", false);
    expect(hook.reload).toBe("updated");
  });
});
