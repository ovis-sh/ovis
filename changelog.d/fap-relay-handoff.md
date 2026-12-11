### Added
- Local 3-tier FAP-to-`hc` terminal handoff (`co-attach`, `fork`, `takeover`), `/api/fap/handoff-terminal`
  and `/api/fap/release-handoff` routes, and `ThreadHub` host status/activity multiplexing behind the
  default-OFF `experimentalFapHandoff` (`OVIS_EXPERIMENTAL_FAP_HANDOFF`) flag.
- Direct `argv` launch, `split` `env` forwarding, `file.*` machine scoping, and regenerated `hc`
  RPC protocol types.

### Fixed
- Feature-OFF startup isolation and always-on privacy authority: when `experimentalFapHandoff` is off
  (default), the host creates no `ThreadHub` and performs zero lock-file I/O, ignoring any leftover or
  corrupt lock file without blocking local `/ws/fap` writes, while a single always-on `PaneAccess`
  authority still classifies live and closed-retained `fap_owner_only` panes fail-closed.
- Handed-off `hc` terminals labeled `ovis.fap_owner_only="1"` are hidden or refused (`403 owner_only`)
  for open LAN visitors, Portal visitors, and peer bridges (`bridgeAuthorized`, `x-ovis-peer-bridge: 1`,
  and vouched peer PCs) across snapshots (stripping hidden `parent_pane_id` and recomputing tab/workspace
  roll-up status), remote frames, `/ws`, `/api/pane/*` (including directional swap neighbor resolution),
  `/api/workspace/*` (including `close_group` sibling expansion), `/api/fs/*` (final realpath
  authorization after route body-size checks), `/api/sessions/*` (retained checkout paths), `/api/seen`,
  and push/webhook alerts (with privacy retained across pane close).
- Terminal handoff preserves confirmed `launchedPaneId` even when post-split snapshots fail, checks
  `bindHandoffPane` persistence results, enforces a strict stopped-status allowlist on takeover,
  requires live `hc` detach proof before unlocking on `/api/fap/release-handoff`, refuses mutable
  selector fallbacks while forwarding caller scope, and validates local trusted endpoints without
  query/fragment/userinfo/arbitrary paths.
- Lock recovery requires a real non-empty core identity (never `"default"`), verifies live
  `ovis.fap_thread` and `ovis.handoff_mode` labels with a snapshot-vs-bind epoch guard, gates
  `thread_create` and all write ops behind baseline readiness, propagates real POSIX parent-directory
  fsync errors, opens dedicated upstream replay streams when late subscribers request earlier history,
  and marks replayed events before `replay_complete` with `replayed: true`.
