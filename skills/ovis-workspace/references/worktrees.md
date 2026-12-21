# A worktree for each code task

For workers that change code. You stay in your own pane: open the workers, hand each one a brief, watch them, review, and
merge only what the person asked you to merge. Work that only reads gets a tab instead: `tasks.start`.

One worktree is one branch, one worker and one pull request. Each file has one owner: every brief lists its worker's files
and the files other workers own. Two tasks that need the same file go to one worker, or run in order.

## Open the worker

1. Pick the agent, and the model and effort by how hard the task is. They go into the launch, in `args`, and hold for that
   worker only: `["--model","MODEL","--effort","high"]` for Claude Code and Antigravity, and
   `["--model","MODEL","-c","model_reasoning_effort=high"]` for Codex. The permission mode is the one the person saved.
2. Run `git fetch` in your checkout, then create the worktree from the base you mean, with your own `workspaceId` and a new
   branch name.

   ```sh
   ovis sdk call workspaces.worktrees_create --input '{"workspaceId":"WORKSPACE_ID","branch":"fix/parser","base":"origin/main","label":"fix parser","agent":{"kind":"claude","args":["--model","MODEL","--effort","high"]}}'
   ```

   Keep `workspace_id`, `pane_id`, `path` and `branch` from the answer: these are yours. Read `agent_started` and `error`.
   After a lost answer, look for the branch in `workspaces.worktrees_list` before you create anything.
3. In `sessions.list`, find the row with that pane and workspace. Go on when it is idle and its `target` is not `null`. A new
   folder can make the agent ask whether to trust it: `ovis sdk guide orchestration`, "Prompts a worker shows".
4. Before you hand over the work, check in `sessions.model` that the model and effort are the ones you picked. What it does
   not name yet is on the worker's screen (`terminals.read`). With another one, start the agent again with the right `args`.

## Write the brief

Put long instructions in a file inside the worker's worktree, in a folder the project already ignores, so that it is not
committed. This prints each path that is ignored and not tracked:

```sh
git -C "WORKTREE_PATH" check-ignore .omo/run/brief.md .omo/run/report.md
```

Use them when it prints both and neither file exists yet. With no such folder, put the whole brief in the prompt (up to
19,000 characters). `.gitignore` and `.git/info/exclude` stay as they are: every worktree shares the second one.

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
Do not answer approvals, raise permissions or touch another pane. Report instead.

## Finish
Checks to run. Commit, push and open one pull request. Do not merge it.
Write report.md beside this file. If you were given a task ID, also call tasks.report with a short summary.
```

The report file has the pull request, the cause with file and line, tests that failed before and pass now, what was not
verified, and open questions. Keep secrets out of both files.

## Hand it over

`target` is the row's whole `target`, written by a JSON encoder. The prompt only names the file.

```sh
ovis sdk call tasks.assign --input '{"from":"PANE_ID","to":"WORKER_PANE","agent":"claude","target":{"machineId":"local","paneId":"WORKER_PANE","binding":"BINDING"},"key":"UUID","prompt":"Read .omo/run/brief.md in this folder and carry out that task, following its rules. When done, write .omo/run/report.md."}'
```

If the task reads `needs_terminal` with `task_target_changed`, nothing was sent. List the sessions again. With another
target, find out why it changed first. With the same one, assign once more under a new key. When that is refused too, this
Ovis assigns only inside your own workspace: use `sessions.delegate` with that target (`ovis sdk guide agents`). That
worker has no task ID to report to, so its prompt asks for the report file only.

## Watch them all

`tasks.wait` follows one task for up to a minute. Run one wait for each open task, side by side, at most eight at a time:

```sh
out=$(mktemp -d)
for id in TASK_1 TASK_2 TASK_3; do ovis sdk call tasks.wait --input "{\"id\":\"$id\",\"waitMs\":50000}" >"$out/$id.json" 2>&1 & done
wait; printf '%s\n' "$out"
```

Read each file, and wait again only on tasks that still run. The workspace skill says what each state means. A task with a
report, an end or an open prompt answers at once: take it out of the loop until that is settled, or the loop spins.

For work sent with `sessions.delegate`, use `sessions.delegations` with `id`, `since` and `waitMs` the same way.

## Review and merge

Read the diff against the base, check that it stays inside the worker's files, and run or read the checks yourself. Send
corrections to the same worker as a new assignment with a new key. Merge in dependency order and by the project's own rules.

## Clean up

Remove a worktree you created in this run once its work is merged or the person dropped it. Until then it stays, and your
last message names it.

1. The worker is idle with no open task, and `git -C "WORKTREE_PATH" status --porcelain` prints nothing.
2. `git -C "WORKTREE_PATH" rev-parse HEAD` is the last commit of the merged pull request.
3. Copy the brief and the report if they are still needed. Ignored files go with the folder, without a warning.
4. Read the workspace's row in `workspaces.list` again. `worktree.checkout_path` must be your `path`. Pass it, and
   `worktree.git_id` when the row has one:

   ```sh
   ovis sdk call workspaces.worktrees_remove --input '{"workspaceId":"WORKTREE_WORKSPACE","expectedCheckout":"WORKTREE_PATH","expectedGitId":"GIT_ID"}'
   ```

It closes the workspace, deletes the folder and keeps the branch. After any error, leave it for
the person's message. Never pass `force`, and never run `git worktree prune`.

## Change a model later

Pick both at launch, as above. In a running tab, `sessions.set_model` and `sessions.set_reasoning` type the agent's own
command. Claude Code and Antigravity **also save the choice as the default for the person's new sessions**, so the person
agrees to that first.

- `applied: true` is the agent's own confirmation.
- `outcome_unknown`: the command went out and nothing confirmed it. Read `sessions.model`, or the screen, before you repeat it.
- `model_change_failed`: the change was refused or not sent.
- `model_in_terminal`: this runtime cannot switch it safely. The person picks it in Terminal.
