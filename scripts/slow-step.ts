import type { BrowserContext } from "playwright-core";

const SLOW_STEP_MS = 20_000;
const LOOK_MS = 5_000;

/**
 * Runs one step of a script's end. One still under way after 20 s says so in the log, with what `look` finds, and is
 * waited for as before: a script the lane then stops at its limit has named the step it hung in.
 */
export async function slowStep<T>(step: string, work: () => Promise<T>, look?: () => Promise<string>, afterMs = SLOW_STEP_MS): Promise<T> {
  const timer = setTimeout(() => {
    console.error(`SLOW ${step}: still under way after ${afterMs / 1000} s`);
    look?.().then((found) => { console.error(`SLOW ${step}: ${found}`); }, (error: unknown) => { console.error(`SLOW ${step}: the look at it failed: ${String(error)}`); });
  }, afterMs);
  try { return await work(); } finally { clearTimeout(timer); }
}

const inTime = async (answer: Promise<string>): Promise<string> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<string>((resolve) => { timer = setTimeout(() => { resolve(`no answer in ${LOOK_MS / 1000} s`); }, LOOK_MS); });
  try { return await Promise.race([answer.catch((error: unknown) => String(error)), late]); } finally { clearTimeout(timer); }
};

/** What tells one hang from another: whether the browser process answers, the pages it still has, and what this process's children do. */
async function stuckBrowser(context: BrowserContext): Promise<string> {
  const targets = async (): Promise<string> => {
    const session = await context.browser()!.newBrowserCDPSession();
    const { targetInfos } = await session.send("Target.getTargets");
    return JSON.stringify(targetInfos.map(({ type, url, attached, browserContextId }) => ({ type, url, attached, browserContextId })));
  };
  const children = async (): Promise<string> => {
    const ps = Bun.spawn(["ps", "-A", "-o", "ppid,pid,stat,time,wchan,args"], { stdout: "pipe", stderr: "ignore" });
    const lines = (await new Response(ps.stdout).text()).split("\n");
    return lines.filter((line) => Number.parseInt(line) === process.pid).map((line) => line.trim().slice(0, 160)).join("\n");
  };
  const [has, runs] = await Promise.all([inTime(targets()), inTime(children())]);
  return `the browser's targets: ${has}\nthis process's children (ppid, pid, state, CPU time, wait, command):\n${runs}`;
}

/** Playwright gives a browser's close 30 s and then kills it; a context's close waits for the browser process without end. */
export const closeSaid = (context: BrowserContext, close: () => Promise<void>): Promise<void> =>
  slowStep(`closing the context of ${context.pages().map((page) => page.url()).join(", ") || "no page"}`, close, () => stuckBrowser(context));
