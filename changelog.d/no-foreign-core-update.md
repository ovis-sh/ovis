### Fixed
- The desktop app no longer updates or restarts a herdr-core it cannot prove is its own. It runs
  `hc update --from`, and its server restarts a core to fix its environment, only for the one
  listener at the exact address of the app's own session (`ovis`, or the one `HC_SESSION` named, as
  staging's `ost`) whose process serves that session by its own environment, read on Linux. A core
  serving another session at that address, one `HC_SOCKET` or hc's config points elsewhere, any core
  on Windows or macOS, and `default` keep their process, uptime and the hc they run from; the app
  then replaces its copy of hc as a file, asking hc nothing, and the log says why.
- The app records its session in `hc-session` only once its core has started, so a launch that
  fails no longer points the app's removal at another session's core.

### Changed
- A server started by the herdr plugin or the `ovis` command no longer restarts the herdr-core it
  reaches to clear an agent's `NO_COLOR` from its terminals, and no longer takes the desktop app's
  session file from the environment it was started in. hc 0.1.23 already starts a core from the
  login's environment, and Ovis still turns colour back on in the terminals it opens.
