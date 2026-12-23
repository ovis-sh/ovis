#!/bin/sh
# Builds the two programs small and static, as they would ship. Usage: build.sh OUTDIR [iroh]
# With "iroh" they know both ways, which needs Docker (a C compiler for static programs) and iroh/build.sh run before.
set -e
cd "$(dirname "$0")"
mkdir -p "$1"; out=$(cd "$1" && pwd)
go mod download github.com/tailscale/tailcat
tags=$(tr -d '\n' < "$(go list -m -f '{{.Dir}}' github.com/tailscale/tailcat)/build-tags.txt")
if [ "$2" != iroh ]; then
  CGO_ENABLED=0 exec go build -trimpath -ldflags="-s -w" -tags "$tags" -o "$out/" ./cmd/...
fi
docker build -q -t ovis-trial-musl - > /dev/null <<'D'
FROM alpine:3.22
RUN apk add -q gcc musl-dev
D
docker run --rm -u "$(id -u):$(id -g)" -v "$PWD:/src" -w /src -v "$out:/out" -v "$(go env GOROOT):/usr/local/go:ro" \
  -v "$(go env GOMODCACHE):/mod" -v "$(go env GOCACHE):/cache" -e GOMODCACHE=/mod -e GOCACHE=/cache -e GOFLAGS=-buildvcs=false \
  -e CGO_ENABLED=1 ovis-trial-musl /usr/local/go/bin/go build -trimpath \
  -ldflags="-s -w -linkmode external -extldflags -static" -tags "iroh,$tags" -o /out/ ./cmd/...
