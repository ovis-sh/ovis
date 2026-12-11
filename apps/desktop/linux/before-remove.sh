#!/bin/bash

[ "$1" = remove ] || exit 0

# Run as the user: stops the core on the app's own hc session, `ovis` (only the app uses it, src/children.ts
# HC_SESSION), with the terminals in it, and never a core on any other session (README.md "Removing the app"). The
# session's socket is worked out here as hc does for HC_SESSION=ovis (packages/hc/core-socket.ts) and handed to hc as
# HC_SOCKET, so neither an inherited HC_SOCKET nor a socket in hc's config can point the stop elsewhere. hc is asked
# only while a process listens on that socket (a stale socket file is nothing to stop), since hc may start a core for
# a command when none runs; anything it cannot read or that fails stops nothing. The session and its socket are
# packages/hc/app-session.ts's, which this cannot import: app-session.test.ts runs ovis_socket against it.
ovis_socket() {
  local run="${XDG_RUNTIME_DIR:-}"
  [ -n "$run" ] || [ ! -d "/run/user/$(id -u)" ] || run="/run/user/$(id -u)"
  if [ -n "$run" ]; then echo "$run/herdr-core/ovis.sock"; else echo "${XDG_STATE_HOME:-$HOME/.local/state}/herdr-core/ovis/ovis.sock"; fi
}

stop_ovis_core() {
  local hc="$1" user="$2" socket
  socket="$(ovis_socket)"
  # /proc/net/unix: Num RefCount Protocol Flags Type St Inode Path; Flags 00010000 is a listening socket
  if ! awk -v path="$socket" '$4 == "00010000" && substr($0, length($0) - length(path)) == " " path { found = 1 } END { exit !found }' /proc/net/unix 2>/dev/null; then
    echo "Ovis: no herdr-core server runs on its session (ovis) for $user, so none is stopped. Cores on other sessions keep running."
    return 0
  fi
  if HC_SOCKET="$socket" "$hc" server stop >/dev/null 2>&1; then
    echo "Ovis: the herdr-core server of its session (ovis) for $user is stopped, with the terminals in it. Cores on other sessions keep running."
  else
    echo "Ovis: could not stop the herdr-core server of its session (ovis) for $user; it may still run."
  fi
}

wanted="${PKEXEC_UID:-${SUDO_UID:-}}"
case "$wanted" in '' | *[!0-9]*) exit 0 ;; esac
entry="$(getent passwd "$wanted")" || exit 0
# the account's own numbers, not the variable's spelling (00 is root too): never root
user="$(printf '%s' "$entry" | cut -d: -f1)"
uid="$(printf '%s' "$entry" | cut -d: -f3)"
home="$(printf '%s' "$entry" | cut -d: -f6)"
[ "$uid" != 0 ] || exit 0
hc="$home/.config/Ovis/bin/herdr-core"
[ -n "$user" ] && [ -x "$hc" ] || exit 0

runtime="/run/user/$uid"
[ -d "$runtime" ] || runtime=""
command -v runuser >/dev/null 2>&1 || exit 0
timeout 20 runuser -u "$user" -- env -i HOME="$home" USER="$user" LOGNAME="$user" PATH=/usr/local/bin:/usr/bin:/bin \
  ${runtime:+XDG_RUNTIME_DIR="$runtime"} HC_SESSION=ovis /bin/bash -c "$(declare -f ovis_socket stop_ovis_core); stop_ovis_core \"\$@\"" stop_ovis_core "$hc" "$user" \
  || echo "Ovis: could not check the herdr-core server of its session (ovis) for $user; it may still run."
exit 0
