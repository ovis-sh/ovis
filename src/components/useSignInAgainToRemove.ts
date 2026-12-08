import { shellAccountActions } from "../lib/account/hostedSignIn.ts";
import { indexedAccountService } from "../lib/account/service.ts";
import { signInKey } from "../lib/account/signInKey.ts";
import { indexedAccountStore, type AccountSession } from "../lib/account/store.ts";
import { thisDeviceLabel } from "../lib/phone.ts";
import { useSignInAgainHere } from "./AccountSection.tsx";

/**
 * A fresh sign-in of this device's own for removing a device registered before it, with this sign-in's key registered for
 * it. In place where the app signs in in place (the desktop app, the phone app, this PC's own window): the fresh sign-in,
 * or null when it did not finish or signed in to another account. Where the page signs in only by leaving (the hosted app
 * in a browser), it leaves: "left", and the removal is asked again after the return.
 */
export type SignInAgainToRemove = (from: AccountSession, blocked: (link: string) => void, signal: AbortSignal) => Promise<AccountSession | null | "left">;

/** The sign-in again both removal surfaces ask for (My devices, a PC's device list); undefined where this page has none. */
export function useSignInAgainToRemove(): SignInAgainToRemove | undefined {
  const here = useSignInAgainHere();
  const shell = shellAccountActions();
  const fresh = shell?.freshSignIn;
  const leave = shell?.signInAgain;
  if (fresh === undefined && here === undefined && leave === undefined) return undefined;
  return async (from, blocked, signal) => {
    if (fresh === undefined && here === undefined) { leave!(from.provider, "remove-older-device"); return "left"; }
    const again = fresh !== undefined ? await fresh(from, blocked, "remove-older-device")
      : await here!(from, { signal, wanted: () => !signal.aborted, blocked, purpose: "remove-older-device" });
    if (!again || again.account !== from.account) return null;
    await signInKey(indexedAccountStore, indexedAccountService, again, thisDeviceLabel());
    return again;
  };
}
