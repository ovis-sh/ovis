import { type Account, isFreshSlow, serviceOf } from "./allowance.ts";
import { since, t as all, until } from "./words.ts";

/** The words of the usage limits and of signing in again, fetched with it. */
;

const zh = {
  usage: "订阅用量", counted: (percent: string, count: "left" | "used") => count === "left" ? `${percent} left` : percent, spans: { session: "会话", day: "每日", week: "每周", month: "每月", other: "其他限制" },
  counts: { left: "剩余", used: "已用" }, readAgain: "刷新", sortAccounts: "账号排序", sorts: { manual: "默认顺序", remaining: "剩余最多", used: "用量最高" }, readFrom: "用量来源 PC",
  allPcs: "所有 PC", noAccounts: "尚无账号。", resetsIn: (time: string) => `${time} 后重置`, resetSince: "上次读取后已重置", modelLimits: "模型限额", noLimits: "未报告限额",
  extraUse: "额外用量", credits: "额度", creditsLeft: (n: string) => `${n} 个学分`, available: "可用", unlimited: "无限制", spent: (sum: string) => `${sum} spent`,
  readOn: (pc: string, when: string) => `在 ${pc}、${when} 上阅读`, hubAccount: "中心账户", againIn: (time: string) => `${time} 再次`, slowDownIn: (time: string) => `问得太频繁； ${time} 后再次阅读。`,
  usageProblem: { signed_out: (name: string) => `登录已过期。打开 ${name} 进行更新。`, locked: () => "服务器无法打开保存此登录信息的钥匙串。", failed: (name: string) => `无法读取 ${name} 的用法。`,
    slow_down: () => "问得太频繁；很快再次阅读。", down: (name: string) => `${name} 正忙或宕机。稍后再试。`, timeout: (name: string) => `${name} 花了太长时间才回答。`,
    offline: (name: string) => `此电脑无法连接到 ${name}。`, unreadable: (name: string) => `${name} 发送了一条回复，Ovis 无法读取。`,
    resting: () => "休息：其限制已用完", hub_signed_out: () => "在中心再次登录。", hub_refused: () => "集线器拒绝密钥。", hub_down: () => "无法到达枢纽。", hub: () => "中心无法读取此账户。" },
  parts: {} as Readonly<Record<string, string>>, spare: "限额重置", spareLeft: (n: number) => `${n} left`, endsIn: (time: string) => `${time} 后到期`, signInOver: "登录已过期。", signInAgain: "重新登录",
  signInAgainTo: (name: string) => `再次登录${name}`, signInTo: (name: string) => `登录${name}`, signInStarts: "正在这台电脑上开始登录…",
  signInPage: (name: string) => `正在等待 ${name} 显示其登录页面...`, openAndSignIn: "打开登录页面并登录。", openSignInPage: "打开登录页面", enterCode: "在那里输入这个一次性代码：",
  copyCode: "复制代码", waitsForPage: "正在等待页面批准…", pasteCode: "粘贴页面显示的代码", sendCode: "发送代码", codeFailed: "无法发送代码",
  codeAgain: "登录再次要求输入代码。请再粘贴一次。", signInEnds: "正在完成登录…", signedIn: (account: string | null) => account ? `以 ${account} 身份登录。` : "已登录。",
  notSignedIn: "登录结束但未登录成功。请重试，或在终端中登录。", signInFailed: "无法开始账号登录",
  signInLost: "无法跟进登录。请选择“打开终端”，在终端中重试。", signInSlow: "登录耗时过长。请选择“打开终端”，在终端中重试。",
  onlyInTerminal: "此版本只能在终端中登录。请打开终端完成登录。", inTerminal: "打开终端", finish: "完成",
}
;

/** Every word this part says: its own, and those all of Ovis has. */
export const t = { ...all, ...zh };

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
