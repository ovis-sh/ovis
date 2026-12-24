import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from "lucide-react";
import type { Workspace } from "../protocol/v1.ts";
import { shows } from "./used.ts";
import { t } from "./words.ts";

const ICONS = { merged: GitMerge, closed: GitPullRequestClosed, draft: GitPullRequestDraft, failing: GitPullRequest, changes: GitPullRequest, pending: GitPullRequest, open: GitPullRequest };
const TINTS = { merged: "text-accent", closed: "text-dim", draft: "text-dim", failing: "text-blocked", changes: "text-blocked", pending: "text-notice", open: "text-done" };

/** The pull request of a branch, by its number and in the colour of what it waits for. */
export function PullMark({ pull: { number, state } }: { pull: NonNullable<Workspace["pull"]> }) {
  const Icon = ICONS[state];
  return <small {...shows("pr_badge")} className={`flex flex-none items-center gap-0.5 text-xs font-medium tabular-nums ${TINTS[state]}`} title={t.pullState[state]}><Icon size={12} aria-hidden />#{number}<span className="sr-only">{t.pullState[state]}</span></small>;
}
