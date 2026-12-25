#!/bin/sh
# Fails where a fault that the Go vulnerability database knows is in reach of what is built in.
set -e
cd "$(dirname "$0")"
go mod download github.com/tailscale/tailcat
tags=$(cat "$(go list -m -f '{{.Dir}}' github.com/tailscale/tailcat)/build-tags.txt")
go run golang.org/x/vuln/cmd/govulncheck@v1.11.0 -test=false -tags "$tags" ./cmd/ovis-tunnel ./phone
