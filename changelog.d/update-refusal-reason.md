### Fixed
- When an updated Ovis refuses to start, the app now says its own reason instead of "The new bridge failed
  its startup health check", and the version before serves again.
- An update that needs a newer herdr-core than the PC has now stops before it replaces the running Ovis, and
  names the command to run. PCs still on 0.5.17 see it too.
