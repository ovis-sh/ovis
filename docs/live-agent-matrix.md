# Verify native tasks with real accounts

`scripts/native-agents-live.ts` has two paid checks. The task matrix asks whether each task
operation works for each agent on each runtime. [Handoffs](#handoffs-between-agents) asks whether
one agent can delegate to another. Neither starts an agent without `--live`. Never use a personal
server or change an agent's permissions to get a passing result.

## The task matrix

Four agents (`codex`, `claude`, `agy`, `pi`), six scenarios and two runtimes (`herdr`,
`herdr-core`) make 48 cells. The runner calls the SDK itself from a plain shell pane, so only
the worker spends account usage.

| Scenario | A pass means |
| --- | --- |
| `start` | `tasks.start` opened one tab, the worker reported a fresh code and the runner read it back |
| `assign` | `tasks.assign` reached an open idle worker twice, and the second answer needed the first request's conversation |
| `approval` | A command that needs a person showed `waiting`, or a trust question showed `needs_terminal`. The runner leaves the question open |
| `report` | The outcome, summary and uploaded bytes came back unchanged |
| `cancel` | A cancel before delivery ended `cancelled`. One after delivery ended `released` and left the tab open |
| `restart` | After the Ovis host restarted mid-task the task was `unknown` (`host_restarted`), and the same key and request sent nothing again |

### Preflight

```sh
bun scripts/native-agents-live.ts
bun scripts/native-agents-live.ts --agent codex,pi --scenario start,cancel --runtime herdr-core
```

`--agent`, `--scenario` and `--runtime` each take a comma-separated list, and default to all.
Preflight looks up the programs and Pi's extension and checks the host address. It contacts no
host, verifies no sign-in and starts nothing.

### Prepare the test PC

- Sign in to each agent in the account that runs the matrix. The workers use that home folder.
- Set `OVIS_MATRIX_FOLDER` to an empty folder that you already trust in each agent. Without it the
  workers open in a new folder, and an agent that asks about new folders stops there.
- Install the Ovis workspace skill for the agents. The disposable host leaves the home's skills alone.
- Decide in each agent's own settings whether it may run `ovis sdk call`. An agent that
  asks first ends `start`, `assign` and `report` with `waiting_for_person`. Leave other shell
  commands on ask, or `approval` fails with `approval_not_requested`.
- For Codex, add `thread-id` to its status line. The disposable host does not edit `config.toml`.
- For Pi, run `bun scripts/install-pi-integration.ts`. Without the extension the host cannot
  confirm a Pi conversation, so its cells are `unsupported`. Pi asks before each shell command, its
  report included, so its `start`, `assign` and `report` cells need `--attended`.

### Live run

```sh
export OVIS_MATRIX_FOLDER="$HOME/matrix-work"
bun scripts/native-agents-live.ts --runtime herdr --live
bun scripts/native-agents-live.ts --runtime herdr-core --live
```

For each runtime the runner starts a herdr server or herdr-core of its own and an Ovis host on
a free loopback port. Their sockets, state and logs are in a new `~/.cache/ovm-*` folder. A
worker's `ovis` command is this checkout's and reaches that host only. The programs come from
`PATH`, or from `OVIS_HERDR_BIN` and `OVIS_HC_BIN`. The runner stops what it started and removes
the folder. If something did not stop cleanly it keeps the folder and names it in the `cleanup` line.
Ctrl+C ends the current cell and cleans up the same way.

With `--attended` a waiting worker does not end its cell. Answer it in its terminal within 15 minutes
per cell. The host's address is in `host.log` in that folder.

To use a host you started, set `OVIS_MATRIX_URL` and select its one runtime. The address must be
`127.0.0.1` over HTTP or HTTPS with an explicit port, and not 7421 or 7317, where a personal Ovis
listens. The host must serve the selected runtime and have no terminals or tasks. The runner closes
only its own workspaces there. `restart` is `unsupported`, since the runner does not restart
a host it did not start. `OVIS_MATRIX_TOKEN` is sent when set.

### Results

Each cell prints one JSON line with `agent`, `scenario`, `runtime`, `result`, `ok`, the final
`state`, `reason` and `durationMs`. `result` is `pass`, `fail` or `unsupported`, and `ok` is `null`
for `unsupported`. The last line holds the counts and the whole table.

A failed cell does not stop the others. The runner sends each write once. When a reply is lost
the cell ends as `start_unconfirmed` (or the step that lost it) and nothing is sent again. The
`restart` cell repeats its key only after the journal has confirmed the task. An approval cell that
never shows a question ends as `silent_hang`. A cell takes at most four minutes.

Exit 0 means that preflight completed, or that no live cell failed and everything was cleaned up.
Exit 1 means a failed or skipped cell, a refused address or an unclean stop. Invalid arguments exit 2.

## Handoffs between agents

Run the pairs on a disposable test PC. The live command spends account usage
and leaves its new workspaces, agents and temporary files on that PC.

### Handoff preflight

```sh
bun scripts/native-agents-live.ts handoffs
bun scripts/native-agents-live.ts handoffs --caller codex --worker agy
bun scripts/native-agents-live.ts handoffs --reuse-agy
```

The default plan lists all nine ordered pairs of Claude Code (`claude`), Codex (`codex`)
and Antigravity (`agy`), including same-harness handoffs. Supply both selectors for
one pair. Preflight only looks up those executables and checks the spelling of the host
address. It sends no requests, verifies no sign-in and starts no agent.

With `--reuse-agy`, each agy worker starts in a separate ordinary tab in the caller's new
workspace before the caller receives its request. The caller must use `tasks.assign` on
that exact tab. Other workers still use `tasks.start`. A single-pair selection with this
flag must name agy as the worker. The runner itself passes no permission flags. An operator
testing an explicit permission choice should record the launch choice and any approvals.

### Handoff live run

Sign in to each selected harness on the test PC, install the current Ovis workspace
skill, and configure the agents' Ovis tools to use the dedicated host. Its terminal
roster and task journal must both start empty. Use the literal host `127.0.0.1` over HTTP or HTTPS
with an explicit non-default port. The runner rejects `localhost` and other aliases. Supply `OVIS_MATRIX_TOKEN` in the environment only
when the host requires it. Keep credentials out of the URL.

```sh
export OVIS_MATRIX_URL=http://127.0.0.1:7419
bun scripts/native-agents-live.ts handoffs --caller codex --worker agy --live
```

Inspect the single case before using `bun scripts/native-agents-live.ts handoffs --live` on a
fresh test host for all nine. To exercise selected agy tabs throughout the same run, use
`bun scripts/native-agents-live.ts handoffs --reuse-agy --live`. Only a single run with all nine
reports and matching caller files counts as a complete pass. The runner honors the developer machine's test restriction.
One case gets up to three minutes. The caller must delegate to one visible native worker,
collect its report and write the returned value to `received.txt`. The report and file
must match the fresh challenge in that workspace. A pending approval, unverified pane
or failed launch stops the run. Inspect the workspace in Terminal before deciding
what to do. The runner never answers a question or retries a write.

Preflight always prints JSON. Once live setup begins the runner also prints each attempted
pair and a summary with counts of passed, failed and skipped pairs. A failed preflight for a requested live
run starts zero pairs. Exit 0 means preflight completed or all selected live pairs passed.
Exit 1 means a live prerequisite or pair failed. Invalid arguments exit 2. Dispose of the
isolated test host when finished.
