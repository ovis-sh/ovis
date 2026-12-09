### Removed
- Retired the legacy `app/mac` and `app/windows` native WebView wrappers and their release
  workflows (`mac-dmg.yml`, `windows-app.yml`) in favor of the Electron desktop app; legacy
  `/Ovis.dmg` and `/Ovis.exe` download URLs now redirect to the desktop installers.
- Removed the legacy `herdrweb.dev` root redirect stubs from `site/` while keeping `site/demo/`.
