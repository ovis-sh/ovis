### Fixed
- On herdr-core, a repository whose Git directory is kept outside its checkout
  (`git init --separate-git-dir`) names its working folder as the main checkout again:
  **Open worktree…** lists it and new worktrees are put under its name.
