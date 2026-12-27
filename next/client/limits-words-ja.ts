import { type Account, isFreshSlow, serviceOf } from "./allowance.ts";
import { since, t as all, until } from "./words.ts";

/** The words of the usage limits and of signing in again, fetched with it. */
;

const ja = {
  usage: "サブスクリプション使用量", counted: (percent: string, count: "left" | "used") => count === "left" ? `${percent} left` : percent, spans: { session: "セッション", day: "日次", week: "週次", month: "月次", other: "Other limit" },
  counts: { left: "残量", used: "使用量" }, readAgain: "更新", sortAccounts: "アカウントの並び順", sorts: { manual: "保存順", remaining: "残量が多い順", used: "使用量が多い順" }, readFrom: "使用量の取得元 PC",
  allPcs: "すべての PC", noAccounts: "まだアカウントがありません。", resetsIn: (time: string) => `Resets in ${time}`, resetSince: "前回の読み取り後にリセット済み", modelLimits: "モデル別上限", noLimits: "上限の報告なし",
  extraUse: "使用クレジット", credits: "クレジット", creditsLeft: (n: string) => `${n} credits`, available: "利用可能", unlimited: "無制限", spent: (sum: string) => `${sum} spent`,
  readOn: (pc: string, when: string) => `Read on ${pc}, ${when}`, hubAccount: "Hub account", againIn: (time: string) => `Again in ${time}`, slowDownIn: (time: string) => `Asked too often; reading again in ${time}.`,
  usageProblem: { signed_out: (name: string) => `Sign-in expired. Open ${name} to renew it.`, locked: () => "このサインイン情報を保存したキーチェーンをサーバーが開けません。", failed: (name: string) => `Could not read ${name}'s usage.`,
    slow_down: () => "Asked too often; reading again soon.", down: (name: string) => `${name} is busy or down. Try again later.`, timeout: (name: string) => `${name} took too long to answer.`,
    offline: (name: string) => `This PC could not connect to ${name}.`, unreadable: (name: string) => `${name} sent an answer Ovis cannot read.`,
    resting: () => "Resting: its limit is used up", hub_signed_out: () => "Sign in again in the hub.", hub_refused: () => "The hub refused the key.", hub_down: () => "Could not reach the hub.", hub: () => "ハブがこのアカウントを読み取れませんでした。" },
  parts: {} as Readonly<Record<string, string>>, spare: "制限リセット", spareLeft: (n: number) => `${n} left`, endsIn: (time: string) => `Expires in ${time}`, signInOver: "サインインの有効期限が切れました。", signInAgain: "もう一度サインイン",
  signInAgainTo: (name: string) => `Sign in again to ${name}`, signInTo: (name: string) => `Sign in to ${name}`, signInStarts: "この PC でログインを開始しています…",
  signInPage: (name: string) => `Waiting for ${name} to show its sign-in page…`, openAndSignIn: "ログインページを開いてログインします。", openSignInPage: "ログインページを開く", enterCode: "Enter this one-time code there:",
  copyCode: "コードをコピー", waitsForPage: "ページでの承認を待っています…", pasteCode: "ページに表示されたコードを貼り付けてください", sendCode: "コードを送信", codeFailed: "コードを送信できませんでした",
  codeAgain: "ログインがコードを再度求めました。もう一度貼り付けてください。", signInEnds: "ログインを完了しています…", signedIn: (account: string | null) => account ? `Signed in as ${account}.` : "ログインしました。",
  notSignedIn: "ログインせずに終了しました。もう一度試すか、ターミナルからログインしてください。", signInFailed: "アカウントのログインを開始できませんでした",
  signInLost: "ログインの進行を追えません。「ターミナルを開く」を選んでそこで試してください。", signInSlow: "ログインに時間がかかっています。「ターミナルを開く」を選んでそこで試してください。",
  onlyInTerminal: "このバージョンはターミナルでのみログインします。ターミナルを開いて完了してください。", inTerminal: "ターミナルを開く", finish: "完了",
}
;

/** Every word this part says: its own, and those all of Ovis has. */
export const t = { ...all, ...ja };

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
