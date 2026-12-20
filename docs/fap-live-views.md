# Live worker views · local experiment

## Browser sources in the lab

**Workspace activity** shows one list for the current PC and workspace. Each pane has one
heading. Its live browser and computer views appear together below it. A pane with no live
page shows a short terminal preview. Select a heading to return to the terminal, a preview
to open its page, or the tab icon for a separate HC view of a local page. Closing a separate
view reveals its original terminal. The final view closing ends the publication.

| Source | How it appears | Who controls the page |
| --- | --- | --- |
| Ovis browser | `browser.open` on the host | Agent or person taking over |
| Harness page | `shareBrowserPage(page, options)` | Original harness |
| New pages in an enrolled task | `watchBrowserContext(context, options)` | Original harness |
| Computer-use provider | `shareComputerView(view, options)` | Authorized provider |
| Personal tab | Person chooses **Share a tab or window → Share a browser tab** | Original browser |

The Ovis browser accepts `browser` values `brave`, `chrome`, `chromium` and `edge` on the local PC.
The chosen product appears on the page tab and activity tile. Each choice has its own persistent
agent profile, alongside the unchanged default profile. A `fresh` control uses an empty temporary
context in the chosen product. The host can configure executable paths via `OVIS_BRAVE_PATH`,
`OVIS_GOOGLE_CHROME_PATH`, `OVIS_CHROMIUM_PATH` or `OVIS_EDGE_PATH`. `OVIS_CHROME_PATH` remains
the legacy automatic launch override. Only product names are accepted from the SDK.

The [browser guide](../skills/ovis-workspace/references/browser.md) shows the harness integration.
A compatible page supplies `isClosed()` and a JPEG viewport through `screenshot()`. The helper
requires the loopback host of the HC terminal. It never discovers a page on another process,
enumerates tabs or starts a second browser. A tool that exposes no page handle needs an adapter
or a person sharing the tab. The SDK source identifier is cooperative, like other local SDK calls.
The server checks the terminal, active agent and session generation before displaying the page.

## Connecting task-owned views

Register once in the harness process, before the approved task opens any pages. The context
can be an isolated Playwright context supplied by the task. Use exact HTTP(S) origins.

```ts
const watcher = await watchBrowserContext(context, {
  url, terminalId, origins: [new URL(testSite).origin], signal,
})
try {
  await runTask(context)
} finally {
  await watcher.stop()
}
```

Only pages created after registration are eligible. No existing tabs are enumerated. The
first navigation outside the list ends that page's share, even if it navigates back. Closing
the context or aborting the task detaches the listeners. A changed host, terminal, session or
workspace requires a new registration. Individual shared pages and all controls stay separate.

A computer-use tool that already has its own approved viewport may use
`await shareComputerView(view, { url, terminalId, signal })`. The supplied view implements
`isClosed()` and `screenshot({type, quality, scale, timeout})` and returns JPEG bytes. Call
`await live.stop()` on the returned handle when the task ends. Ovis never finds OS windows
or requests input permissions on the tool's behalf. Products that keep their page handles
or screenshots internal require their own adapter or explicit screen sharing.

## Sharing from a browser

Open **Workspace activity → Share a tab or window** on the device running the source.
Choose a single tab or explicitly select a window with the system picker. Use loopback or
a direct, authenticated owner HTTPS connection. A private HTTP address is for viewing.
Secure-context support varies by browser. If tab selection is unavailable, use window
sharing separately. The optional SSH command is displayed only for a named tailnet host.
It runs only if the person invokes it on their own computer.

On supporting browsers the sender can choose **Scroll the original tab** on the selected
tab's preview. The browser asks separately for this permission. It forwards local wheel
events directly. Neither the server nor another device can send input to the shared tab.
A viewer can expand a preview or stop the publication for all owner devices. The original
page stays open. Switching workspaces or closing the sending Ovis window also ends capture.

Shared tabs and provider views send bounded JPEG previews to this host. Anything visible
in that viewport can appear on the owner's other devices. No browser URL, cookies, DOM,
audio or input channel accompanies the image. Only the latest frame per share is retained
in memory. There are up to four active views and stalled publishers expire after 15 seconds.
The host never recovers shared media after a restart.

For a manually selected window, a viewer chooses **Watch shared screen**. WebRTC sends video
directly. The person sharing can choose the host preview option first for networks without a
direct path. Closing the activity monitor ends a manual window share.

## Pairing, relay and FAP

On a paired address or relay PC, the list uses that PC's verified pane and browser APIs
and the selected PC's own IDs. A missing peer never falls back to a local pane with the
same number. The monitor can follow an Ovis-managed browser on the paired PC. FAP runs
on the selected PC, where its HC connection, driver credentials and MCP profiles remain
local. The owner window reaches its task journal and bounded JPEG previews through the
Ovis machine proxy. The proxy adds an internal owner grant only after the current device
has been checked. Watch-only devices cannot start, read or cancel those private FAP tasks.

SSH is a bootstrap and recovery transport for machines that do not have an Ovis relay
path. It is not part of the normal FAP execution path.

