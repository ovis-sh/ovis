### Fixed
- Removing the desktop app (the .deb, or the Windows uninstaller) stops the herdr-core server on its
  `ovis` session only when that server runs from the app's own copy of hc. A server on that session
  started some other way (the herdr-core CLI, the Herdr app, another Ovis, another hc build) keeps
  running, and the removal says which program runs it. Before, the removal stopped whatever core
  ran on that session, with its terminals and agents. With no core on the session, the removal no
  longer asks hc anything.
