### Changed
- On a Linux or macOS PC with no herdr, the one-line installer now installs herdr-core 0.1.23 (pinned
  and checked against its SHA-256, into `~/.local/bin`) and runs Ovis on it, instead of installing
  herdr. A PC that already has herdr, or the Herdr app, and Windows keep what they had. Ovis started
  on such a PC also picks herdr-core by itself when one answers, as Settings > Runtime's default says.
