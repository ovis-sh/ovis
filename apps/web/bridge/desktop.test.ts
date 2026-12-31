import { afterEach, expect, it } from "bun:test";
import type { AppAlert, OvisApp } from "../../../packages/protocol/desktop-app.ts";
import { appAlerts, desktopApp } from "./desktop.ts";

const given = globalThis as unknown as { ovisApp?: OvisApp };
afterEach(() => { delete given.ovisApp; });
const app = (shows: boolean): { it: OvisApp; shown: AppAlert[] } => { const shown: AppAlert[] = []; return { shown, it: { version: "0.6.0", window: "main", alert: async (alert) => { shown.push(alert); return shows; } } as Partial<OvisApp> as OvisApp }; };

it("is the desktop app that stands around the page, and nothing in a browser", () => {
  expect(desktopApp()).toBeUndefined();
  const { it: one } = app(true);
  given.ovisApp = one;
  expect(desktopApp()).toBe(one);
});

it("has its alerts on without an address at a push service, and says when the system shows none", async () => {
  const good = app(true), bad = app(false), { alerts, troubled } = appAlerts(good.it);
  expect([alerts.can, alerts.phone!.now(), await alerts.phone!.ask(), await alerts.on(), await alerts.anew(), await troubled()]).toEqual([true, "granted", "granted", true, true, null]);
  expect(await alerts.test()).toBe("sent");
  expect(good.shown).toEqual([expect.objectContaining({ title: "Ovis", open: "/settings/alerts", silent: false })]);
  expect(await appAlerts(bad.it).alerts.test()).toBe("failed");
});
