### Changed
- An SSH bridge, and a PC's own Ovis, now register only in `~/.ovis/bridges`: they no longer also
  write an entry in the folder older releases used. An older Ovis app on another computer that
  reaches this PC over SSH starts a bridge of its own there until that app is updated, and the PC's
  row says an older helper is running.
