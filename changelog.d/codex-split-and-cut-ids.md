### Fixed
- Chat follows the focused column of Codex's `/btw` and `/side` split again, for the layout Codex has drawn
  since 0.171, instead of falling back to the terminal's text.
- On a short or narrow terminal, a `thread-id` that Codex cuts with "…" still identifies the conversation when it
  can only be one that this Codex process itself holds.
