import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { MockPairedDevice } from "./server-devices.ts";
import type { ScriptedPc } from "./server.ts";
import { gone, see, until, type Ways } from "./ways.ts";

const DESKTOP = { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 } } as const;
const KB = 1024, NONE = { sent: 0, received: 0 };
/** What went out to the PC for its relay. */
function asked(page: Page): string[] {
  const all: string[] = [];
  page.on("request", (request) => { const { pathname } = new URL(request.url()); if (request.method() === "POST" && pathname.startsWith("/api/relay/")) all.push(pathname.slice("/api/relay/".length)); });
  return all;
}
const more = async (page: Page): Promise<void> => { await page.getByText("More settings").click(); await see(page.getByText("Remote action log")); };
const row = (page: Page, name: string): Locator => page.locator("[data-row]").filter({ hasText: name });
/** A PC that is reached through the relay, by whoever sits at it. */
const online = (pc: ScriptedPc, sessions = 0): void => { pc.gone("question:q1"); pc.dev.relayStatus = { phase: "online", blocked: null, error: null, sessions, direct: { on: false } }; };

export const RELAY_WAYS: Ways = {
  "what went through the relay is told for each PC by session, day and week, within its card on a phone, and not at all where nothing did": { size: { width: 390, height: 844 }, async walk({ page, pc, pcs, open }) {
    online(pc);
    await open("/next/settings/devices");
    await more(page);
    await see(page.getByText("Ovis relay", { exact: true }));
    equal(await page.getByText("Relay data").count(), 0);
    pc.dev.relayUsage = { session: { sent: 2 * KB, received: 3 * KB, seconds: 120 }, today: { sent: 4 * KB, received: 5 * KB }, last_7_days: { sent: 6 * KB, received: 1234567 * KB } };
    pcs.get("mini")!.dev.relayUsage = { session: { ...NONE, seconds: 5 }, today: NONE, last_7_days: { sent: 9 * KB, received: 0 } };
    await page.reload();
    await more(page);
    const tables = page.getByRole("table");
    await see(tables.first());
    const cells = await tables.first().getByRole("row").evaluateAll((rows) => rows.slice(1).map((one) => [...one.querySelectorAll("th, td")].map((cell) => cell.textContent!)));
    deepEqual(cells.map(([name]) => name), ["Since Ovis started 2m ago", "Today", "Last 7 days"]);
    deepEqual(cells.map(([, ...said]) => said.map((one) => one.replace(/\s/g, " "))), [["2 KB", "3 KB"], ["4 KB", "5 KB"], ["6 KB", "1.2 GB"]]);
    equal(await tables.count(), 2);
    const [card, all] = [await tables.first().evaluate((one) => one.parentElement!.getBoundingClientRect().toJSON() as DOMRect), await tables.first().locator("th, td").evaluateAll((every) => every.map((one) => one.getBoundingClientRect().right))];
    ok(all.every((right) => right <= card.right + 1), JSON.stringify([card.right, all]));
    equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
  } },

  "a relay that does not start says why, and is tried again from there": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.relayStartError = "the key store is locked";
    const sent = asked(page), relay = page.getByRole("switch", { name: "Let this PC be reached from anywhere" });
    await open("/next/settings/devices");
    await more(page);
    await see(page.getByText("Off. Nothing goes through the relay."));
    await relay.click();
    const alert = page.getByRole("alert").filter({ hasText: "the key store is locked" });
    await see(alert);
    equal(await relay.getAttribute("aria-checked"), "false");
    pc.dev.relayStartError = null;
    await alert.getByRole("button", { name: "Retry" }).click();
    await see(page.getByText("Online · Incoming connections to this PC (0)"));
    await gone(alert);
    deepEqual([await relay.getAttribute("aria-checked"), sent], ["true", ["start", "start"]]);
  } },

  "the PC gets another name on the relay only by a yes, and keeps the one it has where that failed": { ...DESKTOP, async walk({ page, pc, open }) {
    online(pc, 2);
    const sent = asked(page), sure = page.getByRole("alertdialog"), reset = row(page, "Reset relay identity").getByRole("button", { name: "Reset" });
    await open("/next/settings/devices");
    await more(page);
    await see(page.getByText("Online · Incoming connections to this PC (2)"));
    await reset.click();
    await see(sure.getByText("Phones paired through the relay will need to scan a new code."));
    await sure.getByRole("button", { name: "Cancel" }).click();
    await gone(sure);
    deepEqual(sent, []);
    pc.dev.relayFail = true;
    await reset.click();
    await sure.getByRole("button", { name: "Reset" }).click();
    await see(sure.getByText("Relay action failed"));
    pc.dev.relayFail = false;
    await sure.getByRole("button", { name: "Reset" }).click();
    await gone(sure);
    deepEqual(sent, ["reset-identity", "reset-identity"]);
  } },

  "a PC that is reached by Tailscale Serve alone offers no relay, and says why": { ...DESKTOP, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.relayStatus = { phase: "off", blocked: "serve_only", error: null, sessions: 0 };
    await open("/next/settings/devices");
    await more(page);
    await see(page.getByText("Blocked: OVIS_TAILSCALE_SERVE_ONLY says tailscale serve is the only way in."));
    equal(await page.getByRole("switch", { name: "Let this PC be reached from anywhere" }).count() + await page.getByText("Reset relay identity").count(), 0);
  } },

  "a device says by which way it is here and how far that is, and one of the relay that has gone says since when": { ...DESKTOP, async walk({ page, pc, open }) {
    online(pc);
    const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString(), one = (id: number, label: string, rest: Partial<MockPairedDevice>): MockPairedDevice => ({ id: String(id).padStart(16, "0"), label, role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: ago(0), current: false, via_relay: true, ...rest });
    pc.dev.devices = [one(1, "Phone here", { connection: { route: "relay", rtt_ms: 41.6, since: ago(3) } }), one(2, "Phone at home", { connection: { route: "lan", rtt_ms: null, since: ago(3) } }), one(3, "Phone that left", { last_seen_at: ago(180) }), one(4, "Browser of the house", { last_seen_at: ago(180), via_relay: undefined } as unknown as Partial<MockPairedDevice>)];
    await open("/next/settings/devices");
    await see(page.getByText("Phone here"));
    const says = async (label: string): Promise<string> => (await row(page, label).first().innerText()).replaceAll("\n", " ");
    ok((await says("Phone here")).includes("Connected to this PC now · Relay · 42 ms"), await says("Phone here"));
    const home = await says("Phone at home");
    ok(home.includes("Connected to this PC now · Same network") && !home.includes(" ms"), home);
    ok((await says("Phone that left")).includes("Offline · last seen"), await says("Phone that left"));
    // a browser that is not on the relay may be open all the same
    const house = await says("Browser of the house");
    ok(house.includes("Last seen") && !house.includes("Offline"), house);
    await until(async () => await page.getByRole("button", { name: "Check now" }).count() === 1);
  } },
};
