import { accountNow, indexedAccountService } from "../../packages/account/service.ts";
import { AccountServiceError, accountProvidersOf, AccountServiceUnreachableError, listingChanged, offeredProviders, pcAccountServiceOf, shellAccountServiceOf, SignedOutError } from "../../packages/account/service-wire.ts";
import { startDeviceSignIn, startLinkPageSignIn } from "../../packages/account/deviceSignIn.ts";
import { ACCOUNT_SESSION_EVENT, ACCOUNT_PROVIDERS, type AccountProvider, type AccountSession, type AccountStore, indexedAccountStore, watchAccountWrites } from "../../packages/account/store.ts";
import { beginSignIn, SignInError } from "../../packages/account/signin.ts";
import { ACCOUNT_OS_NAMES, accountLabel } from "../../packages/protocol/account-asker.ts";
import { drivenHere, LOCAL_MACHINE, type Machine, machinePath } from "../../packages/protocol/machines.ts";
import type { Account, AccountRefusal, SignedIn, SignInEnd } from "../client/way.ts";
import { signInFor } from "./lib/account/heldSignIn.ts";
import { addPc, blockAccountDevice, signsHere, takeAdded } from "./lib/account/manage.ts";
import { ACCOUNT_PCS_CHANGED_EVENT, accountSilentSince } from "./lib/account/myPcs.ts";
import { nativeSignIn, nativeSignInAvailable } from "./lib/account/native.ts";
import { ownWindowRedirect, ownWindowSignIn } from "./lib/account/ownWindow.ts";
import { trySignInKey } from "./lib/account/signInKey.ts";
import { reserveTab } from "./lib/externalLink.ts";
import { inNativeApp } from "./lib/nativeApp.ts";
import { deviceOs, thisDeviceLabel } from "./lib/phone.ts";
import { nameTails, tailedName } from "./lib/pcNames.ts";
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

/** Every PC that is reached reads the account now, so that a device which was removed is out at once; the others do so within five minutes. */
const READS = "account/status?fresh=1&reason=disconnect", READS_MS = 8_000;
async function pcsRead(): Promise<void> {
  const signal = AbortSignal.timeout(READS_MS), read = (id: string): Promise<Response> => fetch(machinePath(id, READS), { signal, cache: "no-store" });
  await Promise.allSettled([read(LOCAL_MACHINE), fetch("/api/machines", { signal, cache: "no-store" }).then((answer) => answer.json() as Promise<{ machines?: Machine[] }>)
    .then(({ machines = [] }) => Promise.allSettled(machines.filter((pc) => pc.id !== LOCAL_MACHINE && pc.state === "connected" && drivenHere(pc)).map((pc) => read(pc.id))))]);
}

/** All that is done from here is done for `session`, whoever signs in after it. `tellAll` reaches the PCs that this device reaches by itself. */
async function signedIn(session: AccountSession, hosted: boolean, isOwnWindow: boolean, tellAll: TellAll): Promise<SignedIn> {
  const service = indexedAccountService.forSignIn(session), own = service.ownSignIn(patience()).catch(() => false);
  /** Whether this sign-in may remove something: not one made with a code, nor one by a way that was only just added to the account. */
  const removes = async (): Promise<boolean> => { const [isOwn, ways] = await Promise.all([own, service.identities().catch(() => null)]); return isOwn && !ways?.identities.some(({ provider, deniable_until: until }) => provider === session.provider && until !== undefined && Date.parse(until) > Date.now()); };
  return {
    provider: session.provider, account: session.account,
    devices: async () => {
      const [listed, key, may] = await Promise.all([service.registeredDevices(), store.get("signin_key"), removes()]);
      if (listed === null) return null;
      const signs = may && signsHere(key, session, listed.rows) ? key : null;
      return listed.rows.map((row) => ({
        id: row.key, name: row.label, no: row.no, os: row.os && ACCOUNT_OS_NAMES[row.os], lastUse: row.lastUse, current: row.current,
        ...signs && !row.current ? { remove: () => tried("the device was not removed", async () => {
          await blockAccountDevice(service, session.account, row, signs);
          for (const told of [...hosted ? [] : [pcsRead()], tellAll(`/api/${READS}`, READS_MS)]) told.catch((error: unknown) => { warn("a PC was not told of it", error); });
        }) } : {},
      }));
    },
    pcs: async () => {
      const [pcs, isOwn, may] = await Promise.all([service.listAllPcs(patience()), own, removes()]), now = accountNow();
      const tails = nameTails(pcs.map(({ server_id: id, label }) => ({ key: id, name: accountLabel(label), serverId: id })));
      return pcs.map((pc) => {
        const { server_id: id, label, last_seen_at: seen, listing_id: listing } = pc, waits = pc.unconfirmed === true;
        // one that is on leaves the account on itself. One that nobody has added goes by its request alone, as another may have come since
        const mayGo = waits ? isOwn && typeof listing === "string" : may && accountSilentSince(seen ?? pc.added_at, now);
        return { id, name: tailedName(accountLabel(label) || id.slice(0, 8), tails.get(id)), seen: seen === null ? null : Date.parse(seen), waits,
          ...mayGo ? { remove: () => tried("the PC was not removed", async () => {
            try { await service.deletePc(id, waits ? listing! : undefined); } catch (error) { if (!listingChanged(error)) throw error; }
            changed();
          }) } : {} };
      });
    },
    signOut: () => service.signOut(),
    ...!isOwnWindow ? {} : { addThisPc: async () => {
      try {
        const added = await addPc(service, session, os(), ask);
        changed();
        return typeof added === "string" ? added : { taken: () => takeAdded(service, store, session, added, ask) };
      } catch (error) { warn("this PC was not added", error); return refusal(error); }
    } },
  };
}

