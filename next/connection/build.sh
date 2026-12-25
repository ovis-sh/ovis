#!/bin/sh
# Builds the PC's program as a release has it: small and static, for GOOS and GOARCH, here or for another system.
# Usage: build.sh OUT
set -e
out=$(realpath -m "$1")
cd "$(dirname "$0")"
go mod download github.com/tailscale/tailcat
tags=$(cat "$(go list -m -f '{{.Dir}}' github.com/tailscale/tailcat)/build-tags.txt")
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -tags "$tags" -o "$out" ./cmd/ovis-tunnel
