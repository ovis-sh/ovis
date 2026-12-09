### Changed
- Settings from before Ovis took its name are moved for you: the first start after this update
  renames each `HERDR_WEB_*` setting to its `OVIS_*` name in the plugin's `env` and `.env` files
  (the old file stays beside it as `.bak`), and one set in a shell or a service unit is used for that
  start and written to the plugin's `env` file, so an install whose access token had the old name
  keeps it. The old names are no longer read anywhere else.

### Removed
- Unused `alt-runtime` runtime stub (`OVIS_RUNTIME` now accepts `herdr` or `herdr-core`).
