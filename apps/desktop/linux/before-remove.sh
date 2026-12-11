#!/bin/bash

[ "$1" = remove ] || exit 0

# Run as the user, with HC_SESSION=ovis and nothing else of hc's: stops the core on the app's session only when it is
# the app's own, the one it started from its copy of hc ($1, README.md "Removing the app"). That is the program the
# core runs from (/proc/<pid>/exe), which no other process of the user can make the copy without running the copy itself.
# A core whose program cannot be read is left alone as well. hc starts a core for any command but --version when none
# runs, so hc is asked nothing while the session's socket is not there (packages/hc/core-socket.ts finds it the same way).
own_core_stop() {
  local hc="$1" user="$2" config="$HOME/.config/herdr-core/config.toml" run="${XDG_RUNTIME_DIR:-}" socket="" pid exe own
  [ -n "$run" ] || [ ! -d "/run/user/$(id -u)" ] || run="/run/user/$(id -u)"
  # a top-level `socket = "<path>"` in hc's config, as hc reads it: from a regular file only, never a FIFO
  [ ! -f "$config" ] || socket="$(sed -n '/^[[:space:]]*\[/q; s/^[[:space:]]*socket[[:space:]]*=[[:space:]]*"\([^"]*\)"[[:space:]]*$/\1/p' "$config" | head -n 1)"
  if [ -z "$socket" ]; then
    if [ -n "$run" ]; then socket="$run/herdr-core/ovis.sock"; else socket="$HOME/.local/state/herdr-core/ovis/ovis.sock"; fi
  fi
  if [ ! -S "$socket" ]; then
    echo "Ovis: no herdr-core server runs on the session it started for $user."
    return 0
  fi
  # the core's own pid at the top level of `server status --json`, past the objects nested in it (its holders')
  pid="$("$hc" server status --json 2>/dev/null | tr -d '\n' | sed -e 's/^[[:space:]]*{//' -e 's/}[[:space:]]*$//' -e ':a' -e 's/{[^{}]*}//g' -e 'ta' \
    | grep -o '"pid":[[:space:]]*[0-9][0-9]*' | head -n 1 | grep -o '[0-9]*$')"
  exe="$([ -z "$pid" ] || readlink "/proc/$pid/exe" 2>/dev/null)"
  own="$(readlink -f -- "$hc")"
  case "$exe" in
    "$own" | "$own (deleted)")
      "$hc" server stop >/dev/null 2>&1 \
        && echo "Ovis: the herdr-core server it started for $user is stopped." \
        || echo "Ovis: could not stop the herdr-core server it started for $user."
      ;;
    '') echo "Ovis: the herdr-core server on the session it started for $user is left running: which program runs it could not be read." ;;
    *) echo "Ovis: the herdr-core server on the session it started for $user runs from $exe, not from this app's copy, so it is left running." ;;
  esac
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
  ${runtime:+XDG_RUNTIME_DIR="$runtime"} HC_SESSION=ovis /bin/bash -c "$(declare -f own_core_stop); own_core_stop \"\$@\"" own_core_stop "$hc" "$user" \
  || echo "Ovis: could not check the herdr-core server it started for $user."
exit 0
