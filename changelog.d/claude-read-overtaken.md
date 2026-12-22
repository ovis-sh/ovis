### Fixed
- A message is no longer refused with "Claude selection changed during the foreground read" because two of Ovis's own
  looks at a Claude Code tab overlapped, in that tab or in any other. Ovis looks again. If the look after the paste
  still fails, the answer says that the message is in the terminal's input line and was not sent.
