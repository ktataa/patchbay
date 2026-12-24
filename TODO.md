# To do

## Patchguard, the VM engine

- **Linux (KVM).** The same engine on Linux, from the same profiles: needs a Linux machine with KVM to build and test it (an Apple silicon Mac can't run KVM).
- **A claude.ai connector chosen on its own.** Connectors live in the account, not in a file the VM gets, so "Only the ones I choose" refuses them today. Find how Claude Code can load one connector and not the others.
- **Tools the base image doesn't have** (Go, Rust, gcloud, Vercel). Either a larger image, or tools installed once into a layer kept on the Mac and added to the VM when ticked.
- **The kernel and base image from GitHub releases**, checked against their checksums, so setting up needs no Docker. The workflow in `.github/workflows/patchguard-engine.yml` already builds them.
- **iCloud Drive.** Apple's file sharing refuses it as a shared folder.
- **Keep a ticked tool's package cache between runs**, in the profile's private folder, so installs don't download again when the Mac's cache is too big to copy in (over 16 MB). Never the Mac's own cache: the agent could plant code there that the Mac runs.
- **HTTPS to a chosen site on a shared server.** The proxy checks the site named in CONNECT; inside the encrypted connection, a request can name another site on the same server (a CDN that doesn't refuse it). Closing that needs the proxy to decrypt HTTPS.
- **Screenshots of Patchguard in the README**, made with demo data only (no real sessions, projects or names).

## Patchguard, the native sandbox (fallback)

- **Hide your AWS keys from the agent.** sandbox-runtime can replace a secret with a placeholder and put the real value back on its way to the allowed site (`credentials` with `mode: "mask"`). It needs the sandbox to decrypt HTTPS (`tlsTerminate`). Not tested yet.
- **Start the agent and the block log together**, rather than waiting a fixed second for macOS's sandbox log.

## Both

- **Switches for subagents.** Let a profile choose which helpers the agent may start (Explore, Plan, a plugin's agents). Claude Code reports the list at start (`agents` in the inventory); find how to turn one off first.
