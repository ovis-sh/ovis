import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";

import type { PairedDevice } from "../../shared/protocol.ts";
import { keepShellAccount } from "../lib/account/hostedSignIn.ts";
import * as RemoveDevice from "../lib/account/removeDevice.ts";
import type { RegisteredDevice } from "../lib/account/registeredDevices.ts";
import { AccountService, indexedAccountService } from "../lib/account/service.ts";
import * as SignInKey from "../lib/account/signInKey.ts";
import { indexedAccountStore, type AccountSession, type SignInKey as Key } from "../lib/account/store.ts";
import * as Api from "../lib/api.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { DEVICES_CHANGED_EVENT } from "../lib/useRelay.ts";
import { DevicesPanel } from "./DevicesPanel.tsx";
import { RegisteredDevices } from "./RegisteredDevices.tsx";

let page: Page;
let htmlElement: PropertyDescriptor | undefined;
const spies: { mockRestore(): void }[] = [];
let signedInHere: ReturnType<typeof spyOn<typeof indexedAccountService, "session">>;

beforeEach(() => {
  page = openPage();
  htmlElement = Object.getOwnPropertyDescriptor(globalThis, "HTMLElement");
  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: page.window.HTMLElement });
  // this browser is signed in to no account: the account's own removal is not on offer, only this PC's
  signedInHere = spyOn(indexedAccountService, "session").mockResolvedValue(undefined);
  spies.push(signedInHere);
});

afterEach(async () => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  await page.close();
  if (htmlElement) Object.defineProperty(globalThis, "HTMLElement", htmlElement);
  else Reflect.deleteProperty(globalThis, "HTMLElement");
});

const device = (id: string, label: string, over: Partial<PairedDevice> = {}): PairedDevice =>
  ({ id: id.repeat(16), label, role: "drive", created_at: "2026-11-01T00:00:00.000Z", last_seen_at: null, current: false, ...over });
/** a phone that joined the PC last, as the PC lists its devices to it: its verdict on removing each (server/devices.ts remoteRevoke) */
const phone = device("a", "Ovis app (Android)", { current: true, through_account: true, remote_revoke: "allowed" });

const open = async (devices: PairedDevice[]) => {
  const read = spyOn(Api, "fetchDevices").mockResolvedValue(devices);
  spies.push(read);
  await page.render(createElement(SettingsProvider, null, createElement(DevicesPanel, { auth: null })));
  await act(async () => {});
  /** the PC lists its devices again, as it does when they change */
  return async (again: PairedDevice[]) => {
    read.mockResolvedValue(again);
    await act(async () => { window.dispatchEvent(new page.window.Event(DEVICES_CHANGED_EVENT) as unknown as Event); });
  };
};
const press = (label: string) => act(async () => { page.one<HTMLButtonElement>(`button[aria-label="${label}"]`).click(); });
const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const buttons = () => [...dialog()!.querySelectorAll("button")].map((button) => button.textContent);

it("offers no removal the PC refuses: a device older than this one is removed on that PC, or from a device added before it", async () => {
  const revoke = spyOn(Api, "revokeDevice").mockResolvedValue(undefined);
  spies.push(revoke);
  const desktop = device("b", "Ovis Desktop (Windows)", { through_account: true, remote_revoke: "older" });
  const browser = device("c", "Chrome (Linux)", { remote_revoke: "older" });
  await open([phone, desktop, browser]);

  await press("Remove Ovis Desktop (Windows)");
  expect(buttons()).toEqual(["Close"]);
  expect(dialog()!.textContent).toContain("Remove it on that PC, or from a device that was added to that PC before it.");
  await act(async () => { dialog()!.querySelector("button")!.click(); });
  expect(dialog()).toBeNull();

  // a device paired with a code here is held to the same order: its press tells, and arms no removal
  await press("Remove Chrome (Linux) from this PC");
  expect(buttons()).toEqual(["Close"]);
  expect(revoke).not.toHaveBeenCalled();
});

