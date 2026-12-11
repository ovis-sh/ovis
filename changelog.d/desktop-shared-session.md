### Changed
- A new desktop app install runs on herdr-core's shared session, so the terminals the hc command and
  the Herdr app open show in Ovis too. An existing install stays on its own session and can move
  from Settings → Runtime → Shared terminals, after a confirm that says its terminals there close.
  On the shared session the app never updates, restarts or stops the core, and removing the app
  leaves it running.
