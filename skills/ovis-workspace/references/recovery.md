# Recovering work

An unanswered write may have succeeded. Read the task or job on the original PC.
For `tasks.start`, `tasks.assign` and `jobs.start`, use identical input and the
original key for any retry. For other writes, check the effect before trying again.

| Event | Recovery |
| --- | --- |
| `ovis sdk follow` was cut off | Run the same follow command with the same IDs. |
| `jobs.wait` timed out | Read or wait on the same job ID. It may still run. |
| `host_restarted` | Follow the same task IDs. Workers can continue on their panes. |
| `task_worker_gone` | Read the worker's folder and report before starting a replacement. |
| A task is `unknown` | Read its conversation and input box. Never send the prompt twice. |
| A closed view or `tasks.cancel` | Check the task state before taking over files. |
| A job or terminal cannot be verified | Leave it unchanged and tell the person. |

## Ovis restarts during a call

The SDK handles restart waits. After `outcome_unknown`, perform the read named
by the error. Never repeat a delegation on the strength of an in-memory key.

| Error | Action |
| --- | --- |
| `unreachable` | Read `ovis status`; starting Ovis is the person's action. |
| `unauthorized`, `token_required` | Tell the person that credentials are required. |
| `network_forbidden` | Report the blocked connection; do not change the sandbox. |
| `read_only` | Watch and report. Do not write. |
| `layout_not_saved` | List terminals and do not split again. |
| `unknown_tool` | Run `ovis sdk list`; the installed surface is older. |
| `workspace_not_found`, `pane_not_found` | Read the layout again and do not choose another target. |
| `timeout`, `outcome_unknown` | Read the named state before any retry. |

## A prompt left in the box

Only press Enter in a tab you opened in this run, and only after `sessions.list`, the
conversation, and `terminals.read` prove that the box contains your exact unsent
prompt and no card or menu. Read those three states again immediately before the key.
One unchanged Enter is the limit. A person's tab or any extra text stays in the final
message.
