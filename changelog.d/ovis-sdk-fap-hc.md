### Added
- Added the `@ovis/sdk` TypeScript client covering Ovis machines, workspaces, tabs, panes, files,
  and structured FAP agent threads (`agents.*`, `fapLink()`, and `sendAndStream()`), along with
  the `ovis sdk` CLI subcommands and `ovis mcp` Model Context Protocol server.
- Added read-only `watch` access on `/ws/fap` restricted to passive read ops (`thread_list`,
  `thread_read`, and `harnesses`) and multi-PC `FapRelay` forwarding across local, SSH, direct,
  and relayed machines.
- Added the lazy `FapThreadHub` multiplexer that tracks only active turns and pending requests,
  integrating with Ovis push notifications, seen tracking, and sleep-prevention (`awake`) while
  letting idle `link serve` processes retire cleanly.
- Added three-tier `hc` terminal handoff (`co-attach`, `fork`, and exclusive `takeover` with
  `writes_held` protection and one-click web resume) via `/api/fap/handoff-terminal` and
  `/api/fap/release-handoff`.
- Added the lazily loaded `FapThreadView` web surface (`?fap=1` / `?fap_thread=<id>`) with a
  thread launcher, live V2 entity timeline, model and reasoning pickers, usage badge, subagent
  cancellation, approval request cards, optimistic Stop, and terminal handoff controls.
