### Changed
- Sped up opening, removing, and switching Git worktrees and creating, closing, and switching sessions across both host and web UI: atomic rename-and-background-delete worktree removal, cached Git/PR/diff/log/favicon and command lookups, warm terminal attachments, optimistic create/close UI updates, and reduced render and layout work during sidebar switching.
