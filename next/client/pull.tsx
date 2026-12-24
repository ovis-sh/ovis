import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, type LucideIcon } from "lucide-react";
import type { Workspace } from "../protocol/v1.ts";
import type { Choice } from "./more.tsx";
import { shows } from "./used.ts";
import { t } from "./words.ts";

type Pulls = NonNullable<Workspace["pulls"]>;
type State = Pulls[number]["state"];

const ICONS: Record<State, LucideIcon> = { merged: GitMerge, closed: GitPullRequestClosed, draft: GitPullRequestDraft, failing: GitPullRequest, changes: GitPullRequest, pending: GitPullRequest, open: GitPullRequest };
const TINTS: Record<State, string> = { merged: "[--soft:var(--merged-soft)] text-merged", closed: "[--soft:var(--raised)] text-dim", draft: "[--soft:var(--raised)] text-dim", failing: "[--soft:var(--blocked-soft)] text-blocked", changes: "[--soft:var(--blocked-soft)] text-blocked", pending: "[--soft:var(--notice-soft)] text-notice", open: "[--soft:var(--done-soft)] text-done" };

/** The pull requests of a workspace, in the colour of the one that most needs somebody: by its number, or how many there are. */
export function PullMark({ pulls: [first, ...others], title }: { pulls: Pulls; title?: string }) {
  if (!first) return null;
  const { number, state } = first, Icon = ICONS[state], says = others.length > 0 ? t.pulls(others.length + 1, t.pullState[state]) : t.pullState[state];
  // the tint lies on a ground of its own, or on some rows of a light theme the number could hardly be read
  return <small {...shows("pr_badge")} className={`flex h-5 flex-none items-center gap-1 rounded-sm bg-box bg-[linear-gradient(var(--soft),var(--soft))] px-1.5 font-mono text-xs font-semibold tabular-nums ${TINTS[state]}`} title={title ? `${title} · ${says}` : says}><Icon size={12} aria-hidden />{others.length > 0 ? `+${others.length + 1}` : `#${number}`}<span className="sr-only">{says}</span></small>;
}

/** Each of them in a menu, which opens it on GitHub. */
export function pullChoices(pulls: Pulls): Choice[] {
  // of several repositories each says which it is of
  const repo = (url: string): string => url.split("/").slice(3, 5).join("/"), several = new Set(pulls.map(({ url }) => repo(url))).size > 1;
  return pulls.map(({ number, title, state, url }) => ({ icon: ICONS[state], label: `${several ? repo(url) : ""}#${number} ${title}`, hint: t.pullState[state], act: () => { window.open(url, "_blank", "noopener"); } }));
}
