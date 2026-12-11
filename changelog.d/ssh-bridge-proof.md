### Fixed
- Connecting to a PC over SSH can no longer hand that PC's access key to another program on your
  computer that grabbed the connection's port first (most likely on Windows). Everything Ovis sends
  to the PC's bridge now travels in an encrypted connection that only that bridge can open, and Ovis
  tells you when another program answered instead. A PC whose bridge is older gets it updated, as
  before, before it connects; Ovis never stops a program on that PC unless it is sure it is the old
  bridge, and asks you to stop it there when it can't be sure.
