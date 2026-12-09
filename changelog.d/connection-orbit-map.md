### Added
- Settings → PCs & devices opens on a connection map, above the list: this PC at the center and
  its paired devices and other PCs around it, each PC and device in the state its row shows. A node
  can be dragged, and picking one marks its row in the list and brings it into view. Open map shows
  the map over the whole app. The map is always there and keeps its place while the devices load,
  so the list under it does not move. With no device paired and no other PC yet it shows this PC
  alone and says so in the list's own words, on a fresh install too, where the list says it of
  this device in a row of its own.
- Signed in to an account, the map shows each of your PCs' own SSH PCs and browsers as small nodes
  next to that PC, with the words that PC's own list uses, the same whichever PC is at the center.
  More than three fold into a "+N" you can open, and a browser not seen for 30 days starts folded.
  A PC that is off or did not answer shows its last known ones dimmed, with when it was last
  checked, never as on. An SSH link from one of your PCs to another is drawn as a line between
  the two, and a PC another one reaches over a live SSH link reads On everywhere.
- Your account's devices get a dot on the map: green while one of your PCs that is on has the
  device connected, and always for the device you are using. The map's header counts them too.

### Changed
- An SSH, address or relay entry of a PC that is also one of your account's PCs says what the
  account says of that PC in the sidebar, the list and the map, the same on every PC. A route
  that fails says so as a detail of that route ("SSH: could not connect"), so a PC that is on
  through the relay reads On even while its SSH route is down.
- On a phone, a map with more PCs and devices than fit keeps this device and every one that is
  on, and folds the ones that are off or failed first.
