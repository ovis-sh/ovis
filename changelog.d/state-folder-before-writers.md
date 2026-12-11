### Fixed
- Ovis checks its state folder before it writes anything there at startup, whichever runtime it
  serves: a folder that is a link or a Windows junction, belongs to another account, or another
  Ovis serving herdr-core holds now stops Ovis with nothing written. Before, telemetry could write
  its file through a linked folder, or into a folder another Ovis held, before the server refused
  it.
