#!/bin/sh
# Builds the Android test app. Needs Go, gomobile (go install tool), ANDROID_HOME, ANDROID_NDK_HOME, JAVA_HOME and Gradle 8.14.
# The page size is what Google Play asks of new apps. The app ends up in app/build/outputs/apk/release.
set -e
cd "$(dirname "$0")"
go mod download github.com/tailscale/tailcat
tags=$(tr -d '\n' < "$(go list -m -f '{{.Dir}}' github.com/tailscale/tailcat)/build-tags.txt")
mkdir -p app/libs
(cd .. && gomobile bind -target=android/arm64,android/amd64 -androidapi 26 -javapkg sh.ovis.trial -trimpath \
  -ldflags="-s -w -extldflags=-Wl,-z,max-page-size=16384" -tags "$tags" -o android/app/libs/phone.aar ./phone)
"${GRADLE:-gradle}" --no-daemon -q :app:assembleRelease
