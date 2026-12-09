### Removed
- The built-in browser (desktop app browser tabs, PC-hosted browser and phone/web view, own-browser
  driving, `ovis browser` / `ovis_browser_*` agent tools, the per-agent browser MCP setting, and the
  Settings → Browser page). Web link settings moved back to Settings → Chat → Files, and any saved
  choice to open links in the built-in browser falls back to the system default.
  What it left on disk stays until you delete it: the desktop app's browser profile (its cookies and
  sign-ins, the `ovis-browser-mine` partition in the app's data folder), and in Ovis's state folder the
  `browser` folder (the browser Ovis downloaded, its profile, and what agents saved from pages),
  `browser tools` and `browser-tokens`. The `/api/browser/*` routes, the `browser-control` and
  `browser-input` messages and the `ovis_browser_*` calls are gone on purpose, an exception to the API
  only growing: older apps and agents get a clean refusal.
