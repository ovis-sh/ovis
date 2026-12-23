#!/bin/sh
# Builds the two programs small and static, as they would ship. Usage: build.sh OUTDIR
set -e
cd "$(dirname "$0")"
go mod download github.com/tailscale/tailcat
tags=$(tr -d '\n' < "$(go list -m -f '{{.Dir}}' github.com/tailscale/tailcat)/build-tags.txt")
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -tags "$tags" -o "$1/" ./cmd/...
