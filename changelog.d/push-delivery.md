### Fixed
- An alert that a push service could not take (no network, a busy or broken service) is tried again
  for about 13 minutes instead of being lost, as long as the agent still waits and the device may
  still be told.
- The phone app rings once for one question: a phone that registered again, because another PC was
  open in between or it came by another address, replaces what it had on this PC. Turning alerts off
  ends all of it.
- With several PCs in the phone app, an alert from one PC no longer takes another PC's open question
  off the phone.
- A terminal with a very long title no longer goes without alerts: the title is cut.
