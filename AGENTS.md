# Machines

- **Threadripper**: the PC the agents work on, normally this one. `home-server` on Tailscale.
  Ubuntu, 64 cores, 184 GiB of memory. Runs CI jobs and the "herdr main" test app,
  `https://home-server.tail1e211e.ts.net:17421` (user unit `herdr-web-main.service`).
- **old-desktop**: `ssh myserver`. Ubuntu, 16 cores, 92 GiB. Runs CI jobs.
- **HostHatch**: `ssh hosthatch`, a rented server. AlmaLinux, 14 threads, 94 GiB. Runs CI jobs.
- **Mac mini**: `ssh macmini`. macOS, Apple M4, 16 GiB. Runs its own Ovis on port 7317. For checks in
  Safari by hand: many of the tests fail on macOS.
