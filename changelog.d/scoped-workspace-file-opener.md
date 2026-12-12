### Added
- Owning-machine, root-bound workspace file opener (`/api/fs/scoped/stat`, `/api/fs/scoped/file`)
  anchored to ref-counted held directory descriptors with single-link, same-device, symlink, FIFO,
  sensitive credential, ancestor-identity, and fail-closed state-folder protection.
- Workspace-scoped `files.read` and `files.stat` support in `@ovis/sdk`, `ovis sdk`, and
  `ovis mcp` (including read-only mode for paired watch devices and allowlisted owning-machine
  forwarding via `machineId`).
