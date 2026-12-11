### Added
- Local 3-tier FAP-to-`hc` terminal handoff (`co-attach`, `fork`, `takeover`), `/api/fap/handoff-terminal`
  and `/api/fap/release-handoff` routes, and `ThreadHub` host status/activity multiplexing behind the
  default-OFF `experimentalFapHandoff` (`OVIS_EXPERIMENTAL_FAP_HANDOFF`) flag.
- Direct `argv` launch, `split` `env` forwarding, `file.*` machine scoping, and regenerated `hc`
  RPC protocol types.

### Fixed
- Feature-OFF startup isolation: when `experimentalFapHandoff` is off (default), the host creates
  no `ThreadHub` or status collector hook and performs zero lock-file I/O, ignoring any leftover or
  corrupt lock file without blocking local `/ws/fap` writes.
- Handed-off `hc` terminals are labeled `ovis.fap_owner_only="1"` and hidden or refused (`403
  owner_only`) for open LAN and Portal visitors across snapshots (with recomputed mixed-tab sidebar
  status), `/api/pane/*` (including repeated query params and media-type-agnostic JSON bodies),
  file/directory/diff/git/PR/session-history routes, `/api/seen`, push/webhook deliveries, and `/ws`.
- Terminal handoff now enforces ownership for both `takeover` and `co-attach`, resolves canonical
  thread UUIDs fresh and rewrites outbound mutating params to the checked UUID, preserves confirmed
  `launchedPaneId` on post-launch failures, validates split eligibility and confirms thread stop on
  interrupt, and validates local trusted endpoints without echoing URLs or `argv` in responses.
- Lock recovery fails closed until initial baseline completes and on corrupt lock files, scopes
  locks and tombstones by `(herdrIdentity, threadId, paneId)` without a drop cap, requires both
  `threadId` and `paneId` on release, and returns `500` if persisting a release fails.
- Replayed events before `replay_complete` (including resumed `from_seq`/`from_turn` subscriptions)
  are always marked `replayed: true` so push and webhook alerts never re-fire on historical failures.
