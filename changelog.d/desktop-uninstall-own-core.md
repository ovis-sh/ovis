### Fixed
- Removing the desktop app (the .deb, or the Windows uninstaller) stops the herdr-core server of the
  app's own session, `ovis`, and only that one. Before, the stop also reached a core that a `socket`
  in hc's config pointed at, whichever session it served, and it asked hc even when no core ran on
  the session, which could start one. Now a core on any other session keeps running, and with no
  process listening on the `ovis` session's socket (a stale socket file included) hc is not asked.
