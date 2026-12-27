import { indexedAccountService } from "../../packages/account/service.ts";
import { AccountServiceError, accountProvidersOf, AccountServiceUnreachableError, offeredProviders, pcAccountServiceOf, shellAccountServiceOf, SignedOutError } from "../../packages/account/service-wire.ts";
import { startDeviceSignIn, startLinkPageSignIn } from "../../packages/account/deviceSignIn.ts";
import { ACCOUNT_SESSION_EVENT, ACCOUNT_PROVIDERS, type AccountProvider, type AccountSession, indexedAccountStore, watchAccountWrites } from "../../packages/account/store.ts";
import { beginSignIn, SignInError } from "../../packages/account/signin.ts";
import { ACCOUNT_OS_NAMES, accountLabel } from "../../packages/protocol/account-asker.ts";
import type { Account, AccountRefusal, SignedIn, SignInEnd } from "../client/way.ts";
import { addPc, blockAccountDevice, signsHere } from "./lib/account/manage.ts";
import { ACCOUNT_PCS_CHANGED_EVENT } from "./lib/account/myPcs.ts";
import { nativeSignIn, nativeSignInAvailable } from "./lib/account/native.ts";
import { ownWindowRedirect, ownWindowSignIn } from "./lib/account/ownWindow.ts";
import { trySignInKey } from "./lib/account/signInKey.ts";
import { inNativeApp } from "./lib/nativeApp.ts";
import { deviceOs, thisDeviceLabel } from "./lib/phone.ts";
import { indexedDeviceStore } from "./lib/relay/device.ts";
import { serverIdOfPath, shellMode } from "./lib/shellMode.ts";

const store = indexedAccountStore, patience = (): AbortSignal => AbortSignal.timeout(15_000);
const os = () => deviceOs(navigator.userAgent, navigator.maxTouchPoints);
/** Only what kind of fault it was: what a service says may have more in it. */
const warn = (what: string, error: unknown): void => { console.warn(`Ovis: ${what}`, error instanceof AccountServiceError ? error.code : error instanceof Error ? error.name : ""); };

function refusal(error: unknown): AccountRefusal {
  if (error instanceof SignedOutError) return "signed_out";
  if (error instanceof AccountServiceUnreachableError) return "unreachable";
  switch (error instanceof AccountServiceError ? error.code : "") {
    case "reauth_required": case "session_not_fresh": return "old_sign_in";
    case "own_sign_in_required": return "other_sign_in";
    case "method_settling": return "new_way_in";
    case "pc_add_cap": return "too_many";
    default: return "failed";
  }
}
/** Tells why it was not done, or null. */
async function tried(what: string, act: () => Promise<unknown>): Promise<AccountRefusal | null> {
  try { await act(); return null; } catch (error) { warn(what, error); return refusal(error); }
}
const changed = (): void => { window.dispatchEvent(new Event(ACCOUNT_PCS_CHANGED_EVENT)); };

/** A request to the PC that has served this page, from its own window. */
const ask = (path: string, body?: object): Promise<Response> => fetch(path, body ? { method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify(body) } : { cache: "no-store" });

/** All that is done from here is done for `session`, whoever signs in after it. */
async function signedIn(session: AccountSession, hosted: boolean, isOwnWindow: boolean): Promise<SignedIn> {
  const service = indexedAccountService.forSignIn(session), own = service.ownSignIn(patience()).catch(() => false);
  return {
    provider: session.provider, account: session.account,
    devices: async () => {
      const [listed, key, isOwn] = await Promise.all([service.registeredDevices(), store.get("signin_key"), own]);
      if (listed === null) return null;
      const signs = isOwn && signsHere(key, session, listed.rows) ? key : null;
      return listed.rows.map((row) => ({
        id: row.key, name: row.label, no: row.no, os: row.os && ACCOUNT_OS_NAMES[row.os], lastUse: row.lastUse, current: row.current,
        ...signs && !row.current ? { remove: () => tried("the device was not removed", () => blockAccountDevice(service, session.account, row, signs)) } : {},
      }));
    },
    pcs: async () => {
      const [pcs, isOwn] = await Promise.all([service.listPcs(patience()), own]);
      return pcs.map(({ server_id: id, label, last_seen_at: seen }) => ({
        id, name: accountLabel(label) || id.slice(0, 8), seen: seen === null ? null : Date.parse(seen),
        ...isOwn ? { remove: () => tried("the PC was not removed", async () => {
          await service.deletePc(id);
          // the pairing this device has with it would bring it back into the list
          const saved = hosted ? await indexedDeviceStore.get(id) : undefined;
          if (saved) await indexedDeviceStore.removeRow(id, saved.device_id, saved.public_spki);
          changed();
        }) } : {},
      }));
    },
    signOut: () => service.signOut(),
    ...!isOwnWindow ? {} : { addThisPc: async () => {
      try { const added = await addPc(service, session, os(), ask); changed(); return added; }
      catch (error) { warn("this PC was not added", error); return refusal(error); }
    }, takeAdded: async () => {
      const answer = await ask("/api/account/one-press", { account: session.account }), code = answer.ok ? null : (await answer.json().catch(() => null) as { error?: { code?: string } } | null)?.error?.code;
      return answer.ok || code === "in_account" ? "done" : code === "no_admission" || answer.status === 503 ? "waits" : "refused";
    } },
  };
}

