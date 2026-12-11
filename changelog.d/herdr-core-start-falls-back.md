### Fixed
- Ovis no longer stops when starting the herdr-core it found on this PC, or the one you chose in
  Settings, fails with an error: it shows herdr TUI's terminals for that run, its log names the
  error, and Settings > Runtime says Ovis could not start herdr-core. It still stops with
  OVIS_RUNTIME=herdr-core (the desktop app) and when the state folder is a link, another account's
  or held by another Ovis. A herdr-core that starts without its core ever answering is not covered
  yet; a later fix handles it.
