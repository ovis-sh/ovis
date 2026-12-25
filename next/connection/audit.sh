#!/bin/sh
# Fails where a fault that the Go vulnerability database knows is in reach of what is built in, on any system: some of it is
# built in on one alone.
set -e
cd "$(dirname "$0")"
go mod download github.com/tailscale/tailcat
tags=$(cat "$(go list -m -f '{{.Dir}}' github.com/tailscale/tailcat)/build-tags.txt")
tools=$(mktemp -d); trap 'rm -rf "$tools"' EXIT
GOBIN=$tools go install golang.org/x/vuln/cmd/govulncheck@v1.11.0
for system in linux darwin android ios; do
  case $system in linux | darwin) what=./cmd/ovis-tunnel ;; *) what=./phone ;; esac
  echo "$system: $what"
  GOOS=$system GOARCH=arm64 "$tools/govulncheck" -test=false -tags "$tags" $what
done
