### Added
- Ovis installs its agent skills (ovis-workspace and ovis-setup) where coding agents read them,
  `~/.agents/skills` and Claude Code's skills folder, and keeps them current with the running
  version on every start and after an update, each copy stamped with that version. A copy you edited
  or linked yourself is left as it is. Settings → Agents shows each skill's installed version beside
  this Ovis's, with Install or Update and Remove, and `ovis skill status|install|remove` does the same
  in a terminal. A removal stays until you install them again.
