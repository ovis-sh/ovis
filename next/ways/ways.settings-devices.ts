import { deepEqual, equal, ok } from "node:assert/strict";
import { gone, see, until, type Ways } from "./ways.ts";

const DESKTOP = { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 } } as const;

export const SETTINGS_DEVICES_WAYS: Ways = {
  "settings devices and account manage devices, pairing codes, PCs, relay, audit, and sign out": { ...DESKTOP, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    pc.dev.authVia = "device";
    pc.dev.accountId = "acc_1234567890abcdef";
    pc.dev.accountProvider = "github";
    pc.dev.accountFail = true;
    pc.dev.devices = [
      { id: "0000000000000001", label: "Chrome (Mac)", role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: new Date().toISOString(), current: true },
      { id: "0000000000000002", label: "Ovis app (iPhone)", role: "drive", created_at: "2026-12-21T00:00:00Z", last_seen_at: new Date().toISOString(), current: false, via_relay: true, connection: { route: "lan", rtt_ms: 7, since: "2026-12-21T00:00:00Z" } },
    ];
    pc.dev.relayUsage = { session: { sent: 2048, received: 4096, seconds: 120 }, today: { sent: 2048, received: 4096 }, last_7_days: { sent: 10240, received: 20480 } };

    const logs: string[] = [];
    page.on("console", (msg) => logs.push(msg.text()));

    await open("/next/settings/environments");
    await see(page.getByRole("heading", { name: "PCs & devices", level: 1 }));
    // Account card fails first, then succeeds on Retry
    const accAlert = page.getByRole("alert").filter({ hasText: "Account status failed" });
    await see(accAlert);
    pc.dev.accountFail = false;
    await accAlert.getByRole("button", { name: "Retry" }).click();
    await see(page.getByText("Signed in with GitHub"));
    await see(page.getByText("acc_12345678"));

    // Devices list + Check now + Rename + Confirm-before-remove
    await see(page.getByText("Chrome (Mac)"));
    await see(page.getByText("Ovis app (iPhone)"));
    await see(page.getByText("Connected to this PC now · Same network · 7 ms"));
    await page.getByRole("button", { name: "Check now" }).click();
    await until(() => pc.dev.deviceChecks === 1);

    await page.getByRole("button", { name: "Rename Ovis app (iPhone)" }).click();
    const devInput = page.getByRole("textbox", { name: "Device name" });
    await devInput.fill("Work iPhone");
    await page.getByRole("button", { name: "Save name" }).click();
    await see(page.getByText("Work iPhone"));

    // Removing a device asks first: Cancel keeps it, Confirm removes it
    await page.getByRole("button", { name: "Remove Work iPhone from this PC" }).click();
    const dlg = page.getByRole("alertdialog");
    await see(dlg.getByText("Remove Work iPhone from this PC?"));
    await dlg.getByRole("button", { name: "Cancel" }).click();
    await gone(dlg);
    await see(page.getByText("Work iPhone"));
    await page.getByRole("button", { name: "Remove Work iPhone from this PC" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
    await gone(page.getByText("Work iPhone"));

    // Pairing code: never in localStorage, URL, or console; leaves page on expiry and on use
    pc.dev.pairTtlMs = 700;
    pc.dev.pairForPc = "ovis-pc:secret-token-xyz";
    await page.getByRole("button", { name: "Add a connection" }).click();
    const sheet = page.getByRole("dialog", { name: "Add a connection" });
    // it lies over the settings and goes alone
    await see(sheet);
    await page.keyboard.press("Escape");
    await gone(sheet);
    await see(page.getByRole("dialog", { name: "Settings" }));
    await page.getByRole("button", { name: "Add a connection" }).click();
    await see(sheet);
    equal(await sheet.evaluate((el) => { const { x, y, width } = el.getBoundingClientRect(); return el.contains(el.ownerDocument.elementFromPoint(x + width / 2, y + 20)); }), true);
    await sheet.getByRole("button", { name: "Get a pairing code" }).click();
    const shownCode = (await sheet.locator("output").textContent())?.replace(/\s/g, "") ?? "";
    equal(shownCode.length, 6);
    const leaked = await page.evaluate((code) => Object.values(localStorage).some((v) => v.includes(code) || v.includes("secret-token-xyz")) || location.href.includes(code), shownCode);
    equal(leaked, false);
    equal(logs.some((l) => l.includes(shownCode) || l.includes("secret-token-xyz")), false);
    // Code leaves the page once expired
    await see(sheet.getByText("This code expired."));
    equal(await sheet.locator("output").count(), 0);

    // Second code leaves the page once used (new device joins)
    pc.dev.pairTtlMs = 60_000;
    await sheet.getByRole("button", { name: "Get a pairing code" }).click();
    await see(sheet.locator("output"));
    pc.dev.devices = [...pc.dev.devices, { id: "0000000000000003", label: "Pixel 9", role: "drive", created_at: new Date().toISOString(), last_seen_at: new Date().toISOString(), current: false }];
    await gone(sheet.locator("output"));
    await see(page.getByText("Paired: Pixel 9."));

    // Add PC by address: refusal first, then success clears code input
    await sheet.getByRole("tab", { name: "Add PC by address" }).click();
    pc.dev.addressPcRefusal = "wrong_code";
    await sheet.getByRole("textbox", { name: "PC address" }).fill("https://lab.example.com");
    await sheet.getByRole("textbox", { name: "Pairing code" }).fill("654321");
    await sheet.getByRole("button", { name: "Connect" }).click();
    await see(sheet.getByText("That code is wrong, spent or expired. Show a new code on that PC and type it."));
    // what the PC says of one address is not said of another one that was typed meanwhile
    const later = pc.hold(/machines\/address/), connect = sheet.getByRole("button", { name: "Connect", exact: true });
    await connect.click();
    await see(sheet.getByRole("button", { name: "Connecting" }));
    await sheet.getByRole("textbox", { name: "PC address" }).fill("https://other.example.com");
    later();
    await see(connect);
    equal(await sheet.getByRole("alert").count(), 0);
    pc.dev.addressPcRefusal = null;
    await sheet.getByRole("textbox", { name: "PC address" }).fill("https://lab.example.com");
    await sheet.getByRole("textbox", { name: "Pairing code" }).fill("654321");
    await connect.click();
    await see(sheet.getByText("Added lab."));
    equal(await sheet.getByRole("textbox", { name: "Pairing code" }).inputValue(), "");
    await sheet.getByRole("button", { name: "Close" }).click();
    await gone(sheet);

    // Other PCs: rename, disconnect, remove with confirmation
    await see(page.getByText("맥미니", { exact: true }));
    await page.getByRole("button", { name: "Remove PC 맥미니" }).click();
    await see(page.getByRole("alertdialog").getByText("Remove PC 맥미니?"));
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove PC" }).click();
    await until(() => pc.keeps.some(([id, m]) => id === "mini" && m === "DELETE"));

    // More settings: Show in sidebar, Remote action log, Ovis relay, Relay data, Revoke all, Sign out
    await page.getByText("More settings").click();
    await see(page.getByText("/home/me/.ovis/audit.jsonl"));
    await see(page.getByText("Relay data"));
    await see(page.getByText("2 KB"));
    const hideSwitch = page.getByRole("switch", { name: "Show 맥미니 in sidebar" });
    await hideSwitch.click();
    equal(await hideSwitch.getAttribute("aria-checked"), "false");
    ok(JSON.parse(await page.evaluate(() => localStorage.getItem("ovis:hidden-pcs") ?? "[]")).includes("mini"));

    const relaySwitch = page.getByRole("switch", { name: "Let this PC be reached from anywhere" });
    await relaySwitch.click();
    await see(page.getByText("Online · Incoming connections to this PC (0)"));
    await see(page.getByRole("switch", { name: "Direct connection" }));

    // Revoke all asks confirmation first
    await page.getByRole("button", { name: "Revoke all" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Revoke all" }).click();
    await see(page.getByText("Every paired device was revoked."));

    // Sign out of this PC asks confirmation first
    await page.getByRole("button", { name: "Sign out of this PC" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click();
    await see(page.getByText("Signed out of this browser."));
    equal(pc.dev.signedOut, true);
    void pcs;
  } },

  "settings devices handle refusals with retry, watch-only mode, and an away PC": { ...DESKTOP, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    pc.dev.authVia = "device";
    pc.dev.devices = [
      { id: "0000000000000001", label: "My Phone", role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: new Date().toISOString(), current: false },
      { id: "0000000000000002", label: "Older Mac", role: "drive", created_at: "2026-12-19T00:00:00Z", last_seen_at: new Date().toISOString(), current: false, remote_revoke: "older" },
    ];
    pcs.get("mini")!.off = true;

    await open("/next/settings/devices");
    await see(page.getByText("My Phone"));
    // Away second PC is explicitly named as offline
    await see(page.getByText("맥미니", { exact: true }));
    await see(page.getByText("No connection"));

    // Refused device rename does not alter device name; retry succeeds
    pc.dev.deviceMutateFail = true;
    await page.getByRole("button", { name: "Rename My Phone" }).click();
    await page.getByRole("textbox", { name: "Device name" }).fill("Renamed Phone");
    await page.getByRole("button", { name: "Save name" }).click();
    await see(page.getByText("Could not rename this device. Try again."));
    pc.dev.deviceMutateFail = false;
    await page.getByRole("button", { name: "Save name" }).click();
    await see(page.getByText("Renamed Phone"));

    // Refused device removal keeps device in list and stays retryable in dialog
    pc.dev.revokeFail = true;
    await page.getByRole("button", { name: "Remove Renamed Phone from this PC" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
    await see(page.getByRole("alertdialog").getByText("Renamed Phone could not be removed. Try again."));
    pc.dev.revokeFail = false;
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
    await gone(page.getByText("Renamed Phone"));

    // Older device explains why this device cannot remove it
    await page.getByRole("button", { name: "Remove Older Mac from this PC" }).click();
    await see(page.getByRole("alertdialog").getByText("Older Mac can't be removed from this device"));
    await page.getByRole("alertdialog").getByRole("button", { name: "Close" }).click();

    // Failed PC disconnect shows retryable error; failed sign-out stays signed in until confirmed
    pc.dev.machineFail = "PC busy";
    await page.getByRole("button", { name: "Disconnect 맥미니" }).click();
    const pcAlert = page.getByRole("alert").filter({ hasText: "PC busy" });
    await see(pcAlert);
    pc.dev.machineFail = null;
    await pcAlert.getByRole("button", { name: "Retry" }).click();
    await gone(pcAlert);
    deepEqual(pc.keeps, [["mini", "PATCH", { enabled: false }]]);

    await page.getByText("More settings").click();
    pc.dev.signOutFail = true;
    await page.getByRole("button", { name: "Sign out of this PC" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click();
    await see(page.getByRole("alertdialog").getByText("Sign-out failed"));
    equal(pc.dev.signedOut, false);
    pc.dev.signOutFail = false;
    await page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click();
    await see(page.getByText("Signed out of this browser."));

    // Watch-only mode hides all write actions and never sends forbidden writes
    pc.dev.signedOut = false;
    pc.watch = true;
    await open("/next/settings/devices");
    await see(page.getByText("This device can only watch."));
    // the pane under the settings asks for its changed files before the page knows that it may only watch
    pc.forbidden = 0;
    await see(page.getByText("Account sign-in and changes require a device that can drive this PC."));
    equal(await page.getByRole("button", { name: "Add a connection" }).count(), 0);
    equal(await page.getByRole("button", { name: /Rename / }).count(), 0);
    equal(pc.forbidden, 0);
  } },

  "settings github saves pull requests only after PC confirms, checks multi-PC gh status, and respects watch-only": { ...DESKTOP, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    pc.dev.githubStatusFail = true;
    const mini = pcs.get("mini")!;
    mini.dev.githubStatus = { gh: "missing" };
    // Mark hatch offline so we verify live + missing + away in one multi-PC view
    pcs.get("hatch")!.off = true;

    await open("/next/settings/github");
    await see(page.getByRole("heading", { name: "GitHub", level: 1 }));
    // Multi-PC status: own PC fails first -> retry -> @alice; mini missing -> Install gh; hatch away -> No connection
    await see(page.getByText("Couldn't read gh on this PC."));
    await see(page.getByText("GitHub CLI (gh) is not installed."));
    await see(page.getByRole("link", { name: "Install gh" }));
    await see(page.getByText("호스트해치", { exact: true }));
    await see(page.getByText("No connection"));

    pc.dev.githubStatusFail = false;
    pc.dev.githubStatus = { gh: "found", accounts: [{ host: "github.com", login: "alice", active: true }, { host: "github.com", login: "old", active: false }] };
    await page.getByRole("button", { name: "Retry" }).click();
    await see(page.getByText("@alice"));
    equal(await page.getByText("@old").count(), 0);

    // Show pull requests does NOT flip on failure; Retry saves and updates switch + localStorage
    const prSwitch = page.getByRole("switch", { name: "Show pull requests" });
    equal(await prSwitch.getAttribute("aria-checked"), "true");
    pc.preferencesFail = true;
    await prSwitch.click();
    const prAlert = page.getByRole("alert").filter({ hasText: "Could not save this setting on the PC." });
    await see(prAlert);
    equal(await prSwitch.getAttribute("aria-checked"), "true");
    pc.preferencesFail = false;
    await prAlert.getByRole("button", { name: "Retry" }).click();
    await gone(prAlert);
    equal(await prSwitch.getAttribute("aria-checked"), "false");
    equal(pc.preferences["showPullRequests"], false);

    // GitHub sign-in failure shows alert and stays on Settings; retry opens sign-in terminal pane
    pc.dev.githubSignInFail = true;
    await page.getByRole("button", { name: "Sign in again" }).click();
    await see(page.getByText("Couldn't open the sign-in tab."));
    pc.dev.githubSignInFail = false;
    await page.getByRole("button", { name: "Sign in again" }).click();
    await page.waitForURL("**/next/pane/gh-signin-1/terminal");
    equal(pc.dev.githubSignIns, 1);

    // Watch-only disables PR toggle and hides GitHub CLI sign-in section
    pc.watch = true;
    await open("/next/settings/github");
    await see(page.getByText("This device can only watch."));
    equal(await page.getByRole("switch", { name: "Show pull requests" }).isDisabled(), true);
    equal(await page.getByText("GitHub CLI sign-in").count(), 0);
  } },

  "settings devices and github on a phone fit 390px without sideways scrolling": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.accountId = "acc_1234567890abcdef";
    pc.dev.accountProvider = "github";
    pc.dev.devices = [{ id: "0000000000000001", label: "Ovis app (iPhone)", role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: new Date().toISOString(), current: true, via_relay: true }];
    pc.dev.githubStatus = { gh: "found", accounts: [{ host: "github.com", login: "alice", active: true }] };

    await open("/next/settings");
    await see(page.getByRole("heading", { name: "Settings", level: 1 }));
    await see(page.getByText("Connections"));
    for (const label of ["PCs & devices", "GitHub"]) {
      await page.getByRole("link", { name: label }).tap();
      await see(page.getByRole("heading", { name: label, level: 1 }));
      if (label === "PCs & devices") {
        await page.getByText("More settings").tap();
        equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
        await page.getByRole("button", { name: "Add a connection" }).tap();
        await see(page.getByRole("dialog", { name: "Add a connection" }));
        equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
        await page.getByRole("dialog", { name: "Add a connection" }).getByRole("button", { name: "Close" }).tap();
      } else {
        await see(page.getByText("@alice"));
        equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
      }
      await page.getByRole("link", { name: "Back to settings" }).tap();
      await see(page.getByRole("heading", { name: "Settings", level: 1 }));
    }
    await page.getByRole("button", { name: "Close settings" }).tap();
    await until(() => !new URL(page.url()).pathname.startsWith("/next/settings"));
  } },
};
