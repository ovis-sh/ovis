### Fixed
- Removing the desktop app (the .deb, or the Windows uninstaller) no longer stops the herdr-core
  server on its `ovis` session, and asks hc nothing. Before, it ran `hc server stop` there, which
  stopped whatever core held that session, one the herdr-core CLI, the Herdr app or another Ovis had
  started included, with its terminals and agents. The core and its terminals now keep running;
  stopping one is a separate step of your own.
