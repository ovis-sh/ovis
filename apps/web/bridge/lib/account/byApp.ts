/**
 * Signing in from a page in the desktop app: the provider's page opens in the browser of the system, as a provider may refuse
 * one inside an app. The app takes the return at an address of this PC (RFC 8252 section 7.3, apps/desktop/src/sign-in.ts), and
 * this page finishes it with the PKCE verifier it kept (signin.ts, finishOwnSignIn).
 */
import type { OvisApp } from "../../../../../packages/protocol/desktop-app.ts";
import { AccountService } from "../../../../../packages/account/service.ts";
import { beginSignIn, finishOwnSignIn, type FinishOptions, takePendingSignIn } from "../../../../../packages/account/signin.ts";
import type { AccountProvider, AccountSession, AccountStore, LinkSignIn } from "../../../../../packages/account/store.ts";

export async function appSignIn(provider: AccountProvider, { by, store, service, signal, link, fetch }: {
  readonly by: OvisApp["signIn"];
  readonly store: AccountStore;
  readonly service: string;
  readonly signal?: AbortSignal;
  readonly link?: { readonly linkToken: string; readonly link: LinkSignIn; readonly generation: string };
  readonly fetch?: FinishOptions["fetch"];
}): Promise<AccountSession> {
  const generation = link?.generation ?? await AccountService.signInGeneration(store);
  const url = await beginSignIn(provider, { store, service, redirectUri: () => by.returns(), generation, ...link && { linkToken: link.linkToken, link: link.link } });
  const end = (): void => { by.end(); };
  signal?.addEventListener("abort", end, { once: true });
  let back: string;
  try {
    signal?.throwIfAborted();
    await AccountService.checkGeneration(store, generation);
    back = await by.open(url);
  } catch (error) {
    await takePendingSignIn(store, new URL(url).searchParams.get("state") ?? "");
    throw error;
  } finally { signal?.removeEventListener("abort", end); }
  return finishOwnSignIn(url, back, { store, fetch });
}
