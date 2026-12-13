import type { ApprovalAdapter, ApprovalDecision, QuestionAnswer } from "./hub.ts";

type Reply = (decision: ApprovalDecision | null, answered?: QuestionAnswer) => void;

interface HookLaunch {
  readonly paneId: string;
  readonly adapter: ApprovalAdapter;
  selection?: { readonly key: string };
}

/** A new conversation retires the old requests, even when its dialog has exactly the same words. */
export async function admitHook(
  launch: HookLaunch,
  input: { readonly pid: number | undefined; readonly event: unknown },
  actions: {
    readonly current: () => boolean;
    readonly retire: () => void;
    readonly reply: Reply;
    readonly accept: (reply: Reply) => void;
  },
): Promise<void> {
  const verify = launch.adapter.selection;
  if (!verify) return actions.accept(actions.reply);
  const { pid, event } = input;
  if (pid === undefined) return actions.reply(null);
  const before = launch.selection;
  const key = await verify(launch.paneId, pid, event);
  if (!key || !actions.current() || (before !== launch.selection && launch.selection?.key !== key)) return actions.reply(null);
  if (launch.selection?.key !== key) {
    launch.selection = { key };
    actions.retire();
  }
  const selected = launch.selection;
  actions.accept((decision, answered) => {
    if (decision === null) return actions.reply(null);
    // A switch can precede its SessionStart hook, or no hook may arrive at all.
    void verify(launch.paneId, pid, event).then(now => {
      if (actions.current() && selected === launch.selection && now === key) actions.reply(decision, answered);
      else actions.reply(null);
    }, () => actions.reply(null));
  });
}
