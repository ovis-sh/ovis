### Fixed
- Connecting to a PC over SSH can no longer hand that PC's access key to another program on your
  computer that grabbed the connection's port first (most likely on Windows). The PC's bridge now
  proves it holds the key before Ovis sends it, and Ovis tells you when another program answered
  instead. A PC whose bridge is too old to prove itself gets its bridge updated, as before, before
  it connects.
