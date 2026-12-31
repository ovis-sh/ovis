#!/bin/bash
# Installs what `build.ts dist` left in dist/ and tries it as its user does (e2e.ts): somebody new sets Ovis up and takes it
# off again, somebody with the app of 0.5 goes on in this one, which that has fetched itself, and this one takes a newer one of
# itself. Only for a machine that is made for it (desktop-check.yml), and for a build that looks for updates (OVIS_UPDATE_FEED).
#
#   usage: trial.sh <x64|arm64>
set -euo pipefail
cpu=${1:?usage: trial.sh <x64|arm64>}
cd "$(dirname "$0")/.."
# the last release with an Ovis inside the app
former=https://github.com/ovis-sh/ovis/releases/download/v0.5.19
temp=$(mktemp -d)
tries() { bun scripts/e2e.ts "$@"; }
fetch() { curl -fsSL --retry 3 -o "$2" "$former/$1"; }
case "$(uname -s)" in
Linux)
  sudo apt-get update -qq
  # an AppImage mounts itself, as on a desktop: that of 0.5 by the older one of the two
  sudo apt-get install -y -qq xvfb fuse3 libfuse2t64 "./dist/Ovis-linux-$cpu.deb"
  # the systemd of this user, which a sign-in at a desktop has
  sudo loginctl enable-linger "$USER"
  XDG_RUNTIME_DIR="/run/user/$(id -u)"
  export XDG_RUNTIME_DIR DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
  tries first /opt/Ovis/ovis
  sudo apt-get remove -y -qq ovis-desktop
  tries gone
  fetch "Ovis-linux-$cpu.AppImage" "$temp/Ovis.AppImage"
  chmod +x "$temp/Ovis.AppImage"
  # the app that another one starts goes on without that one, and needs the screen for as long
  xvfb-run -a bun scripts/e2e.ts moves "$temp/Ovis.AppImage" "dist/Ovis-linux-$cpu.AppImage"
  xvfb-run -a bun scripts/e2e.ts updates "$temp/Ovis.AppImage" "dist/Ovis-linux-$cpu.AppImage"
  ;;
Darwin)
  ditto -x -k "dist/Ovis-mac-$cpu.zip" "$temp/app"
  # Apple's processors run no program whose signature its own bytes do not match, and GitHub's machines do not look
  codesign --verify --deep --strict "$temp/app/Ovis.app"
  tries first "$temp/app/Ovis.app/Contents/MacOS/Ovis"
  # as the app does from its menu
  "$HOME/.local/share/ovis/bin/ovis-server" setup remove
  tries gone
  fetch "Ovis-mac-$cpu.zip" "$temp/former.zip"
  ditto -x -k "$temp/former.zip" "$temp/former"
  # a Mac puts only what the same hand has signed in the place of an app, and a pull request's build is signed by none
  case "$(codesign -dv "$temp/app/Ovis.app" 2>&1)" in
  *"TeamIdentifier=not set"*)
    tries left "$temp/former/Ovis.app/Contents/MacOS/Ovis"
    tries takes "$temp/app/Ovis.app/Contents/MacOS/Ovis"
    ;;
  *)
    tries moves "$temp/former/Ovis.app/Contents/MacOS/Ovis" "dist/Ovis-mac-$cpu.zip"
    tries updates "$temp/former/Ovis.app/Contents/MacOS/Ovis" "dist/Ovis-mac-$cpu.zip"
    ;;
  esac
  ;;
*)
  home="$(cygpath "$LOCALAPPDATA")/Programs/ovis-desktop"
  app="$(cygpath -w "$home/Ovis.exe")"
  # `//S` arrives as /S: Git's bash would make a path of that
  ./dist/Ovis-win-x64.exe //S
  tries first "$app"
  "$home/Uninstall Ovis.exe" //S
  tries gone
  fetch Ovis-win-x64.exe "$temp/former.exe"
  "$temp/former.exe" //S
  tries moves "$app" dist/Ovis-win-x64.exe
  tries updates "$app" dist/Ovis-win-x64.exe
  ;;
esac
