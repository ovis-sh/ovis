/**
 * Formal TLA-ts model of `AccountList` (`apps/web/src/lib/account/accountList.ts`).
 *
 * Imports and drives the production `AccountList` class directly, around one list that two places show. The stored
 * sign-in is read by one action and the account service answers by another, so a sign-out, another sign-in, another call
 * and the end of a read's hold fall between any two steps of a read.
 *
 * Verifies:
 * - `nothingWrongWasSeen`, judged at every list shown, every request and every call answered:
 *   - a list is shown only as the answer to the sign-in stored when it came, and never replaced by an older answer;
 *   - a read that fails keeps the list shown for that account;
 *   - the service is asked for one sign-in once at a time, unless the read before it outlasted its hold;
 *   - a call is answered with what a request made after it said, or with the end of the sign-in.
 * - `anotherAccountsListIsGone`: once nothing is under way after a call, the list shown is the stored sign-in's.
 * - `everyCallIsAnswered`: once nothing is under way, no call waits and no timer is left.
 *
 * Bounds: 3 calls under one sign-in; or 2 calls with 2 changes of the stored sign-in (signed out, a second sign-in to
 * the account, another account); or 2 calls with 1 such change and 1 hold that ends.
 * `same` stands for `sameSignIn` (`packages/account/service-wire.ts`). Left out: a stored sign-in that cannot be read, and the list's last reader leaving (accountList.test.ts has both).
 *
 * Traceability: `apps/web/src/lib/account/accountList.ts`, `apps/web/src/lib/account/accountLists.ts`
 */
import { AccountList, type AccountRead } from "../apps/web/src/lib/account/accountList.ts";
import type { AccountSession } from "../packages/account/store.ts";

type SignIn = "a1" | "a2" | "b1";
/** What the service answered: whose list, and which request it answers. */
interface Answer { readonly account: string; readonly asked: number }

const session = (signIn: SignIn): AccountSession =>
  ({ account: signIn[0], sign_in_id: signIn, refresh_token: signIn }) as unknown as AccountSession;

/** what this run has more of (`explore`): calls for the list, changes of the sign-in, or a read that outlasts its hold */
let wide: "calls" | "changes" | "hold" | null = null;
let stored: SignIn | null = "a1";
let changes = 0;
let calls = 0;
let waiting = 0;
let asked = 0;
let outlasting = 0;
/** the stored sign-in was changed since the last call: nothing reads the list for it yet */
let unread = false;
const storeReads: (() => void)[] = [];
const requests: { readonly n: number; readonly signIn: SignIn; readonly settle: (ok: boolean) => void; outlasted: boolean }[] = [];
const timers: (() => void)[] = [];
let known: Answer | null = null;
let violation: string | null = null;

const list = new AccountList<Answer>(
  (of) => new Promise((resolve, reject) => {
    const n = ++asked;
    const signIn = of.sign_in_id as SignIn;
    if (requests.some((other) => other.signIn === signIn && !other.outlasted)) violation ??= `request ${String(n)} beside another of ${signIn}`;
    requests.push({ n, signIn, outlasted: false, settle: (ok) => { if (ok) resolve({ account: of.account, asked: n }); else reject(new Error("503")); } });
  }),
  {
    signIn: () => new Promise((resolve) => { storeReads.push(() => { resolve(stored === null ? undefined : session(stored)); }); }),
    same: (a, b) => a.sign_in_id === b.sign_in_id,
    now: () => 0,
    later: (run) => {
      timers.push(run);
      return () => { const at = timers.indexOf(run); if (at >= 0) timers.splice(at, 1); };
    },
  },
);

function judge(read: AccountRead<Answer> | null): void {
  if (read === null) { known = null; return; }
  if ((read.session?.sign_in_id ?? null) !== stored) violation ??= "a list was shown for a sign-in that is not the stored one";
  if (read.session === undefined) { known = null; return; }
  if (read.value !== undefined && read.value.account !== read.session.account) violation ??= "another account's list was shown";
  if (read.error === undefined) {
    if (known !== null && read.value!.asked < known.asked) violation ??= "an older answer took a newer one's place";
    known = read.value ?? null;
  } else if (read.value?.asked !== known?.asked) violation ??= "a failed read changed the list";
}
list.watch(() => { judge(list.get()); });

export const explore = (more: "calls" | "changes" | "hold"): void => { wide ??= more; };

export const call = (): void => {
  if (calls >= (wide === "calls" ? 3 : 2)) return;
  calls += 1;
  waiting += 1;
  unread = false;
  const before = asked;
  void list.read().then((read) => {
    waiting -= 1;
    if (read === null) violation ??= "a call was answered with nothing read";
    else if (read.session !== undefined && read.error === undefined && read.value!.asked <= before) violation ??= "a call was answered by an earlier request";
  });
};

/** The oldest read of the stored sign-in is answered, as it is now. */
export const storeAnswers = (): void => { storeReads.shift()?.(); };

export const serviceAnswers = (which: 0 | 1, ok: boolean): void => {
  const request = requests[which];
  if (request === undefined) return;
  requests.splice(which, 1);
  request.settle(ok);
};

export const holdEnds = (): void => {
  if (wide !== "hold" || outlasting >= 1 || timers.length === 0) return;
  outlasting += 1;
  for (const request of requests) request.outlasted = true;
  timers.shift()!();
};

/** Signed out, or in again: a sign-in that ended never comes back, a new one has an id of its own. */
export const storeSignIn = (next: "a2" | "b1" | null): void => {
  if (changes >= (wide === "changes" ? 2 : wide === "hold" ? 1 : 0) || next === stored) return;
  changes += 1;
  stored = next;
  unread = true;
};

const idle = (): boolean => storeReads.length === 0 && requests.length === 0;

export const nothingWrongWasSeen = (): boolean => violation === null;
export const everyCallIsAnswered = (): boolean => !idle() || (waiting === 0 && timers.length === 0);
export const anotherAccountsListIsGone = (): boolean => !idle() || calls === 0 || unread || list.get()?.session?.account === stored?.[0];
