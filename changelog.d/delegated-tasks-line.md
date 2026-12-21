### Changed
- Several delegated tasks above the message box take one line that counts what works and what
  finished, and names the worker that needs you. Open it for a short scrolling list: each row carries
  the worker's own name, opens its pane, and keeps Cancel in its menu.

### Fixed
- A delegated worker that is still working no longer reads "Ended · check its reply" because its
  start could not be confirmed, or because it was only resting on its own background work, as long as
  its pane holds the conversation Ovis saw the task go to. Finished tasks leave the list after the
  coordinator's next turn.
