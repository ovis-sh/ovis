# Live worker views · local experiment

## Browser sources in the lab

**Workspace activity → Browser** groups live pages by their original terminal. Click a preview to
return to it or choose **View in separate tab**. A dedicated HC tab shows the same page. Closing
that view returns to its terminal. Closing the last view of a shared page ends the publication.

| Source | How it appears | Who controls the page |
| --- | --- | --- |
| Ovis browser | `browser.open` on the host, with its own profile | The agent or a person who takes over |
| Harness browser | A task calls `shareBrowserPage(page, { url, terminalId })` on its existing page | The original harness |
| Personal browser | The person chooses **Share a browser tab** and picks a single tab | The person in their own browser |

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

Sharing a personal tab requires a secure context such as localhost or HTTPS and a picker that
identifies browser tabs. A window, full monitor or unidentifiable selection is rejected. A person
who wants to share a window can use **Shared screens** separately. On the lab's HTTP tailnet
address, direct owner devices can view shares. The sharing computer can use a loopback connection
through an existing SSH account. The app shows an optional command for a named tailnet host and
never launches it. The tunnel makes the local Ovis address accessible on that computer until closed.
Use a trusted machine. Select the tab from the browser containing it. Stop from its capture
indicator or the Ovis header. Changing workspaces or closing the sending Ovis window ends capture.

Shared tabs publish the selected viewport as bounded JPEG previews to the lab host. Anything
visible on the page, including after navigation, may be visible on other direct owner devices.
The host keeps only the newest picture in memory. No page address, cookies, DOM, control endpoint,
audio or input channel accompany the image. At most four tabs can be shared at once. A silent
publisher expires after 15 seconds. These temporary pages never enter the agent browser's recovery
list. The view protocol uses the current terminal and workspace independently of FAP thread membership.

## Workspace activity in the experiment

The lab exposes screen sharing from **Workspace activity → Shared screens**. On the source PC, open the
local Ovis address in a trusted browser, select a pane, choose **Share a window or screen**, and use the
browser picker. A second direct owner viewing the same workspace can choose **Watch shared screen**.
Only the selected video is shared. The viewer has no desktop input channel. A screen capture is never
started by discovering an agent or opening the activity monitor.

WebRTC sends video directly. For networks that cannot establish the connection, the person sharing can
choose **Preview via host** before selecting the window. The host keeps only the newest bounded JPEG in
memory. Stopping capture, leaving the screen view, changing workspaces, or losing the verified terminal ends
the share. Screen grants and media expire with the host. The source requires a local secure context, which
includes loopback. The lab's owner-only HTTP address on the tailnet is for viewing.

The workspace uses the same local view broker as the thread experiment. Every request verifies the server
boot, runtime lifetime, workspace, tab, pane and terminal. The browser passes no FAP thread ID for this view.
The thread UI described below belongs to the earlier experiment and is disabled in the lab.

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
No watcher, relay or machine bridge can request these views.
