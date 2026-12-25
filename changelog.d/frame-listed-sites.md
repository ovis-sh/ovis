### Added
- Opt-in `OVIS_FRAME_SITES` server setting: a site whose origin it lists (such as a wiki or a
  dashboard on your own network) shows in a browser panel as the page itself, framed by the window
  with that browser's own sign-ins, instead of only while an agent drives it. Unset, every site
  shows as before.
- `browser.open` takes `profile` in `ovis sdk call` and the MCP tools too: `"viewer"` opens a page
  only where it is drawn in the person's own browser (for a site, where the PC lists its origin),
  and is refused otherwise.
