### Added
- Multi-PC `/ws/fap?machine_id=<id>` relay (`FapRelay`), 3-tier FAP-to-`hc` terminal handoff
  (`co-attach`, `fork`, `takeover`), and `ThreadHub` host status/activity multiplexing behind the
  default-OFF `experimentalFapRelayHandoff` (`OVIS_EXPERIMENTAL_FAP_RELAY_HANDOFF`) setting.
- Direct `argv` launch, `split` `env` forwarding, `file.*` machine scoping, and regenerated `hc`
  RPC protocol types.

### Fixed
- Remote FAP relay now forwards a paired device's own `Device` credential instead of borrowing the
  forwarding PC's owner token, and fails closed with error `101` and close `1008` when a legacy
  peer answers `access !== "read"` to a read-only relay.
- Handed-off `hc` terminals are labeled `ovis.fap_owner_only="1"` and hidden or refused (`403
  owner_only`) for open LAN and Portal visitors across snapshots, `/api/pane/*`, `/api/machines/*`,
  and `/ws`.
- Exclusive terminal takeover now resolves canonical thread UUIDs across aliases, preflights
  placement before interrupt/launch, reserves ownership atomically, requires an exact `(thread,
  paneId)` match on release, and persists active locks and release tombstones (`0600`) for restart
  reconciliation.
- Historical cold-replay notices are separated from live FAP thread transitions so replaying an old
  failed thread never re-fires push or webhook alerts.
