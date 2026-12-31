#!/bin/bash
# Installs what `build.ts dist` left in dist/ and tries it as its user does (e2e.ts): somebody new sets Ovis up and takes it
# off again, and somebody with the app of 0.5 goes on in this one. Only for a machine that is made for it (desktop-check.yml).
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
  sudo apt-get install -y -qq xvfb "./dist/Ovis-linux-$cpu.deb"
  # the systemd of this user, which a sign-in at a desktop has
  sudo loginctl enable-linger "$USER"
  XDG_RUNTIME_DIR="/run/user/$(id -u)"
  export XDG_RUNTIME_DIR DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
  tries first /opt/Ovis/ovis
  sudo apt-get remove -y -qq ovis-desktop
  tries gone
  fetch "Ovis-linux-$cpu.deb" "$temp/former.deb"
  dpkg-deb -x "$temp/former.deb" "$temp/former"
  tries left "$temp/former/opt/Ovis/ovis"
  chmod +x "dist/Ovis-linux-$cpu.AppImage"
  APPIMAGE_EXTRACT_AND_RUN=1 tries takes "$PWD/dist/Ovis-linux-$cpu.AppImage"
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
  tries left "$temp/former/Ovis.app/Contents/MacOS/Ovis"
  tries takes "$temp/app/Ovis.app/Contents/MacOS/Ovis"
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
  tries left "$app"
  # as the updater of the former app starts it
  ./dist/Ovis-win-x64.exe --updated //S
  tries takes "$app"
  ;;
esac
