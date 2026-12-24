# Patchguard

Patchguard runs an AI coding agent locked to what you chose: the folders it may touch, the sites it may reach, the servers on your Mac, the command-line tools it may run, and what it gets from Claude Code (MCP servers, skills, plugins). You compose those choices as a **profile** in Patchbay, then run the agent from a project's folder:

```bash
patchguard claude --profile docs-only
```

It reads the profile once, at launch, and works without Patchbay running. It's part of [Patchbay](../README.md#patchguard-run-an-agent-in-a-sandbox); that section lists every guarantee and limit in detail.

## Setup

On a Mac with Apple silicon and macOS 13 or later, with Node 20 or later:

```bash
cd patchguard && npm install && npm link    # the patchguard command
engine/setup.sh                             # the VM engine: downloads this version's ready-made files (about 330 MB) and checks them
engine/tests/e2e.sh                         # optional: boots real VMs and checks every guarantee (about two minutes)
```

`setup.sh` checks the download and every file in it against the sums in `engine/release.txt`, which comes with the code, and installs nothing that doesn't match. After you update the code, run it again: `patchguard` refuses engine files from another version and says so. `engine/setup.sh --build` builds everything from source instead (Rust and Docker).

## Commands

```bash
patchguard <command> [args...] --profile <name>   # run a command inside a profile: claude, or another, such as bash
patchguard list                                    # your profiles
patchguard show <name>                             # what a profile opens, with the exact sandbox settings
```

`patchguard bash --profile docs-only` opens a guarded shell. Your own `claude` flags pass through. Codex and OpenCode aren't in the VM's base image: they run with the native sandbox for now (`PATCHGUARD_ENGINE=native`).

## How it works

**The VM engine** (the default on Apple silicon). The agent runs in its own small Linux virtual machine, started in under half a second through Apple's Virtualization framework. Nothing of your Mac exists there but what the profile shares:

- **Folders** are shared at the same path as on your Mac, read only unless the profile says otherwise. With **All folders**, your home folder is read only and what the agent writes outside the project stays in the VM.
- **Files you keep out** are guarded by the VM's kernel by what they are, not by their name, under every spelling and every hard link.
- **The network** is the engine's proxy only: the VM has no network device. The proxy applies the profile's sites and refuses your Mac's own servers unless you open them.
- **Unticked tools** are masked, and the system calls exploits go through are refused.
- **Claude Code** in the VM is the same version as your Mac's, as its Linux build. The first time a version is used, `patchguard` downloads it from Anthropic's releases (about 130 MB) and checks it against the checksum in their manifest. It then keeps it in `~/.patchguard/claude-code`, read only in the VM, with Claude Code's own updates off: when your Mac's Claude Code updates, the VM follows at the next launch.
- **Its sessions** stay in a private `~/.claude` per profile, which Patchbay shows. Its sign-in is copied from your keychain, refreshed when your Mac renews it, and erased when the profile's last run ends.

Until the engine is set up, `patchguard` refuses to start and says what is missing. It never falls back to the native sandbox on its own.

**The native sandbox** (`PATCHGUARD_ENGINE=native`). The agent runs on your Mac with your Mac's own tools, inside macOS's sandbox (Seatbelt), through Anthropic's [sandbox-runtime](https://github.com/anthropic-experimental/sandbox-runtime). Its walls are weaker: with **All folders**, the agent can change your home folder, except the places that would let it run code outside the sandbox later (shell startup files, the programs on your `PATH`, Claude Code's settings, `~/.ssh`…).

**What got blocked.** Each run logs what it was refused. Patchbay shows the count in the session's header and, for each block, the change that would open it.

## Profiles

Profiles are JSON files in `~/.patchguard/profiles`, readable by you only. Patchbay writes them; you can write them by hand too. A setting Patchguard doesn't know stops the run instead of opening anything. A blank profile, which opens what Claude Code has out of the box:

```json
{
  "name": "example",
  "folderAccess": "all", "project": "write", "folders": [], "keepOut": [], "secrets": [],
  "internetAccess": "all", "internet": [],
  "localAccess": "all", "localPorts": [],
  "cliAccess": "all", "cli": [], "commands": [],
  "claude": { "extras": "all", "mcp": [], "skills": [], "plugins": [], "builtinSkills": true, "toolsOff": [], "hooks": false }
}
```

