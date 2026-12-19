### Changed
- Unified Cloudflare (`relay.ovis.sh`) and Bun (`relay-ap.ovis.sh` / self-hosted) relays on the same
  `RELAY_PASS` policy, single active PC relay link with global fallback, and single hosted app
  origin (`https://app.ovis.sh`).
- Unified multi-PC relay connections across browsers, mobile apps, and the Electron desktop app to
  connect client-direct over `RelayTransport` / `OtherPcs`, and streamlined CLI onboarding to
  `ovis login` and `ovis pair [--relay]`.

### Removed
- Removed typed pairing codes (`/v1/pair`), codeless numeric-comparison pairing (`pair-sas`),
  regional app mirroring (`app-ap.ovis.sh`), Bun-only monthly byte metering (`4430` /
  `?channel=control`), Electron host-proxied window tunnels (`windowPcTunnels` / `desktopPcs`),
  host-stored relay PC proxies, signed `suite_record` / downgrade history, and pre-0.5.17 relay
  compatibility shims.
