#!/bin/sh
# Builds the phone's half into ios/Phone.xcframework, after which Xcode opens and builds ConnectionTrial.xcodeproj.
# Needs a Mac with Go and Xcode.
set -e
cd "$(dirname "$0")/.."
go mod download github.com/tailscale/tailcat
tags=$(tr -d '\n' < "$(go list -m -f '{{.Dir}}' github.com/tailscale/tailcat)/build-tags.txt")
go build -o ios/tools/ golang.org/x/mobile/cmd/gomobile golang.org/x/mobile/cmd/gobind
PATH="$PWD/ios/tools:$PATH" gomobile bind -target=ios,iossimulator/arm64 -iosversion 17 -trimpath \
  -ldflags="-s -w" -tags "$tags" -o ios/Phone.xcframework ./phone
