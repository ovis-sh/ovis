import { type Account, isFreshSlow, serviceOf } from "./allowance.ts";
import { since, t as all, until } from "./words.ts";

/** The words of the usage limits and of signing in again, fetched with it. */
;

const en = {
  usage: "Subscription usage", counted: (percent: string, count: "left" | "used") => count === "left" ? `${percent} left` : percent, spans: { session: "Session", day: "Daily", week: "Weekly", month: "Monthly", other: "Other limit" },
  counts: { left: "Remaining", used: "Used" }, readAgain: "Refresh", sortAccounts: "Sort accounts", sorts: { manual: "Saved order", remaining: "Most left", used: "Most used" }, readFrom: "Read usage from",
  allPcs: "All PCs", noAccounts: "No accounts yet.", resetsIn: (time: string) => `Resets in ${time}`, resetSince: "Reset since last read", modelLimits: "Model limits", noLimits: "No limits reported",
  extraUse: "Usage credits", credits: "Credits", creditsLeft: (n: string) => `${n} credits`, available: "Available", unlimited: "Unlimited", spent: (sum: string) => `${sum} spent`,
  readOn: (pc: string, when: string) => `Read on ${pc}, ${when}`, hubAccount: "Hub account", againIn: (time: string) => `Again in ${time}`, slowDownIn: (time: string) => `Asked too often; reading again in ${time}.`,
  usageProblem: { signed_out: (name: string) => `Sign-in expired. Open ${name} to renew it.`, locked: () => "The server cannot open the keychain holding this sign-in.", failed: (name: string) => `Could not read ${name}'s usage.`,
    slow_down: () => "Asked too often; reading again soon.", down: (name: string) => `${name} is busy or down. Try again later.`, timeout: (name: string) => `${name} took too long to answer.`,
    offline: (name: string) => `This PC could not connect to ${name}.`, unreadable: (name: string) => `${name} sent an answer Ovis cannot read.`,
    resting: () => "Resting: its limit is used up", hub_signed_out: () => "Sign in again in the hub.", hub_refused: () => "The hub refused the key.", hub_down: () => "Could not reach the hub.", hub: () => "Hub could not read this account." },
  parts: {} as Readonly<Record<string, string>>, spare: "Limit resets", spareLeft: (n: number) => `${n} left`, endsIn: (time: string) => `Expires in ${time}`, signInOver: "Sign-in expired.", signInAgain: "Sign in again",
  signInAgainTo: (name: string) => `Sign in again to ${name}`, signInTo: (name: string) => `Sign in to ${name}`, signInStarts: "Starting the sign-in on this PC…",
  signInPage: (name: string) => `Waiting for ${name} to show its sign-in page…`, openAndSignIn: "Open the sign-in page and sign in.", openSignInPage: "Open sign-in page", enterCode: "Enter this one-time code there:",
  copyCode: "Copy the code", waitsForPage: "Waiting for the page to approve it…", pasteCode: "Paste the code the page shows", sendCode: "Send code", codeFailed: "Could not send the code",
  codeAgain: "The sign-in asked for the code again. Paste it once more.", signInEnds: "Finishing the sign-in…", signedIn: (account: string | null) => account ? `Signed in as ${account}.` : "Signed in.",
  notSignedIn: "The sign-in ended without signing in. Try again, or sign in from a terminal.", signInFailed: "Could not start account sign-in",
  signInLost: "Could not follow the sign-in. Choose Open terminal to try there.", signInSlow: "The sign-in is taking too long. Choose Open terminal to try there.",
  onlyInTerminal: "This version signs in only in its terminal. Open it to finish.", inTerminal: "Open terminal", finish: "Done",
}
;

/** Every word this part says: its own, and those all of Ovis has. */
export type Words = typeof en;
export const t = { ...all, ...en };

const STALE_AGE_MS = 10 * 60_000;

/** Hub-wide issues shown once at the top of the card and once in the strip, never repeated per account. */
export const hubProblemsOf = (services: readonly [string, readonly Account[]][]): ("hub_refused" | "hub_down")[] =>
  (["hub_refused", "hub_down"] as const).filter((kind) => services.some(([, accounts]) => accounts.some(({ problem }) => problem === kind)));

/** The reading's age when a card is older than ten minutes and not already showing it. */
export const ageOf = ({ read, off, pc, problem }: Account, now: number): string | null =>
  read !== null && now - read >= STALE_AGE_MS && !(off && pc !== null) && problem !== "slow_down" ? since(read, now) : null;

/** One status line for an account, shared by the card and the strip. `quiet`: soft colour, nothing red. */
export function noteOf(account: Account, now: number): { text: string; quiet: boolean } | null {
  const { problem, agent, read, until: at, renew } = account;
  if (!problem || problem === "hub_down" || problem === "hub_refused") return null;
  const wait = at && at > now ? until(at, now) : null;
  if (problem === "resting") return { text: wait ? `${t.usageProblem.resting()} · ${t.againIn(wait)}` : t.usageProblem.resting(), quiet: true };
  if (problem === "slow_down") {
    if (isFreshSlow(account, now)) return { text: since(read!, now), quiet: true };
    const text = wait ? t.slowDownIn(wait) : t.usageProblem.slow_down();
    return { text: read !== null ? `${text.replace(/\.$/, "")} · ${since(read, now)}` : text, quiet: true };
  }
  return { text: renew && problem === "signed_out" ? t.signInOver : t.usageProblem[problem](serviceOf(agent)), quiet: problem === "locked" };
}
