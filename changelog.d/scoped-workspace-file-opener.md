### Added
- Owning-machine, root-bound workspace file opener (`/api/fs/scoped/stat`, `/api/fs/scoped/file`)
  and workspace-scoped git diffs (`/api/workspace/diff/files?workspace_id=…`,
  `/api/workspace/diff/file?workspace_id=…`) anchored to held directory descriptors with symlink,
  FIFO, sensitive credential, and state-file hardlink protection.
- Workspace-scoped `files.read`, `files.stat`, and `files.diff` support in `@ovis/sdk`, `ovis sdk`,
  and `ovis mcp` (including read-only mode and owning-machine forwarding via `machineId`).
