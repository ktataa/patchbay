#!/bin/bash
# Sets Patchguard's VM engine up on a Mac with Apple silicon: the guest's kernel and base image (built in Docker), then
# the engine and the VM's first program (Rust). What is already built is kept; --rebuild builds everything again.
#   patchguard/engine/setup.sh [--rebuild]
set -euo pipefail
cd "$(dirname "$0")"
rebuild=false; [ "${1:-}" = "--rebuild" ] && rebuild=true
say() { printf '\n%s\n' "$*"; }
need() { printf 'patchguard: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || need "the VM engine needs a Mac with Apple silicon."
major=$(sw_vers -productVersion | cut -d. -f1)
[ "$major" -ge 13 ] || need "the VM engine needs macOS 13 or later (this Mac has $(sw_vers -productVersion))."
command -v cargo >/dev/null || need "Rust isn't installed: see https://rustup.rs, then run this again."
rustup target list --installed 2>/dev/null | grep -qx aarch64-unknown-linux-musl || { say "Adding Rust's Linux target (for the VM's first program)…"; rustup target add aarch64-unknown-linux-musl; }
command -v node >/dev/null || need "Node.js isn't installed (Patchbay and the tool list need it)."

if $rebuild || [ ! -f kernel/out/Image ] || [ ! -f kernel/out/guard.bpf.o ] || [ ! -f image/out/rootfs.squashfs ] || [ ! -f image/out/bins.txt ]; then
  command -v docker >/dev/null || need "Docker isn't installed: it builds the VM's kernel and base image, once (https://docs.docker.com/desktop/)."
  docker info >/dev/null 2>&1 || need "Docker isn't running: start Docker Desktop, then run this again. It is only needed for this step."
  if $rebuild || [ ! -f kernel/out/Image ] || [ ! -f kernel/out/guard.bpf.o ]; then say "Building the VM's Linux kernel (a few minutes)…"; docker build --output kernel/out kernel; fi
  if $rebuild || [ ! -f image/out/rootfs.squashfs ] || [ ! -f image/out/bins.txt ]; then say "Building the VM's base image (a few minutes)…"; docker build --output image/out image; fi
fi

say "Building the engine…"
./build.sh

say "Done. From a project folder: patchguard claude --profile <name>"
echo "Check everything works (about two minutes, needs the internet): $(pwd)/tests/e2e.sh"
