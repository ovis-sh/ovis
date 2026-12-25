import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, type LucideIcon } from "lucide-react";
import type { Workspace } from "../protocol/v1.ts";
import type { Choice } from "./more.tsx";
import { shows } from "./used.ts";
import { t } from "./words.ts";

type Pulls = NonNullable<Workspace["pulls"]>;
type State = Pulls[number]["state"];

const ICONS: Record<State, LucideIcon> = { merged: GitMerge, closed: GitPullRequestClosed, draft: GitPullRequestDraft, failing: GitPullRequest, changes: GitPullRequest, pending: GitPullRequest, open: GitPullRequest, other: GitPullRequest };
const TINTS: Record<State, string> = { merged: "[--soft:var(--merged-soft)] text-merged", closed: "[--soft:var(--raised)] text-dim", other: "[--soft:var(--raised)] text-dim", draft: "[--soft:var(--raised)] text-dim", failing: "[--soft:var(--blocked-soft)] text-blocked", changes: "[--soft:var(--blocked-soft)] text-blocked", pending: "[--soft:var(--notice-soft)] text-notice", open: "[--soft:var(--done-soft)] text-done" };

/** The pull requests of a workspace, in the colour of the one that most needs somebody: by its number, or how many there are. */
export function PullMark({ pulls: [first, ...others], title, small = false }: { pulls: Pulls; title?: string; /** In a row with little room: its number goes when it does not fit, and the sign stays. */ small?: boolean }) {
  if (!first) return null;
  const { number, state } = first, Icon = ICONS[state], says = others.length > 0 ? t.pulls(others.length + 1, t.pullState[state]) : t.pullState[state], text = others.length > 0 ? `+${others.length + 1}` : `#${number}`, told = title ? `${title} · ${says}` : says;
  // the tint lies on a ground of its own, or on some rows of a light theme the number could hardly be read
  const ground = `items-center gap-1 rounded-sm bg-box bg-[linear-gradient(var(--soft),var(--soft))] tabular-nums ${TINTS[state]}`, inside = <><Icon size={small ? 11 : 12} aria-hidden className="flex-none" /><span>{text}</span><span className="sr-only">{says}</span></>;
  if (!small) return <small {...shows("pr_badge")} className={`flex h-5 flex-none px-1.5 font-mono text-xs font-semibold ${ground}`} title={told}>{inside}</small>;
  // as wide as the sign and every letter; where the row leaves it any less, the ground ends behind the sign
  const width = `calc(23px + ${text.length}ch)`;
  return <small {...shows("pr_badge")} className="flex min-w-4.75 flex-[0_9999_auto] justify-end font-mono text-[.846em]/4 font-semibold" style={{ width }} title={told}><span className={`flex h-4.5 overflow-hidden px-1 ${ground}`} style={{ maxWidth: `max(19px, (100% - ${width} + 1px) * 999)` }}>{inside}</span></small>;
}

/** Each of them in a menu, which opens it on GitHub. */
export function pullChoices(pulls: Pulls): Choice[] {
  // of several repositories each says which it is of
  const repo = (url: string): string => url.split("/").slice(3, 5).join("/"), several = new Set(pulls.map(({ url }) => repo(url))).size > 1;
  return pulls.map(({ number, title, state, url }) => ({ icon: ICONS[state], label: `${several ? repo(url) : ""}#${number} ${title}`, hint: t.pullState[state], act: () => { window.open(url, "_blank", "noopener"); } }));
}
