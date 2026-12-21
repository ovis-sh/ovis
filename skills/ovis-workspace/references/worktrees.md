# A worktree for each code task

Use this when the person asks you to coordinate workers that change code. You stay in your own pane:
open the workers, hand each one a brief, watch them, review, and merge only if the person gave you that.

## Tab or worktree

| The work | Where the worker runs |
| --- | --- |
| Reads only: a review, a search, a question | A tab in your workspace: `tasks.start` |
| Changes files | A worktree workspace of its own: `workspaces.worktrees_create`, then `tasks.assign` |
| Changes files another worker is changing | The same worker, or later. Never two at once |

One worktree is one branch, one worker and one pull request. Each file has one owner: write the
owner's list in every brief, with the files the other workers own. If two tasks need the same file, give it to
one of them or run them in order.

## Open the worker

1. Run `git fetch` in your checkout, then create the worktree from the base you mean. Use your own
   `workspaceId`, a branch that does not exist yet, and the agent the person asked for.

   ```sh
   ovis sdk call workspaces.worktrees_create --input '{"workspaceId":"WORKSPACE_ID","branch":"fix/parser","base":"origin/main","label":"fix parser","agent":{"kind":"claude"}}'
   ```

   Keep `workspace_id`, `pane_id`, `path` and `branch` from the answer: these are yours. Read
   `agent_started` and `error`. If the answer is lost, look for the branch in
   `workspaces.worktrees_list` before anything else. Never create it twice.

   `linked_worktree_source`: you run in a linked worktree and the project's main checkout has no open workspace.
   Nothing was created. Ask the person to open the main checkout in Ovis, then run the same call again.
2. **Pick the model now** if the person named one, with `"args":["--model","MODEL"]` beside `kind` for Claude Code
   or Codex. It holds for that worker only. Never pass a flag that skips permissions or approvals.
   See [Change a model later](#change-a-model-later).
3. Read `sessions.list` and find the row with that pane and workspace. Go on when it is idle and its `target` is
   not `null`. A new folder can make the agent ask whether to trust it. That is the person's answer: name
   the tab and wait.

## Write the brief

Put long instructions in a file inside the worker's worktree, not in the prompt. Use a folder the
project already ignores, so that the brief is never committed. Check before you write:

```sh
git -C WORKTREE_PATH check-ignore .omo/run/brief.md
```

It prints the path when it is ignored. With no ignored folder, ask the person where it should go. Do not edit
`.gitignore` or `.git/info/exclude` for this: every worktree shares the second one.

```md
# Task: the result, in one line
Why it matters, and what done looks like.

## Facts
Base commit. What was seen, with commands and output. What is only a guess.

## Files
Yours: ... Owned by other workers, do not edit: ...

## Rules
Read the project's contributor guide first. Reproduce a defect before fixing it.
You own only this worktree and branch. Do not delegate further.
Do not answer approvals, raise permissions or touch another pane. Stop and report instead.

## Finish
Checks to run. Commit, push and open one pull request. Do not merge it.
Write report.md beside this file, then call tasks.report with a short summary.
```

The report file has: the pull request, the cause with file and line, tests that failed before and
pass now, what was not verified, and open questions. Keep secrets out of both files.

## Hand it over

Encode the row's whole `target` with a JSON encoder. The prompt only names the file.

```sh
ovis sdk call tasks.assign --input '{"from":"PANE_ID","to":"WORKER_PANE","agent":"claude","target":TARGET,"key":"UUID","prompt":"Read .omo/run/brief.md in this folder and carry out that task, following its rules. When done, write .omo/run/report.md."}'
```

If the task reads `needs_terminal` with `task_target_changed`, nothing was sent. List the sessions
again. If the target did change, find out why before another assignment. If it is exactly the one you
passed, this Ovis is older and assigns only inside your own workspace: use `sessions.delegate` with the
same target (`ovis sdk guide agents`) and read the report file at the end.

## Watch them all

`tasks.wait` follows one task for up to a minute. Run one wait per open task, side by side, with
at most eight at a time:

```sh
out=$(mktemp -d)
for id in TASK_1 TASK_2 TASK_3; do ovis sdk call tasks.wait --input "{\"id\":\"$id\",\"waitMs\":50000}" >"$out/$id.json" 2>&1 & done
wait; printf '%s\n' "$out"
```

Read each file, then wait again only on the tasks still running:

- A `report`, or a state that ended: take it out of the loop and review it.
- `waiting: true` or `needs_terminal`: tell the person which tab needs them. These answer at once, so leave them
  out until the person acted, or the loop spins.
- `unknown`: the send or the end was not seen. Read `ovis sdk guide recovery`. Do not send it again.

For work sent with `sessions.delegate`, use `sessions.delegations` with `id`, `since` and `waitMs` the same way.

## Review and merge

A report is a claim. Read the diff against the base, check that it stays inside the worker's files, and run or read
the checks yourself. Send corrections to the same worker as a new assignment with a new key.
Merge only what the person asked you to merge, in dependency order and by the project's own rules.

## Clean up

Remove a worktree only if you created it in this task, and its work is merged or the person dropped it.

1. The worker is idle with no open task, and `git -C WORKTREE_PATH status --porcelain` prints nothing.
2. Merged work: `git -C WORKTREE_PATH rev-parse HEAD` is the last commit of the merged pull request.
   Dropped work: show the person the branch and its unmerged commits, and go on only when they confirm this worktree.
3. Copy the brief and the report if they are still needed. Ignored files go with the folder, without a warning.
4. Read the workspace's row in `workspaces.list` again. `worktree.checkout_path` must be your `path`.
   Pass it, and `worktree.git_id` when the row has one:

   ```sh
   ovis sdk call workspaces.worktrees_remove --input '{"workspaceId":"WORKTREE_WORKSPACE","expectedCheckout":"WORKTREE_PATH","expectedGitId":"GIT_ID"}'
   ```

It closes the workspace, deletes the folder and keeps the branch. If it refuses with
`dirty_worktree_requires_force` or `worktree_target_changed`, stop and tell the person. Never pass `force`, and
never run `git worktree prune`.

## Change a model later

`sessions.set_model` types Claude Code's own `/model`, which **also saves the choice as the default for the
person's new Claude sessions**. `sessions.set_reasoning` can do the same with `/effort`. Prefer the launch
arguments above. For a worker that already runs, tell the person about the default and get their word first.

- Success with `applied: true` is the agent's own confirmation.
- `outcome_unknown`: the command went out and nothing confirmed it. Read `sessions.model`, or the screen, before
  anything else. Do not repeat it blindly.
- `model_change_failed`: the change was refused or never sent.
- `model_in_terminal`: this runtime cannot switch it safely. The person picks it in Terminal.