it("removes a device the PC lets this one remove, and tells a refusal it has no words for in the app's own", async () => {
  const revoke = spyOn(Api, "revokeDevice").mockRejectedValueOnce(new Api.ApiError("/api/devices/x", 403, "the PC's own English", "made_up_refusal"));
  spies.push(revoke);
  const newer = device("d", "Ovis Desktop (macOS)", { through_account: true, remote_revoke: "allowed" });
  await open([phone, newer]);

  await press("Remove Ovis Desktop (macOS)");
  expect(buttons()).toEqual(["Cancel", "Remove from this PC"]);
  const confirm = () => act(async () => { [...dialog()!.querySelectorAll("button")].at(-1)!.click(); });
  await confirm();
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe("Ovis Desktop (macOS) could not be removed. Try again.");

  revoke.mockResolvedValue(undefined);
  await confirm();
  expect(revoke.mock.calls).toEqual([[newer.id], [newer.id]]);
  expect(dialog()).toBeNull();
});

it("follows the PC's verdict as the list reads it now, under a dialog already open", async () => {
  const revoke = spyOn(Api, "revokeDevice").mockResolvedValue(undefined);
  spies.push(revoke);
  const desktop = device("d", "Ovis Desktop (macOS)", { through_account: true, remote_revoke: "allowed" });
  const listAgain = await open([phone, desktop]);
  await press("Remove Ovis Desktop (macOS)");
  expect(buttons()).toEqual(["Cancel", "Remove from this PC"]);

  await listAgain([phone, { ...desktop, remote_revoke: "older" }]);
  expect(buttons()).toEqual(["Close"]);
  expect(revoke).not.toHaveBeenCalled();
});

it("offers Remove older sign-ins only when the PC lets this device remove each of them, and its open dialog follows the PC's verdict", async () => {
  const older = (first: "older" | "allowed") => [
    device("b", "Ovis Desktop (Windows)", { through_account: true, remote_revoke: first }),
    device("e", "Ovis Desktop (Windows)", { through_account: true, created_at: "2026-11-05T00:00:00.000Z", remote_revoke: "allowed" }),
  ];
  const newest = device("c", "Ovis Desktop (Windows)", { through_account: true, created_at: "2026-11-20T00:00:00.000Z", remote_revoke: "allowed" });
  const launcher = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Remove older sign-ins");
  // one of the two the PC refuses: the press that would remove both is not offered
  const listAgain = await open([phone, ...older("older"), newest]);
  expect(document.querySelector("[data-older-of]")!.textContent).toContain("2 older sign-ins of this device");
  expect(launcher()).toBeUndefined();

  await listAgain([phone, ...older("allowed"), newest]);
  await act(async () => { launcher()!.click(); });
  expect(buttons()).toEqual(["Cancel", "Remove"]);
  await listAgain([phone, ...older("older"), newest]);
  expect(buttons()).toEqual(["Close"]);
  expect(dialog()!.textContent).toContain("Remove them on that PC, or from a device that was added to that PC before them.");
});