| Setting | Values |
|---|---|
| `folderAccess` | `all` (your home folder), `project` (only the folder you run in), `chosen` (the project and `folders`) |
| `project` | `write` or `read` |
| `folders` | `{ "path": "~/notes", "write": false }`: read only unless `write` is `true` |
| `keepOut` | `{ "path": "~/proj/.secrets", "mode": "hide" }`, or `"mode": "read"` for read only |
| `secrets` | `env` (.env files), `keys` (private keys), `ssh`, `aws`, `cloud` (Google Cloud, Kubernetes, Docker logins), `gnupg` |
| `internetAccess`, `internet` | `all`, or `chosen` with a list of sites (`pypi.org`, `*.github.com`) |
| `localAccess`, `localPorts` | `all`, or `chosen` with a list of ports on your Mac |
| `cliAccess`, `cli` | `all`, or `chosen` with a list of tools: `aws`, `gcloud`, `vercel`, `github`, `gh`, `npm`, `pnpm`, `yarn`, `bun`, `python`, `uv`, `cargo`, `go`, `docker`, `kubectl`, `terraform`, `postgres`, `redis`, `curl`, `ssh`, `shell`. git and Node.js always run. |
| `commands` | your own commands by name: `{ "name": "make", "on": true }` |
| `claude` | `extras`: `all`, or `chosen` with the `mcp` servers, `skills` and `plugins` you picked |

## Where things live

Everything Patchguard keeps is in `~/.patchguard` (or `PATCHGUARD_HOME`), which the agent never sees:

- `profiles/`: your profiles.
- `logs/`: what each run was refused.
- `state/<profile>/claude/`: the VM's private Claude Code folder, its sessions included.
- `claude-code/<version>/`: the Linux builds of Claude Code the VM runs.
- `cache/`: Claude Code's list of MCP servers, skills and plugins, per folder (native sandbox).

## Environment variables

| Variable | What it does |
|---|---|
| `PATCHGUARD_HOME` | Where Patchguard keeps its files, instead of `~/.patchguard`. |
| `PATCHGUARD_ENGINE=native` | Use the native sandbox instead of the VM engine. |
| `PATCHGUARD_ENGINE_URL` | Another place for `setup.sh` to download the engine's files from (a mirror); they are checked all the same. |
| `CLAUDE_CONFIG_DIR` | Claude Code's own setting, honoured: its folder is protected like `~/.claude`. |

For development: `PG_ENGINE_DIR` (the engine's files elsewhere), `PG_VM` (another engine build for `tests/e2e.sh`), `PG_DEBUG` (the proxy's log), `PG_CMDLINE` (the VM kernel's command line).

## This folder

| Path | What it is |
|---|---|
| `cli.js` | The `patchguard` command: loads the profile, starts the VM engine or the native sandbox. |
| `profile.js` | Profiles: checking them, and turning one into the native sandbox's rules. |
| `recipes.js` | The command-line tools a profile can tick, with what each needs. |
| `claude-code.js` | Gets the Linux build of your Mac's Claude Code version for the VM. |
| `security.zsh` | The native sandbox's stand-in for `/usr/bin/security`: only the keychain items the profile opens. |
| `engine/vm/` | The engine (Rust, macOS): plans the VM from the profile, starts it, runs its proxy. |
| `engine/init/` | The VM's first program (Rust, static Linux binary): mounts, the file guard, the system-call filter. |
| `engine/common/` | What the two share. |
| `engine/kernel/` | The VM's Linux kernel, its configuration, and the file guard (`guard.bpf.c`), built in Docker. |
| `engine/image/` | The VM's base image (Debian and the tools a profile can tick), built in Docker. |
| `engine/tests/e2e.sh` | Boots real VMs and checks each guarantee from inside. |

## Development

```bash
npm test                                   # from the repository's root: Patchbay's and Patchguard's self-checks
cd engine && cargo test -p pg-vm           # the engine's unit tests
engine/setup.sh --build                    # build from source: the engine (Rust); the kernel and image once (Docker)
engine/setup.sh --rebuild                  # the same, with the kernel and base image built again
engine/tests/e2e.sh                        # every guarantee, from inside real VMs
```

Building from source needs Rust with the `aarch64-unknown-linux-musl` target (`setup.sh` adds it) and Docker, for the kernel and base image only.

**Releasing the engine's ready-made files:**

```bash
engine/release.sh <tag> --rebuild         # builds everything, writes dist/patchguard-engine-<tag>.tar and release.txt
```

It prints the rest: commit `release.txt`, tag that commit, push the tag, and upload the archive to the GitHub release of that tag. `setup.sh` then downloads it for everyone on that version.

## License

MIT, as the rest of [Patchbay](../LICENSE).
