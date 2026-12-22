### Added
- One Ovis can now show other herdr sessions of the same PC, with no SSH. Open **Settings → PCs &
  devices → Add a connection → SSH** and press a session under **herdr sessions on this PC**. The
  session shows as a PC of its own in the sidebar. Ovis serves it through a child server on
  loopback, connects again when the session restarts, and has nothing to install or update for it
  ([#4807](https://github.com/ovis-sh/ovis/issues/4807)).
