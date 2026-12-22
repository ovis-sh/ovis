### Fixed
- **Send now** into a Claude Code that is working no longer sends a text somebody changed in the terminal in the
  meantime, on herdr-core. herdr-core waits until nobody has typed for 3 seconds; Ovis now checks the input box after
  that wait instead of before it, and leaves the message there unsent if it is no longer the one it typed.
