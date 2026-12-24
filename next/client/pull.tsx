import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, type LucideIcon } from "lucide-react";
import type { Workspace } from "../protocol/v1.ts";
import type { Choice } from "./more.tsx";
import { t } from "./words.ts";

type Pulls = NonNullable<Workspace["pulls"]>;
type State = Pulls[number]["state"];

const ICONS: Record<State, LucideIcon> = { merged: GitMerge, closed: GitPullRequestClosed, draft: GitPullRequestDraft, failing: GitPullRequest, changes: GitPullRequest, pending: GitPullRequest, open: GitPullRequest };
const TINTS: Record<State, string> = { merged: "bg-meta-soft text-meta", closed: "bg-raised text-dim", draft: "bg-raised text-dim", failing: "bg-blocked-soft text-blocked", changes: "bg-blocked-soft text-blocked", pending: "bg-notice-soft text-notice", open: "bg-done-soft text-done" };

/** The pull requests of a workspace, in the colour of the one that most needs somebody: by its number, or how many there are. */
export function PullMark({ pulls: [first, ...others] }: { pulls: Pulls }) {
  if (!first) return null;
  const { number, state } = first, Icon = ICONS[state], says = others.length > 0 ? t.pulls(others.length + 1, t.pullState[state]) : t.pullState[state];
  return <small className={`flex h-5 flex-none items-center gap-1 rounded-sm px-1.5 font-mono text-xs font-semibold tabular-nums ${TINTS[state]}`} title={says}><Icon size={12} aria-hidden />{others.length > 0 ? `+${others.length + 1}` : `#${number}`}<span className="sr-only">{says}</span></small>;
}

/** Each of them in a menu, which opens it on GitHub. */
export function pullChoices(pulls: Pulls): Choice[] {
  // of several repositories each says which it is of
  const repo = (url: string): string => url.split("/").slice(3, 5).join("/"), several = new Set(pulls.map(({ url }) => repo(url))).size > 1;
  return pulls.map(({ number, title, state, url }) => ({ icon: ICONS[state], label: `${several ? repo(url) : ""}#${number} ${title}`, hint: t.pullState[state], act: () => { window.open(url, "_blank", "noopener"); } }));
}
