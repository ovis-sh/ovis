### Fixed
- The desktop app no longer updates a running herdr-core in place. A newer bundled hc is set aside
  whole (with Windows' ConPTY files) and takes over only at a start no core is running at; a core
  that keeps running keeps its hc until it stops, and a set that cannot be switched (a file in
  use) stays as it was. Settings > Runtime says when a newer engine waits for its next start.
- The desktop app's server restarts a core to fix its environment only over the line it checked
  that core on, and only for the one process listening at the exact address of the app's own
  session (`ovis`, or the one `HC_SESSION` named, as staging's `ost`) that serves that session by its
  own environment, read on Linux. A core serving another session there, one `HC_SOCKET` or hc's
  config points elsewhere, any core on Windows or macOS, and `default` are left as they run.
- The app records its session in `hc-session` only once its core has started at that session's own
  address, so a launch that fails, or reaches a core through `HC_SOCKET` or hc's config, no longer
  points the app's removal at another session's core.

### Changed
- A server started by the herdr plugin or the `ovis` command no longer restarts the herdr-core it
  reaches to clear an agent's `NO_COLOR` from its terminals, and no longer takes the desktop app's
  session file from the environment it was started in. hc 0.1.23 already starts a core from the
  login's environment, and Ovis still turns colour back on in the terminals it opens.
