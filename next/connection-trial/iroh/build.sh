#!/bin/sh
# Builds lib/libovis_iroh.a for static x86-64 Linux programs in a throwaway container. Needs Docker.
set -e
cd "$(dirname "$0")"
docker run --rm -v "$PWD:/src" -v ovis-trial-cargo:/usr/local/cargo/registry -v ovis-trial-target:/target \
  -e CARGO_TARGET_DIR=/target -e OWNER="$(id -u):$(id -g)" -w /src rust:1-bookworm sh -ec '
  apt-get update -qq; apt-get install -y -qq --no-install-recommends musl-tools > /dev/null 2>&1
  t=x86_64-unknown-linux-musl; rustup -q target add $t
  cargo build -q --release --target $t
  mkdir -p lib; cp "/target/$t/release/libovis_iroh.a" lib/
  chown -R "$OWNER" lib Cargo.lock'