The optional Ovis driver extension resolves `view_refs` on live thread reads and lists
through a private socket. It verifies the HC terminal before and after the lookup.
Each reference carries only a provider, kind, panel ID and instance ID. Personal tabs
are excluded. A reference does not grant access. A missing broker leaves thread operations
available. This experimental extension requires no FAP protocol change.

## Earlier thread experiment

Enable **Live views** in **Agents** with the private socket described below. Open one or more local
threads, then select **Live views**. The current thread and up to three other open
threads appear together. Select a title to resume reading a thread. The Terminal
button checks the terminal again before switching. Closing the monitor leaves its
workers running and stops any display you were sharing.

## Try the isolated demo

Use a disposable Linux or macOS test machine with Bun 1.5, herdr-core 0.1.23, Chrome
or Chromium and the [public driver](fap-drivers.md#install-a-verified-copy) installed by Ovis.
The demo creates two stand-in harnesses. They run in real HC terminals and use
two fresh browser profiles. Neither
uses your sign-ins or spends model credits. The demo listens only on loopback. As with
any local Ovis server, use a trusted test PC where other local processes may access it.

```sh
bun install --frozen-lockfile
bun run build
export OVIS_HC_BIN="$(command -v herdr-core)"
export OVIS_CHROME_PATH="/absolute/path/to/Chrome"
bun scripts/fap-views-lab.ts "$HOME/.agents/skills/fap-drivers" --check
bun scripts/fap-views-lab.ts "$HOME/.agents/skills/fap-drivers"
```

The check uses two Chromium contexts and a synthetic display stream. The interactive
demo prints a URL. Open it, choose **Agents**, select **claude-demo**, then select
**Live views**. Both pages advance through their checklists. Click either page to
take it over. Use **Let the agent continue** to hand it back, or leave the page idle
for ten seconds. Stop the demo with Ctrl+C. Set `OVIS_LAB_PORT` before launch to
choose a free loopback port. Each launch uses new thread IDs.

## Real workers

Use a separate Ovis instance, HC session and driver state. The user running Ovis must
own an empty private directory (mode 0700) for the socket. Use an absolute physical
path with a short name. The test launcher sets this up automatically. For a manually
configured instance, set the following in its environment before it starts.

```sh
export OVIS_FAP_VIEW_SOCKET="$(cd "$(mktemp -d /tmp/ov-live-XXXXXXXX)" && pwd -P)/views.sock"
```

Ovis resolves browser and report references locally with the pinned public driver.
If using a custom `OVIS_FAP_LINK_COMMAND`, point its `HC_SOCKET` at the same
isolated core as Ovis. To disable the experiment, remove the view socket setting
and restart the isolated instance. The ordinary driver installer remains pinned
to its previously verified revision.

- **Browser.** Use an interactive worker with a verified `terminal_ref`. Have that
  agent follow `ovis sdk guide browser`, call `browser.open` and `browser.control`
  from its own pane and keep the control while it works. Playwright may connect to
  that control's restricted CDP endpoint. An independently launched browser, an
  unverified terminal or several active pages in the same terminal give no automatic
  match. A headless thread without a terminal cannot claim a browser by name.
- **Desktop.** On the source PC open Ovis on loopback, select the thread and click
  **Share a window or screen**. Select a window in the browser's picker. In a second
  direct owner session on the same host and thread, click **Watch shared screen**.
  Share only content intended for those viewers. The source is chosen by a person.
  No app is discovered or captured automatically. This is a video-only monitor with
  no OS input or arbitrary CUA pause capability. To stop capture use **Stop sharing**
  or the browser's sharing indicator. The system may require screen recording consent.
- **Transport.** Direct video uses WebRTC without an external STUN or TURN service.
  If the peers cannot connect, stop sharing and explicitly select the host preview
  checkbox before sharing again. That sends a reduced JPEG preview to the authenticated
  Ovis host. It keeps one frame per share in memory. Grants expire after 15 seconds
  without renewal. Each host accepts up to four shares and four direct peers per
  share. The mobile layout works as a viewer. A secure context is needed to share.
- **Report.** When one tracked FAP task on this host matches the thread, the card
  can show its report and any declared artifact paths. It does not open files. A
  thread launched directly through Agents may have no tracked task.

## Boundaries

The extension adds no FAP operations. Fresh local thread reads can include optional
`browser_ref`, `desktop_ref` and `artifact_ref` identifiers. They are hints without
control keys or media. The local driver reads the current identifiers from a private
Unix socket. Ovis checks the authenticated owner's host, boot and whole thread ID.
Browser reads and actions also check the live HC address, instance labels, roster,
control generation and page. Conflicting references fail closed. An older driver
can still supply its existing verified terminal and Ovis can resolve the view locally.
Watch-only clients cannot request these views. An owner may request a selected PC's view
through its Ovis relay, and the destination rechecks the boot, workspace, pane, terminal
and live view grant before each response. The relay carries bounded JSON and JPEG previews
only. It never carries browser cookies, arbitrary commands or tab enumeration.
