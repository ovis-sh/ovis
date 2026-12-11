### Fixed
- The desktop app no longer restarts a herdr-core it did not start. When the core on its session
  was started by the CLI, the Herdr app, another Ovis or another hc build, the app skips its
  `hc update` and the server skips its one-time environment restart: the core keeps its process,
  its uptime and the hc it runs from, and the app's log says why. Only the core the app runs from
  its own hc copy is updated or restarted, as `Removing the app` in apps/desktop/README.md describes.
