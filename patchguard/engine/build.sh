#!/bin/bash
# Builds Patchguard's engine (macOS, Apple silicon): the VM's first program (a static Linux binary), its ramdisk, and the
# engine itself, signed with the virtualization entitlement. The guest kernel is built separately: see kernel/Dockerfile.
set -euo pipefail
cd "$(dirname "$0")"

# The tool list, from Patchbay's (patchguard/recipes.js), so the two never differ.
node -e "const R = require('../recipes'); require('fs').writeFileSync('vm/recipes.json', JSON.stringify(R.map(r => ({ id: r.id, always: !!r.always, bins: r.bins || [], read: r.read || [], write: r.write || [], domains: r.domains || [], ports: r.ports || [], sockets: r.sockets || [] })), null, 1) + '\\n')"

cargo build --release -p pg-init --target aarch64-unknown-linux-musl
cargo build --release -p pg-vm
codesign --force --sign - --entitlements vm/entitlements.plist target/release/pg-vm

# The ramdisk: the first program as /init, and the folders it mounts things on.
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p "$root"/{proc,sys,dev}
install -m 755 target/aarch64-unknown-linux-musl/release/pg-init "$root/init"
# The file guard, built with the kernel (kernel/Dockerfile): it must match it.
install -m 644 kernel/out/guard.bpf.o "$root/guard.bpf.o"
(cd "$root" && find . | cpio -o -H newc 2>/dev/null) > target/initrd.cpio

echo "built: target/release/pg-vm, target/initrd.cpio"
