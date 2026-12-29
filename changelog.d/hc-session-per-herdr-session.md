### Changed
- A server for a named herdr session (`herdr --session work`) runs on, and moves to, herdr-core's
  session of the same name when no `HC_SESSION` or `HC_SOCKET` names one. Two herdr sessions on one
  PC no longer land in hc's shared `default` session together. herdr's unnamed session still uses
  `default`.