function ended(error: unknown, signal: AbortSignal): SignInEnd {
  if (signal.aborted) return "cancelled";
  warn("the sign-in did not finish", error);
  if (error instanceof SignInError) return error.code === "denied" || error.code === "expired" ? error.code : "failed";
  return error instanceof TypeError || (error instanceof AccountServiceError && error.status >= 500) ? "unreachable" : "failed";
}

type TellAll = (target: string, ms: number) => Promise<void>;
/** The account as this page may use it: null where it cannot sign in, as a page that a PC hands out without https. */
export async function account(tellAll: TellAll = async () => {}): Promise<Account | null> {
  const hosted = shellMode() === "relay", app = hosted && inNativeApp() && nativeSignInAvailable();
  const service = hosted ? shellAccountServiceOf(document, location.origin, inNativeApp()) : inNativeApp() ? null : pcAccountServiceOf(document, isSecureContext);
  if (service === null) return null;
  /** Whether this is the PC's own window, which alone brings that PC into the account, and where the service may then send a browser back to. */
  const health = hosted ? {} : await ask("/api/health?scope=bridge").then((answer) => answer.json() as Promise<{ own_window?: { port: number } }>).catch(() => ({})), redirect = hosted ? null : ownWindowRedirect(health, location);
  const offered = await offeredProviders(service, accountProvidersOf(document)), byCode = !hosted && redirect === null;
  return {
    ways: !byCode ? offered.providers : offered.page.length > 0 ? ["ovis"] : offered.device,
    who: async () => { const session = await indexedAccountService.session(); return session ? signedIn(session, hosted, "own_window" in health, tellAll) : null; },
    follow: (heard) => {
      const stop = watchAccountWrites();
      addEventListener(ACCOUNT_SESSION_EVENT, heard);
      return () => { stop(); removeEventListener(ACCOUNT_SESSION_EVENT, heard); };
    },
    signIn: async (way, signal, shows) => {
      const provider = ACCOUNT_PROVIDERS.find((one) => one === way) as AccountProvider | undefined;
      // in the press itself: a browser opens no tab later
      const tab = hosted || byCode || provider === undefined ? null : reserveTab();
      try {
        // whoever is signed in is renewed, and nobody else takes their place
        const from = await store.get("session");
        const keeps = async (run: (held: AccountStore) => Promise<AccountSession>): Promise<AccountSession | SignInEnd> => { const made = await signInFor(store, from, run, signal); return made === "other" ? "other" : made ?? (signal.aborted ? "cancelled" : "failed"); };
        if (byCode) {
          const made = await keeps(async (held) => {
            const options = { service, store: held, requester: { label: thisDeviceLabel(), os: os() }, emailLink: offered.emailLink === true };
            const begun = provider === undefined ? await startLinkPageSignIn(options, "github") : await startDeviceSignIn({ ...options, provider: provider === "google" ? "google" : "github" });
            signal.throwIfAborted();
            // the code is typed there, and stands in no address
            shows({ page: begun.verificationUri, code: begun.userCode });
            return begun.finish(signal);
          });
          return typeof made === "string" ? made : "done";
        }
        if (provider === undefined) return "failed";
        if (hosted && !app) {
          // it comes back at the root of this address, which leads here again (first.ts)
          const url = await beginSignIn(provider, { store, service, redirectUri: `${location.origin}/`, pc: serverIdOfPath(location.pathname) ?? "" });
          signal.throwIfAborted();
          location.assign(url);
          return "leaves";
        }
        const made = await keeps((held) => app ? nativeSignIn(provider, { store: held, service, wanted: () => !signal.aborted })
          : ownWindowSignIn(provider, { service, store: held, redirect: redirect!, signal, tab, blocked: (page) => shows({ page, code: null }) }));
        if (typeof made === "string") return made;
        await trySignInKey(store, indexedAccountService, made, thisDeviceLabel());
        return "done";
      } catch (error) { return ended(error, signal); }
    },
  };
}
