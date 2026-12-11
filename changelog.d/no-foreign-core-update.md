### Fixed
- The desktop app no longer updates or restarts a herdr-core on another hc session. Only the core
  of the session the app recorded as its own (`ovis`, or the one `HC_SESSION` named, as staging's
  `ost`), at that session's own socket, is updated onto a newer bundled hc or restarted by the
  server's one-time environment fix. A core on any other session, `default` above all, or one
  `HC_SOCKET` or hc's config points elsewhere keeps its process, its uptime and the hc it runs from,
  and the log says why.

### Changed
- A server started by the herdr plugin or the `ovis` command no longer restarts the herdr-core it
  reaches to clear an agent's `NO_COLOR` from its terminals. hc 0.1.23 already starts a core from
  the login's environment, and Ovis still turns colour back on in the terminals it opens.
