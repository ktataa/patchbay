#!/bin/bash
# Sets Patchguard's VM engine up on a Mac with Apple silicon. By default it downloads this version's ready-made files (the
# VM's kernel and base image, the engine, signed: about 330 MB) and checks every one against the sums in release.txt, which
# comes with the code: what doesn't match is never installed. --build builds them from source instead (Rust and Docker);
# --rebuild builds the kernel and base image again too.
#   patchguard/engine/setup.sh [--build | --rebuild]
set -euo pipefail
cd "$(dirname "$0")"
mode=download
case "${1:-}" in --build) mode=build ;; --rebuild) mode=rebuild ;; "") ;; *) echo "usage: setup.sh [--build | --rebuild]" >&2; exit 2 ;; esac
say() { printf '\n%s\n' "$*"; }
need() { printf 'patchguard: %s\n' "$*" >&2; exit 1; }
# The files the engine runs on (patchguard/cli.js checks the same list).
FILES=(target/release/pg-vm target/initrd.cpio kernel/out/Image image/out/rootfs.squashfs image/out/bins.txt)
sum() { shasum -a 256 "$1" | cut -d' ' -f1; }

[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || need "the VM engine needs a Mac with Apple silicon."
major=$(sw_vers -productVersion | cut -d. -f1)
[ "$major" -ge 13 ] || need "the VM engine needs macOS 13 or later (this Mac has $(sw_vers -productVersion))."
command -v node >/dev/null || need "Node.js isn't installed (Patchbay and the tool list need it)."

if [ $mode = download ]; then
  [ -f release.txt ] || need "this version has no ready-made files yet: build them with $0 --build (needs Rust and Docker)."
  want() { awk -v f="$1" '$1 == "file" && $3 == f { print $2 }' release.txt; }
  installed=true
  for f in "${FILES[@]}"; do [ -f "$f" ] && [ "$(sum "$f")" = "$(want "$f")" ] || { installed=false; break; }; done
  if ! $installed; then
    # PATCHGUARD_ENGINE_URL: the same file from elsewhere (a mirror); it is checked all the same.
    url=${PATCHGUARD_ENGINE_URL:-$(awk '$1 == "url" { print $2 }' release.txt)}
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    say "Downloading the engine's ready-made files (about 330 MB)…"
    curl -fL --retry 3 -# -o "$tmp/engine.tar" "$url" || need "couldn't download $url."
    [ "$(sum "$tmp/engine.tar")" = "$(awk '$1 == "sha256" { print $2 }' release.txt)" ] || need "the download doesn't match this version's sum: nothing was installed."
    # Exactly these files, nothing else and nowhere else; each checked again once out.
    [ "$(tar -tf "$tmp/engine.tar" | sort)" = "$(printf '%s\n' "${FILES[@]}" | sort)" ] || need "the download holds other files than the engine's: nothing was installed."
    mkdir "$tmp/x" && tar -xf "$tmp/engine.tar" -C "$tmp/x"
    for f in "${FILES[@]}"; do [ -f "$tmp/x/$f" ] && [ ! -L "$tmp/x/$f" ] && [ "$(sum "$tmp/x/$f")" = "$(want "$f")" ] || need "$f doesn't match this version's sum: nothing was installed."; done
    for f in "${FILES[@]}"; do mkdir -p "$(dirname "$f")" && mv -f "$tmp/x/$f" "$f"; done
    chmod 755 target/release/pg-vm
  fi
  # Which version these files are, for patchguard to tell when the code moves on without them.
  awk '$1 == "sha256" { print "release " $2 }' release.txt > target/installed
else
  command -v cargo >/dev/null || need "Rust isn't installed: see https://rustup.rs, then run this again."
  rustup target list --installed 2>/dev/null | grep -qx aarch64-unknown-linux-musl || { say "Adding Rust's Linux target (for the VM's first program)…"; rustup target add aarch64-unknown-linux-musl; }
  rebuild=false; [ $mode = rebuild ] && rebuild=true
  if $rebuild || [ ! -f kernel/out/Image ] || [ ! -f kernel/out/guard.bpf.o ] || [ ! -f image/out/rootfs.squashfs ] || [ ! -f image/out/bins.txt ]; then
    command -v docker >/dev/null || need "Docker isn't installed: it builds the VM's kernel and base image, once (https://docs.docker.com/desktop/)."
    docker info >/dev/null 2>&1 || need "Docker isn't running: start Docker Desktop, then run this again. It is only needed for this step."
    if $rebuild || [ ! -f kernel/out/Image ] || [ ! -f kernel/out/guard.bpf.o ]; then say "Building the VM's Linux kernel (a few minutes)…"; docker build --output kernel/out kernel; fi
    if $rebuild || [ ! -f image/out/rootfs.squashfs ] || [ ! -f image/out/bins.txt ]; then say "Building the VM's base image (a few minutes)…"; docker build --output image/out image; fi
  fi
  say "Building the engine…"
  ./build.sh
  echo "source" > target/installed
fi

say "Done. From a project folder: patchguard claude --profile <name>"
echo "Check everything works (about two minutes, needs the internet): $(pwd)/tests/e2e.sh"