it.each([
  ["an unknown refusal", new Api.ApiError("/api/devices/revoke-all", 401, "token required", "unauthorized"), "Nothing was revoked. Try again."],
  // a gateway's words in parentheses are no log reference: only the PC's own internal error names one
  ["a gateway's failure", new Api.ApiError("/api/devices/revoke-all", 503, "backend did not respond (gateway)", null), "Nothing was revoked. Try again."],
  ["the PC's internal error", new Api.ApiError("/api/devices/revoke-all", 500, "internal error (4f2a)", "internal_error"),
    "Nothing was revoked: the PC could not save the change. Try again; if it keeps failing, look up 4f2a in the server's log on the PC."],
] as const)("tells a Revoke all the PC refused with %s in the app's own words", async (_case, refusal, shown) => {
  spies.push(spyOn(Api, "revokeAllDevices").mockRejectedValue(refusal));
  await open([phone, device("e", "Chrome (Linux)")]);
  await act(async () => { [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Revoke all")!.click(); });
  await act(async () => { [...dialog()!.querySelectorAll("button")].at(-1)!.click(); });
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe(shown);
});

/**
 * A device of the account added before this one (account device 2, this one 5): the account removes it only after a fresh
 * sign-in of this device's own, which Sign in again to remove does in place, then with the key that sign-in registers (7).
 */
const SIGNED_IN = { account: "acct", provider: "github", service: "https://account.example", sign_in_id: "s", access_token: "a", refresh_token: "r", expires_at: Date.now() + 3_600_000 } satisfies AccountSession;
const accountRows = (me: { no: number; key: string }): RegisteredDevice[] => [
  { key: "k-old", no: 2, label: "Ovis Desktop (Windows)", os: "windows", lastUse: null, current: false },
  { key: me.key, no: me.no, label: "Ovis app (Android)", os: "android", lastUse: null, current: true },
];
const keyOf = (sign_in_id: string, no: number, spki: string): Key => ({ account: "acct", sign_in_id, no, key: { public_spki: spki, private_key: {} as CryptoKey } } as Key);
function signedInAccount() {
  let me = { session: SIGNED_IN as AccountSession, key: keyOf("s", 5, "k-me") };
  const signInsAgain: unknown[][] = [];
  signedInHere.mockImplementation(async () => me.session);
  spies.push(spyOn(AccountService.prototype, "session").mockImplementation(async () => me.session));
  spies.push(spyOn(AccountService.prototype, "registeredDevices").mockImplementation(async () => ({ rows: accountRows({ no: me.key.no!, key: me.key.key.public_spki }), olderRemoval: true })));
  spies.push(spyOn(indexedAccountStore, "get").mockImplementation((async (name: string) => name === "signin_key" ? me.key : name === "session" ? me.session : undefined) as typeof indexedAccountStore.get));
  // the fresh sign-in's key, registered with the account as its newest device
  spies.push(spyOn(SignInKey, "signInKey").mockImplementation(async (_store, _service, fresh) => { me = { session: fresh!, key: keyOf(fresh!.sign_in_id!, 7, "k-new") }; return me.key as Key & { no: number }; }));
  const block = spyOn(RemoveDevice, "blockAccountDevice").mockResolvedValue(undefined);
  spies.push(block);
  keepShellAccount({ signOut() {}, signOutEverywhere: async () => null, leave: async () => ({ left: true, message: null }), deleteAccount: async () => null,
    freshSignIn: async (...args) => { signInsAgain.push(args); return { ...SIGNED_IN, sign_in_id: "fresh" }; } });
  return { signInsAgain, block };
}

it("removes a device added before this one from the account after Sign in again to remove, signed in again in place", async () => {
  const { signInsAgain, block } = signedInAccount();
  const revoke = spyOn(Api, "revokeDevice").mockResolvedValue(undefined);
  spies.push(revoke);
  try {
    const desktop = device("b", "Ovis Desktop (Windows)", { through_account: true, account_device_key: "k-old", remote_revoke: "older" });
    await open([{ ...phone, account_device_key: "k-me" }, desktop]);
    await act(async () => {});
    await press("Remove Ovis Desktop (Windows)");
    expect(dialog()!.querySelector("h2")!.textContent).toBe("Remove Ovis Desktop (Windows) from your account and every PC?");
    expect(buttons()).toEqual(["Cancel", "Sign in again to remove"]);
    await act(async () => { [...dialog()!.querySelectorAll("button")].at(-1)!.click(); });
    expect(signInsAgain.map((args) => [(args[0] as AccountSession).sign_in_id, args[2]])).toEqual([["s", "remove-older-device"]]);
    expect(block.mock.calls.map(([, account, row, key]) => [account, row.key, row.no, key.no])).toEqual([["acct", "k-old", 2, 7]]);
    expect(revoke.mock.calls).toEqual([[desktop.id]]);
    expect(dialog()).toBeNull();
  } finally { keepShellAccount(null); }
});

it("offers Manage account's My devices the same Sign in again to remove for a device added before this one", async () => {
  const { signInsAgain, block } = signedInAccount();
  try {
    await page.render(createElement(SettingsProvider, null, createElement(RegisteredDevices, { account: "acct", pcHere: false, settling: false, legacy: null })));
    await act(async () => {});
    await act(async () => { [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Remove")!.click(); });
    expect(buttons()).toEqual(["Cancel", "Sign in again to remove"]);
    await act(async () => { [...dialog()!.querySelectorAll("button")].at(-1)!.click(); });
    expect(signInsAgain.map((args) => args[2])).toEqual(["remove-older-device"]);
    expect(block.mock.calls.map(([, account, row, key]) => [account, row.key, key.no])).toEqual([["acct", "k-old", 7]]);
    expect(dialog()).toBeNull();
  } finally { keepShellAccount(null); }
});
