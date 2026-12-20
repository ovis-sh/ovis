# Run background workers with the public FAP host

Ovis starts a native terminal by default. For a worker in an existing tab, choose
[`tasks.assign`](sdk-sessions.md#reuse-a-worker-with-its-current-permissions) to keep its conversation and permissions.
Choose FAP explicitly for a background thread. Ovis talks to the separately installed
[reference host](https://github.com/sisyphuslabs/fap-drivers/tree/a0773849d78db2f6fbf7f8a40df985afed7bef61)
through `/ws/fap`. This works without OmO.

## Open a worker

On the local PC, open **Agents** from the header. On a phone, use **More → Agents**.
Choose a harness, execution method and permissions. Unavailable methods show the reason supplied
by the agent host. On wide screens, expand the panel or keep it beside Terminal. Closing an agent
tab hides its view and leaves the worker running.

**Tasks** groups tracked native and background assignments by workspace. Open a task to read the
thread or visit its pane. Refresh to check an updated report. Stopping a native handoff after
delivery releases the caller and leaves the agent running. Stopping a background turn requires
confirmation and targets only the recorded turn. A conversation created directly from **Agents** has
no Ovis task record.

**Show worker terminal** is available when the host publishes a verified herdr-core reference.
Ovis checks the terminal address, thread and instance on the current runtime before navigating.
The pinned host supports `terminal-interactive` for Antigravity, Claude Code and Codex on
herdr-core. Choose it when a person will be present to review prompts. This mode requires an
explicit full-access ceiling because the agent starts with its own settings. It adds no approval
bypass. An earlier host without terminal references still shows thread events.

For an unattended worker, choose an ordinary background method and select the desired
permission level. With explicit full access, the preset can answer tool requests immediately.
The older `terminal` method can disable approvals and is excluded from tracked background launches.

## Reuse an open tab

Open **Agents** from the tab that will receive the report. Under **Agents in this workspace**,
select **Assign task** beside another idle agent, enter the task and choose **Send task**.
The host verifies the conversation before sending. **Tasks** shows the assignment and its
report. The ordinary path keeps working without a FAP installation.

The local owner can opt into **Track this task with FAP** on a supported native SDK host.
This grants one assignment using the permissions already selected in Claude Code,
Codex or Antigravity. The host must permit the full-access ceiling. The agent may still
ask a native question. Answer it in the original terminal. **Take back control** cancels a
pending send or stops waiting for delivered work. The original program and tab stay open.
The host never creates a new tab or repeats a send when a borrow cannot be confirmed.

## Use the local SDK

With the pinned driver installed, set `OVIS_FAP_NATIVE=1` on the Ovis host and restart it.
Only enable this for an installation and driver configuration you trust. The SDK and its
driver modules run in the Ovis process. A custom `OVIS_FAP_LINK_COMMAND` always takes
precedence and uses the separate command. Unset the flag and restart to restore the
default pipe. Browser access still passes through the existing authenticated WebSocket.

On a local Linux or macOS herdr-core this mode uses the driver's HC client for ordinary
RPCs, terminal streams and status events. Ovis keeps the startup handshake and the
specialized path for per-request cancellation and last-moment write checks. Remote and
Windows terminals keep their existing transport. Runtime selection stays unchanged.

## Check the host PC

Run these commands from an Ovis checkout on the PC that serves the workspace. Use the same OS
account and environment as the Ovis service. The pinned public host requires Linux or macOS,
Bun 1.5.0 or newer, and a signed-in harness for real work. Check `bun --version` on the
service's PATH as well as in your shell. The installer uses the system `tar` command.

```sh
bun scripts/fap-drivers.ts doctor
```

This resolves the command as Ovis would without starting it or printing its arguments. The
revision in the result is the installer pin. The diagnostic does not authenticate existing files.
A status of `configured` means the bridge has a launch command. To see which harnesses can
actually run, use the background worker picker on the host or its `agents.harnesses` SDK call.

| Result | What to check |
| --- | --- |
| `not_installed` | The service account needs the skill or an explicit command. |
| `runtime_missing` | Put Bun on the service's PATH, in `~/.bun/bin` or in `~/.local/bin`. |
| `bad_command` | Set `OVIS_FAP_LINK_COMMAND` to a JSON array of command words. |
| `override` | This command takes precedence over both skill paths. Verify the executable yourself. |
| `legacy` | Ovis can also discover the previous `~/.agents/skills/omo-harness` installation. |

## Install a verified copy

```sh
bun scripts/fap-drivers.ts install
```

The installer checks the pinned GitHub archive against its SHA-256 digest before extraction.
It prints the new source directory under `~/.local/share/ovis` and links it at
`~/.agents/skills/fap-drivers`. The link also makes the skill discoverable to agents that
use this folder. The installer leaves any existing skill, broken link, command override,
credentials and driver settings untouched. It installs no Ovis dependencies.

To update an existing Ovis-managed link, run `bun scripts/fap-drivers.ts update`. The script
verifies the new archive, switches the link and leaves the old directory available for
rollback. It refuses a custom command, a regular directory or an independently managed
link. Restart Ovis after switching.

For an independently managed installation, the service can instead set
`OVIS_FAP_LINK_COMMAND` to an array such as
`["/absolute/path/to/bun","/absolute/path/to/fap-drivers/scripts/cli.ts","link","serve"]`.
The bridge runs the words directly. Use absolute paths and restart the service after changing
its environment. Existing connections use the host they opened.

To undo the scripted install, confirm that the link still points to the source directory
printed by the installer. Remove only that link with `unlink ~/.agents/skills/fap-drivers`.
This leaves the source directory, thread journal and configuration in place.

## Choose a permission policy

The reference host can default to `full-access` when its ceiling permits it. To limit all
workers on this host to read-only requests, configure the host's
`~/.config/fap-drivers/access.json` before starting work. Keep any stricter existing policy.

```json
{ "access": "operate", "preset_ceiling": "read-only" }
```

Ovis background tasks require a selected harness, surface and permission. When you explicitly
choose `full-access`, ordinary background workers use `requests: "preset"` to handle tool
requests immediately. The reference host declines questions that need a human answer under
that policy. Other presets and interactive terminals use `requests: "wait"` for approvals
that reach the host. A harness may handle other decisions
through its own preset. A surface that cannot honor a selected policy may be unavailable.
`handover: "none"` and `parent: "none"` omit inherited skills and parent pointers. The worker
can still use its machine's normal memory, settings and agent defaults. Use a separate OS
account or VM when you need isolation.

Antigravity's `agy` driver runs headless. Its `agy-acp` driver can send permission requests
through the link. Avoid opening the same conversation in both ACP and an interactive terminal
at once. Both can save the full conversation and replace each other's work.

## Use a local MCP profile for one task

Set `OVIS_TASK_MCP_PROFILES` on the Ovis host to the absolute path of a private
JSON file you own, outside the worker's checkout. Use mode `0600` and a private
parent folder. Leave the variable unset to disable task profiles. Only a direct
owner using the built-in local link can start these tasks. Files are read at
launch. Command paths and arguments are host settings. The task accepts only the
profile name, and the Ovis journal binds that name and the preview choice to the
request key. Keep secrets out of command arguments, which FAP can record.

Here is a browser profile for a Mac running Aside. Use the path to the installed
CLI on that Mac, open a private browser window first, and choose the worker
presets you actually allow. The permissions list controls when Ovis may attach
the tool. The MCP server and operating system still govern what it may do.

```json
{
  "aside_browser": {
    "command": "/absolute/path/to/aside",
    "args": ["mcp", "--host", "local", "--incognito"],
    "permissions": ["auto"],
    "preview": { "kind": "browser", "tool": "repl" }
  }
}
```

First check `ovis sdk call agents.harnesses`. Select a local surface whose
`capabilities.mcp` includes `stdio`. For example, from a verified agent pane on
that Mac, with the person's permission to show the returned image, use a fresh
request key and their approved preset.

```sh
ovis sdk call tasks.background --input '{"from":"PANE_ID","key":"UUID","agent":"agy-acp","surface":"acp-v1","permission":"auto","mcpProfile":"aside_browser","mcpView":true,"prompt":"Use only aside_browser repl. Open https://example.com/ in a new test tab, return one JPEG viewport with display(await page.screenshot({type: \"jpeg\", quality: 40})), close your test tab and report the page title."}'
ovis sdk call tasks.wait --input '{"id":"TASK_ID","waitMs":60000}'
```

The first call requires explicit opt-in to background execution. An existing
terminal keeps its current settings. Profiles never add launch flags to it.
An unavailable or disallowed profile gives `fap_mcp_unavailable`. A surface
without stdio MCP gives `fap_mcp_unsupported`. No alternate worker starts.

**Optional preview.** A Bun source installation with the private view broker
enabled can show one tool's latest JPEG response in the calling pane and
**Workspace activity**. The operator names the tool in `preview` and the task
opts in with `mcpView: true`. Leaving it out runs the original server directly.
Use `kind: "computer"` only for an approved desktop provider. For Aside Computer
Use, use a separate local profile with `["mcp", "--computer-use", "--app", "APP_ID"]`
and the app permissions selected by the owner. The view is read-only and visible
only to direct owner connections. It updates on matching tool results, so a task
that returns text alone has no preview. The integration never enumerates tabs or
captures the desktop. Oversized images and other image formats are skipped.

Only share images intended for both the agent and the owner. Tool results still
travel to the model and may appear in its history. Ovis keeps the last preview
in memory. It disappears on a confirmed task end, a changed terminal, revocation
or 15 seconds without another frame. A stopped share stays stopped for that task.
Stopping the view leaves the worker running. Use `tasks.interrupt` on its recorded
turn to interrupt a worker. A provider that created a separate job needs its own
stop operation and confirmation. See [Aside MCP](https://docs.aside.com/help/developers)
and [Computer Use](https://docs.aside.com/help/computer-use).

## Verify interoperability without model calls

Run on a disposable Linux test VM with the checkout's dependencies installed.

```sh
bun scripts/fap-drivers.ts smoke
bun scripts/fap-drivers.ts smoke --tasks
OVIS_FAP_NATIVE=1 bun scripts/fap-drivers.ts smoke --tasks
```

The third command exercises the SDK and checks two assignments to a single disposable
HC terminal using a shell fixture. It needs herdr-core on PATH or OVIS_HC_BIN.
The second command includes the first check and needs `herdr` on PATH or `OVIS_HERDR_BIN`.
On a development PC that delegates tests to VMs, use
`dori heavy public-fap -- bun scripts/fap-drivers.ts smoke --tasks`.

Each run downloads a fresh, checksum-verified public host and
[operation schema](https://github.com/sisyphuslabs/fap/blob/2b7c5e74772d26a0bc75677ec998aa243874b28b/schema/ops.json).
A temporary home, isolated Ovis server and the driver's recorded test executables exercise
the actual SDK and WebSocket path. The check compares allowed operations and retry rules,
checks that all three harnesses advertise interactive terminals as an explicit choice,
runs two turns for Claude Code print, Codex exec and Antigravity, verifies duplicate
requests and replay, and declines a synthetic ACP permission request. A missing fixture
fails the check. The task check also starts its own herdr session, runs the three
assignments in parallel and verifies each report against the thread and turn that ran it.
The smoke tests do not establish real account availability or model behavior.
