### Fixed
- A second Ovis server no longer serves a herdr-core another Ovis already serves (each on its own
  state folder), which sent approval cards to one of them only and every push alert twice. It
  stops at startup and names the Ovis that serves the core and where to open it. A server that was
  killed lets go of the core 15 s after its last heartbeat; one on the same state folder takes it
  at once.
