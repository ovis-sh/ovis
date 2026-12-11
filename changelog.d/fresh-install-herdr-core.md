### Changed
- On a Linux or macOS PC with no herdr, no Herdr app and no earlier Ovis plugin, the one-line
  installer now installs herdr-core 0.1.23 (pinned and checked against its SHA-256, into
  `~/.local/bin`) and runs Ovis on it, instead of installing herdr. The installer records herdr-core
  as a default that Settings > Runtime can change, where it used to lock the runtime with
  `OVIS_RUNTIME`; running it again on an earlier install does the same. `--no-service` now also
  holds on herdr-core: Ovis starts once and no service is set up.
- A PC where Ovis ran as a herdr plugin now keeps herdr, with the installer and when Ovis picks the
  runtime by itself, even where a herdr-core answers; Settings > Runtime switches to herdr-core. A PC
  that already has herdr keeps it, the Herdr app's herdr-core is used as before, and Windows is
  unchanged.
- Ovis started on a PC with no herdr and no earlier plugin now picks herdr-core by itself when one
  answers, as Settings > Runtime's default says.
