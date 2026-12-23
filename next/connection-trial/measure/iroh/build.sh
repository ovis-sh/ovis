#!/bin/sh
# Static Linux program, built in a throwaway container: build.sh OUTDIR
here=$(cd "$(dirname "$0")" && pwd); mkdir -p "$1"
docker run --rm -v "$here:/src:ro" -v "$(cd "$1" && pwd):/out" rust:1-bookworm sh -c '
  apt-get update -qq && apt-get install -y -qq musl-tools >/dev/null && rustup target add x86_64-unknown-linux-musl 2>/dev/null
  cp -r /src /build && cd /build && cargo build -q --release --target x86_64-unknown-linux-musl &&
  cp target/x86_64-unknown-linux-musl/release/iroh-resumes Cargo.lock /out/'