function ended(error: unknown, signal: AbortSignal): SignInEnd {
  if (signal.aborted) return "cancelled";
  warn("the sign-in did not finish", error);
  if (error instanceof SignInError) return error.code === "denied" || error.code === "expired" ? error.code : "failed";
  return error instanceof TypeError || (error instanceof AccountServiceError && error.status >= 500) ? "unreachable" : "failed";
}

/** The account as this page may use it: null where it cannot sign in, as a page that a PC hands out without https. */
export async function account(): Promise<Account | null> {
  const hosted = shellMode() === "relay", app = hosted && inNativeApp() && nativeSignInAvailable();
  const service = hosted ? shellAccountServiceOf(document, location.origin, inNativeApp()) : inNativeApp() ? null : pcAccountServiceOf(document, isSecureContext);
  if (service === null) return null;
  /** Whether this is the PC's own window, which alone brings that PC into the account, and where the service may then send a browser back to. */
  const health = hosted ? {} : await ask("/api/health?scope=bridge").then((answer) => answer.json() as Promise<{ own_window?: { port: number } }>).catch(() => ({})), redirect = hosted ? null : ownWindowRedirect(health, location);
  const offered = await offeredProviders(service, accountProvidersOf(document)), byCode = !hosted && redirect === null;
  return {
    ways: !byCode ? offered.providers : offered.page.length > 0 ? ["ovis"] : offered.device,
    who: async () => { const session = await indexedAccountService.session(); return session ? signedIn(session, hosted, "own_window" in health) : null; },
    follow: (heard) => {
      const stop = watchAccountWrites();
      addEventListener(ACCOUNT_SESSION_EVENT, heard);
      return () => { stop(); removeEventListener(ACCOUNT_SESSION_EVENT, heard); };
    },
    signIn: async (way, signal, shows) => {
      const provider = ACCOUNT_PROVIDERS.find((one) => one === way) as AccountProvider | undefined;
      try {
        if (byCode) {
          const options = { service, store, requester: { label: thisDeviceLabel(), os: os() }, emailLink: offered.emailLink === true };
          const begun = provider === undefined ? await startLinkPageSignIn(options, "github") : await startDeviceSignIn({ ...options, provider: provider === "google" ? "google" : "github" });
          signal.throwIfAborted();
          shows({ page: begun.verificationUriComplete ?? begun.verificationUri, code: begun.userCode });
          await begun.finish(signal);
          return "done";
        }
        if (provider === undefined) return "failed";
        if (hosted && !app) {
          // it comes back at the root of this address, which leads here again (first.ts)
          const url = await beginSignIn(provider, { store, service, redirectUri: `${location.origin}/`, pc: serverIdOfPath(location.pathname) ?? "" });
          signal.throwIfAborted();
          location.assign(url);
          return "leaves";
        }
        const session = app ? await nativeSignIn(provider, { store, service, wanted: () => !signal.aborted })
          : await ownWindowSignIn(provider, { service, store, redirect: redirect!, signal, blocked: (page) => shows({ page, code: null }) });
        await trySignInKey(store, indexedAccountService, session, thisDeviceLabel());
        return "done";
      } catch (error) { return ended(error, signal); }
    },
  };
}
