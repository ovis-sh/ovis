### Added
- Added `@ovis/sdk` (`packages/sdk`, plus the Bun-only `@ovis/sdk/local` subpath) providing a typed,
  browser- and Bun-compatible client over Ovis host HTTP/WebSocket APIs, local `/ws/fap` agent links
  with abortable handshakes and read-only mode negotiation, passive `/api/session/passive` roster
  reads, and declarative surface dispatch.
- Added `ovis sdk` (`list`, `describe`, `call`) and `ovis mcp` (stdio and loopback-only HTTP with
  Bearer auth and Origin checks) commands in `apps/cli`, backed by `OVIS_SDK_SURFACE` with
  fail-closed `--read-only` filtering, monotonic option parsing, origin-bound credentials, bounded
  streaming reads, and repeatable `--allow-root` workspace scoping for `files.{read,stat,diff}` that
  unconditionally denies Ovis state directories and credential paths.
- Wired `apps/web/src/lib/fap/` to `@ovis/sdk` for local `/ws/fap` link creation and cancellable
  support probing.
