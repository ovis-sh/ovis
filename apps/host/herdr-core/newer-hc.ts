type Env = Record<string, string | undefined>;

/** Whether the hc the desktop app's next start of its core runs is newer than the one running (`running`, its hello's version). */
export async function newerHcWaiting(_running: string, _env: Env): Promise<boolean> {
  return false;
}
