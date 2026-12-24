# Patchbay

See what your Claude Code, Codex and OpenCode agents are doing, live: every session, the helpers (subagents) it started, the tools and commands each one is running, and what it is waiting for. Replay any prompt you sent as an animation, and find the work your agents keep redoing from one session to the next.

Patchbay has no npm dependencies. It reads local Claude Code and Codex transcripts and uses the OpenCode CLI to read sessions from the local service. It never stops or changes an agent's work, and nothing leaves your machine. Beyond reading, it does three things, each only when you click: bring forward a Claude Code terminal on macOS, save the [Patchguard](#patchguard-run-an-agent-in-a-sandbox) profiles you compose, and ask Claude Code for its list of tools, MCP servers, skills and plugins.

![A lead agent hands work to three helpers, one of which starts its own helper; their tools, shell commands and a background test suite light up as they run](docs/media/videos/02-live-team.gif)

<sub>All screenshots and recordings use made-up demo projects. Full-quality MP4s are in [`docs/media/videos`](docs/media/videos).</sub>

## Quick start

You need [Node.js](https://nodejs.org) 20 or later, and Claude Code, Codex or OpenCode sessions on the same computer.

```bash
git clone https://github.com/ktataa/patchbay.git
cd patchbay
npm start
```

Open <http://localhost:4317>. There is nothing to install and no build step.

**OpenCode V2:** Have `opencode` on your `PATH` and open OpenCode as usual. `opencode service status` should show a local `http://127.0.0.1:…` address. Patchbay checks for the service every 15 seconds while disconnected. The CLI handles authentication. No plugin or credentials in Patchbay are needed.

Or run it straight from GitHub, without cloning:

```bash
npx github:ktataa/patchbay
```

## What you see

**Sessions, by project.** The sidebar lists the sessions on this computer from the last 24 hours, grouped by project folder. A light shows each one's state: amber working, teal finished, violet needs you (a question, a plan to approve, or a permission prompt in its terminal), grey stopped or went quiet. Sessions waiting for you are pinned on top, and the tab title counts them, for example *(2) Patchbay*, so a tab in the background still tells you.

**One session as a graph.** Pick a session to see it left to right: your prompt, the lead agent, and the helpers it started (and theirs), each connection labelled with the task it handed over. Every card says, in plain words, what that agent is doing right now, how long it has been at it, and its last few actions.

**Tools and processes.** Under each agent hang the tools it used in its current turn, one node per kind: Terminal, Read files, Edit files, Search code, Web, To-do list, one per MCP server and one per skill. MCP nodes show how long their calls usually take, from the call to its answer. claude.ai connectors, which transcripts name by an id, are named after their tools (Zoho, Firecrawl…). A call in flight lights its line; the result flashes back green, or red if it failed. Background commands, watchers and shell commands that run 5 seconds or more get their own node beside the agent, with a line that reads *waiting for it* while the agent waits.

**Live state, and a way back to the terminal.** Claude Code keeps its own list of running sessions, and Patchbay reads it every 2 seconds. A session stuck at a permission prompt shows as *needs you*, with the step it wants to take. Wherever you are, a violet **2 need you** button in the header takes you to them one after the other, the longest wait first; hover it to see how long each has waited, from the time Claude Code recorded the change. On a card, a call that is running shows how long it has run, counted from the moment Claude Code started it, so the wait for your OK is not in it. A call held at your prompt has a hollow violet dot instead. Older Claude Code versions don't record when a call starts: then no time is shown. A session whose Claude Code was closed mid-work says so, instead of looking busy forever. While a session runs, **Go to its terminal** (in the header, or on any of its agents) brings that terminal forward. On macOS, this opens the exact tab in Terminal and iTerm2, and the right window in VS Code, Cursor and Windsurf.

**Every prompt is a run.** The bar at the bottom lists one run per prompt you sent. Pick one to replay it: play, pause, scrub, speed from 1× to 256×. Helpers, tools and processes appear when they started and light up at every call. **Live** brings you back to now.

**Lanes above the scrubber.** A replayed run shows its length and tokens, the context of the response at the moment you are watching, and two rows aligned with the scrubber:
- **Activity:** what the lead agent had open at each moment, from its timestamps: a tool call (from the call to its answer), a helper at work, a question waiting for your answer.
- **Events:** the moments a dev looks for: ◆ compaction, ✕ blocked or refused call, ● you stepped in, ↻ network retry, ⚙ slow or failed hook, ◌ cache miss, ✦ skill loaded, ⚑ pull request, ✎ a file changed on disk, not by this agent.

A legend lists only what the run contains. Hover a marker for the details, click it to jump there. **Copy summary** puts the run in Markdown on your clipboard, for a PR or a ticket.

**The numbers of a session.** The **Session report** button in the header shows the cost Claude Code recorded for the session and the context of its last response. Click it, or press `R`, to open the report. It opens with a few plain sentences (what it cost and on which model, what was blocked, which server failed, how it compacted, how long its turns took). The details sit below, folded:
- **Cost and tokens:** with the cache misses Claude Code reported and their cause.
- **Context:** its first and largest size, and each compaction.
- **What loads at startup:** skills listed, tools defined, tools loaded on demand, MCP servers with instructions, memory files.
- **Time:** turns as Claude Code timed them, tool calls open, helpers at work, your answers, hooks.
- **Approvals:** who approved each call, and what auto mode blocked.
- **Skills, MCP servers (calls, failures, latency), hooks and helpers.**
- **Pull requests, and every run with its time and tokens.**

**The numbers of a run.** While you replay a run, the button becomes **Run report**: the same sections, for that run and the helpers it started. Switching runs keeps it open. A run has no cost: Claude Code records one for the whole session, when it closes.

Each agent card shows the context of its last response, and each step in the panel says who let it run (auto mode, a permission rule, you) and how long it took from the call to its answer.

![Replaying a run: helpers pop in as they were started, then jumping to a moment with the scrubber](docs/media/videos/04-replay.gif)

**Step details.** Click a card to see an agent's steps and conversation, a tool's calls, or how a process ended. Click a step for its command and output. Long commands and output are clipped with an ellipsis.

**OpenCode live and replay.** Live cards show the latest 16 messages plus the latest prompt, so they omit the session action count. Replay reads the full history, including helpers resumed across prompts.

![Opening an agent, one of its steps, its Terminal tool and a background command](docs/media/videos/03-details.gif)

**Patterns.** Press **Patterns** (or `P`) to scan your sessions of the last 60 days for work that keeps coming back:

- *Re-learning the project*: scans you keep asking for, files read again in session after session, and when project instructions (`CLAUDE.md`, also `AGENTS.md` for OpenCode) last changed.
- *What you keep correcting*: follow-ups that set the agent straight ("no…", "actually…", "instead…"), each with what the agent had just said.
- *Errors that keep coming back*: the same error in several sessions, with the fact the agents are missing.
- *Prompts you keep sending*: long requests typed again and again, worth turning into a skill or a slash command.
- *Your toolbox*: what your sessions cost per project, the costliest ones, the skills and MCP servers you use (with each server's failures and usual time), the listed skills and connected servers not used in these sessions, and the time your hooks take.

Every line is evidence: click it to open that session and replay the moment it happened. The matching is deliberately simple, so read each line before acting on it.

![Patterns: a project re-learned in three sessions, corrections, an error that keeps coming back, then a correction opened as a replay](docs/media/videos/05-patterns.gif)

**Keys:** `P` patterns, `R` session report, `↑` `↓` sessions, `[` `]` previous and next run, `Space` play or pause, `F` fit, `+` `-` zoom, `Esc` close or go back.

## Patchguard: run an agent in a sandbox

Patchguard lets you choose what an agent may touch, then run it locked to exactly that. Create a profile in Patchbay (**Patchguard** in the header, or <kbd>G</kbd>) in three steps: its name, what it may touch on the computer, and what it gets from Claude Code. Then run it from a project's folder:

```bash
patchguard claude --profile docs-only
```

On a Mac with Apple silicon, the agent runs in its own small Linux virtual machine, where nothing of your Mac exists but what the profile shares (the VM engine, below). Until the VM engine is set up, `patchguard` refuses to start and says what is missing; it never falls back on its own. `PATCHGUARD_ENGINE=native` asks for the operating system's own sandbox on the Mac instead, with weaker walls (the native sandbox, further down). It works with any command too: `patchguard bash --profile docs-only` opens a guarded shell.

**Setup, once**, on a Mac with Apple silicon and macOS 13 or later, with Node:

```bash
cd patchguard && npm install && npm link    # the patchguard command
engine/setup.sh                             # the VM engine: downloads this version's ready-made files (about 330 MB) and checks them
engine/tests/e2e.sh                         # optional: boots real VMs and checks every guarantee below (about two minutes)
```

`setup.sh` checks every file against the sums in `engine/release.txt`, which comes with the code, and installs nothing that doesn't match. After an update of the code, run it again: `patchguard` says so when the engine's files are from another version. `engine/setup.sh --build` builds them from source instead (Rust and Docker, a few minutes); `engine/release.sh <tag>` makes the ready-made files for a release, and says how to publish them.

**What a profile opens.** By default, what Claude Code has out of the box: every folder in your home, every site, every server on this computer, every program, and every MCP server, skill and plugin. Then you narrow what you want, each with **Only the ones I choose**:

- **Folders**: **Only this project** (the folder you run `patchguard` in, nothing else), or that project plus the folders you add: read only, unless you make one read and write. Any folder can be read and write when you choose it so (a tool's folder, `~/.local/bin`, your dotfiles), but Claude Code's own settings (`~/.claude`, `~/.claude.json`) and Patchguard's own folder, which decide the agent's rules. You pick them by clicking through your home folder (with shortcuts to your projects, Desktop, Documents and Downloads); Patchbay lists names only, never contents, and nothing outside your home.
- **Keep out**, even inside what's open: ready-made groups of secrets (`.env` files, private keys, `~/.ssh`, `~/.aws`, cloud logins, GPG keys), and any file or folder you pick, hidden or read only. What you keep out wins over a tool you tick that would need it, and Patchbay says so.
- **Sites** the agent may reach.
- **This computer**: servers running on your Mac (a dev server, a local database): all of them, or **Only the ports I choose**.
- **Command-line tools**: **All tools**, or **Only the ones I choose**: then a tool from the list (AWS CLI, npm, Docker…) runs only when ticked, and gets what it needs (its login, settings and sites); unticked, it can't run. Add your own commands by name, allowed or not. What Claude Code needs to work isn't in the list and always runs, with what it needs: git (with your git name and settings) and Node.js. Programs that aren't in the list always run (bash, ls, grep, perl, awk…): the list decides which tools and logins the agent has, while the walls are the folders and sites.
- **Claude Code**: **All of them** (every MCP server, skill and plugin it has, now and later), or **Only the ones I choose**: you add MCP servers, skills and plugins from a searchable list; a plugin brings its own skills and servers; anything you didn't add stays off, including what you install later. Built-in tools, built-in skills and hooks are under **More**.

Patchbay reads Claude Code's list with `claude -p /cost`, answered by Claude Code itself: no model call, no session saved. It asks only from an empty folder of its own, never in a project's (an agent may have written that folder, its git settings included, and Claude Code runs git where it starts): what a project adds, its MCP servers and skills, is read from its files. An MCP server that runs with `npx` or `uvx` from your home folder says which command-line tools it needs.

A saved profile opens on its summary: each part with its value ("Internet: Anthropic only", "Skills: 2 off"), and how to run it. **Edit** goes back through the steps.

**Claude Code knows it's guarded.** patchguard adds one note to its system prompt: a refusal comes from this sandbox, so it shouldn't try to get around it and should tell you what was refused. Your own `--append-system-prompt` still applies, after the note.

**What got blocked.** A session run with patchguard shows its profile in the header, with the number of things it was refused. Click it for the list, and for the changes that would open each one: one click puts the change into the profile, for you to review and save.

Profiles are JSON files in `~/.patchguard/profiles`, written for you only (mode 600); you can write them by hand. `patchguard list` lists them and `patchguard show <name>` prints what one opens, with the exact sandbox settings. [patchguard/README.md](patchguard/README.md) covers the profile format, where Patchguard keeps its files, its folder's layout, and how to build and release it.

### The VM engine (macOS, Apple silicon)

Starting and stopping the VM takes under half a second. What the VM engine guarantees, each checked from inside a VM by `tests/e2e.sh`:

- **The network**: the VM has no network device. Its only way out is the engine's proxy, which applies the profile's sites and refuses this computer in every spelling (`localhost`, `127.1`, IPv4 in IPv6, your network addresses, cloud metadata), names that lead there included. Your Mac's servers are at `host.patchguard.internal` when **This computer** opens them; a ticked tool's port (PostgreSQL's 5432) and the ports you open are at `localhost` too. Patchbay's port, never. A plain `http://` request reaches only the site that was checked: one request per connection, its `Host` set to that site.
- **Folders**: shared at the same path as on your Mac, read only where the profile says (enforced on the Mac's side). With **All folders**, your home folder is read only and what the agent writes outside the project stays in the VM, gone when it stops; Desktop, Documents and Downloads are shared on their own so macOS's privacy protection lets them through. Kept-out files and folders are covered by empty mounts. The secret files you tick (`.env` files, private keys) are refused by name, at any depth of what is shared and under any spelling your Mac's disk accepts; renaming or linking one is refused too, and one with another name on the disk (a hard link) is refused under that name as well (looked for in the shared folders, except your whole home folder with **All folders**). A secret already in the project's git history (its reflog included), or staged, stays readable through git, which is the agent's: `patchguard` says so when it starts (asking git with the repository's settings that would start a program turned off). What you keep read only can't be changed, and the folders on the way to it can't be renamed, so it can't be swapped for a copy without the lock. A file you keep out (hidden or read only, shared or not, and Patchguard's own files) that also has another name on the disk (a hard link) is guarded under every name it has in the shared folders. What can't be settled stops the run, which says which file or folder and why: a kept-out file with a name not found where the VM could reach it (your whole home folder is shared with **All folders**, too big to search), or a folder that can't be looked through (one that can't be listed, or more than 1,000,000 entries) while it could hide such a name. The VM's kernel guards each kept-out and read-only file and folder by what it is, not by its name: your Mac's disk ignores letter case and Unicode forms, so `.ENV` or `DOCS` is another name for the same file or folder, and it is refused too (opening, changing, renaming, deleting, linking, adding to a read-only folder). Nothing else in the project is locked: git and the project's files are the agent's to work with, as without the sandbox. When the run ends, `patchguard` checks on the Mac's side that what you keep read only wasn't replaced or changed. Patchguard's own folder (`~/.patchguard`: profiles, logs, sign-ins) is never shared, nor is the folder where runs note their shares; Patchguard's own program stays read only, even inside a folder the VM can write (the project, when you run `patchguard` in its own repository, or a folder you add): the rest of that folder stays writable. A profile's paths are checked as the disk names the folder they lead to (links followed, letter case as stored, none of macOS's other names such as `/System/Volumes/Data/…` or `/.nofollow/…`), and a setting `patchguard` doesn't know stops the run instead of opening anything. A run doesn't start while another can write a folder holding one of its shared folders: swapped for a link as the VM starts, it would be another folder.
- **Claude Code**: the VM runs the same version as your Mac's, as its Linux build. The first time `patchguard claude` meets a version, it downloads it from Anthropic's releases (about 130 MB) and checks it against the checksum in their manifest, as their installer does, then keeps it in `~/.patchguard/claude-code` (versions unused for a week go). The VM gets it read only, with its own updates off: when your Mac's Claude Code updates, the VM follows at the next launch. Offline, the newest one already there runs, and `patchguard` says so.
- **The agent**: its environment is built from scratch, with only what Claude Code needs to reach its API from yours (`ANTHROPIC_*`, a few `CLAUDE_CODE_*` settings such as Bedrock or Vertex). It runs as you, never as root, with no setuid program in the image, no way to gain privileges (`no_new_privs`), only ordinary devices in `/dev` and the kernel's controls read only. System calls it has no use for, which Linux exploits often go through, are refused: io_uring (not in the VM's kernel at all), perf events, BPF, userfaultfd, the kernel's keyrings and log, mounts and namespaces. Unticked tools are masked by empty files it can't change. A ticked tool gets its settings and login read only; where it writes (its caches, its login's refreshed token), it gets a folder in the VM's memory that starts with a copy of your Mac's (each file copied only if it is still the one checked): nothing it writes there reaches your Mac.
- **Claude Code**: a private `~/.claude` per profile, with copies of your settings, and your agents, commands, plugins and hooks read only (a path you keep out among them stays hidden); skills and MCP servers: all of them, or only those the profile chooses. Its sessions stay in that private folder, never in your real `~/.claude`: one written in the VM can't be resumed outside it by mistake (`claude -c` on the Mac doesn't see it), and Patchbay shows them. `~/.claude.json` comes without your other projects. Its sign-in is copied from your keychain, refreshed when your Mac renews it, and erased when the profile's last run ends. Nothing in the VM can write to your keychain.

Limits of the VM engine so far: macOS on Apple silicon only (Linux with KVM comes next); a claude.ai connector can't be chosen alone yet (choose **All of them**); iCloud Drive isn't shared; tools the base image doesn't have (Go, Rust, gcloud, Vercel, Docker's engine) are reported, not available; a ticked tool's cache larger than 16 MB or 2,000 files isn't copied into the VM, so it starts empty there (installs download again). Everything the agent writes in the project (its code, its git settings and hooks, its editor files) is yours to review before you run it, as without the sandbox.

### The native sandbox

Without the VM engine, Claude Code starts as usual, in your terminal, with your Mac's own tools: the walls come from the operating system's own sandbox (Seatbelt on macOS, bubblewrap on Linux), through Anthropic's [sandbox-runtime](https://github.com/anthropic-experimental/sandbox-runtime). With **All folders**, the agent can read and change every folder in your home there. Unticked tools are forbidden by name, wherever their copies are, with the package a script tool comes in (npm can't be started through Node) and Python's own program inside each `Python.app`, and a tool you allow keeps what it runs on (Homebrew's `aws` is a Python script, so Python stays allowed with it; `patchguard` says so when it starts). With **Only the ones I choose** for Claude Code, it asks Claude Code the same list when it starts, from inside the same walls as the agent (so a project's MCP servers never start outside them just to be listed), and keeps the answer in `~/.patchguard/cache` until something that decides it changes; a profile that uses a claude.ai connector asks every time.

**What stays closed.** Patchbay (port 4317, or the port it records in `~/.patchguard/patchbay.json` when it starts), whatever the profile says, so an agent can't use it to change its own profile; and, unless you add a folder holding them as read and write, the usual places that would let the agent change its own rules or run code outside the sandbox later: shell startup files, login items (`~/Library/LaunchAgents`), the programs on your `PATH` (and the files their links lead to) and Claude Code's own, `~/.ssh` and `~/.gnupg`, Claude Code's settings, keybindings, hooks, plugins, skills, rules, the scripts its settings and your MCP servers run, and `~/.claude.json` (and the same in the folder `CLAUDE_CONFIG_DIR` names), `~/.patchguard`, and Patchguard's own program. Each is closed where it really is too, when it is a link (dotfiles kept in another folder), as is what you keep read only. The project itself, git included, is the agent's to work with. A folder you add as read and write opens what this list closes inside it, but Patchguard's own folder, its program and Claude Code's settings (where their links lead too). This list can't be complete: with **All folders**, the native sandbox lets the agent change the rest of your home folder, files other programs run included (an oh-my-zsh plugin, `~/.npmrc`, your git settings); the VM engine keeps those writes in the VM. The profile is read once, when the agent starts.

Its limits:

- Tested on macOS (Apple silicon). Linux uses the same rules through bubblewrap, untested so far. Not on Windows.
- With **All folders**, the agent can change your other projects' files, including scripts you will run yourself later (`package.json`, a `Makefile`). Narrow the folders for a project you don't trust.
- Outside your home folder, files stay readable (system folders, `/tmp`, other volumes), not writable. Ticked secrets are refused in your home, the project and the folders you choose, not elsewhere.
- With **This computer: all**, a server the agent starts listens on all of the Mac's network addresses, so other computers on your network may reach it, even with no internet open.
- Claude Code must already trust the folder: inside the sandbox it can't record your answer. Run `claude` there once without patchguard first.
- A tool you tick can read its own login (the AWS CLI reads your keys in `~/.aws`) and send it to its own sites only. Every site you allow is a way out for data: allow GitHub, and the agent can push the project anywhere you can.
- With **Only the ones I choose**, an MCP server you didn't add still starts (unless no server is added at all); the agent just gets none of its tools. One plugin built into Claude Code (`cc-plugin-sec-default`) stays on whatever the profile says.
- The first launch in a folder takes a few seconds more, while `patchguard` reads Claude Code's list; later launches use the cached answer.
- Blocks count for the whole session: macOS doesn't say which helper tried. When many come at once, macOS can skip a few reports.
- Forbidding a command-line tool works on macOS only for now (`patchguard` refuses to start elsewhere rather than let it run), and only for the copies installed on this computer: with the internet open, an agent could download its own.
- No USB devices yet: the sandbox refuses the calls a serial port needs.
- Codex and OpenCode run inside a profile, but without the base setup Claude Code gets, so they may need folders added by hand.
- macOS marks `sandbox-exec`, which Seatbelt sandboxes rely on, as deprecated. It works today; a future macOS could change that.

## Configuration

All optional, as environment variables:

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `4317` | Port to listen on (always on `127.0.0.1`). |
| `LOOKBACK_HOURS` | `24` | How far back to list sessions at startup. |
| `PATTERN_DAYS` | `60` | How far back Patterns looks. |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Where Claude Code keeps its data, if you moved it. |
| `CODEX_HOME` | `~/.codex` | Where Codex keeps its data, if you moved it. |
| `PATCHBAY_OPENCODE` | `1` | Set to `0` to disable OpenCode discovery and all CLI calls. |
| `PATCHGUARD_HOME` | `~/.patchguard` | Where Patchguard profiles and block logs live (read by Patchbay and the `patchguard` command). |

```bash
PORT=5000 LOOKBACK_HOURS=48 npm start
```

## Privacy and security

Your transcripts hold your prompts, your code and whatever your agents read, so Patchbay treats them as private:

- It listens on `127.0.0.1` only, and answers only to `localhost` (this blocks DNS rebinding).
- It refuses anything but reads, except **Go to its terminal** and saving or deleting a Patchguard profile, which only Patchbay's own page can ask for. The terminal button brings a window forward and never types into it. It also refuses requests made by other websites open in your browser.
- The page runs only its own script (a strict Content Security Policy), and all transcript text is escaped before display.
- It makes no network requests of its own. The only files it writes are the Patchguard profiles you save, readable by you only. Asking Claude Code for its list runs `claude -p /cost --no-session-persistence` with your hooks off, only in an empty folder of its own. Files an agent may have written (sessions in a VM, a project's `.mcp.json` and skills) are read as small regular files only, never through a link where a session's file was. When `opencode` is installed and the local service is running, Patchbay runs `opencode api get` against that service on `127.0.0.1`, including for its event stream. Your browser only remembers your view (selected session, folded projects, zoom).

Do not expose its port to a network: anyone who can reach it can read your transcripts.

## Report API

`GET /api/report/<session id>` returns a session's numbers as JSON, for your own scripts. The session id is the one in the page (`c:` and Claude Code's session id). It holds `cost` (`usd`, `byModel`, `recordedAt`, `responsesSince`, `apiMs`, `toolMs`), `tokens`, `cache`, `context` (with `compactions`), `startup`, `time`, `decisions` (with `blocked`), `extensions` (`skills`, `mcp`, `hooks`, `helpers`), `results` (`prs`), and `runs`, one per prompt, each with its own `tokens` and the same sections (`cache`, `context`, `time`, `decisions`, `extensions`, `results`, `retries`), cost and startup aside. Every value is recorded in the transcripts or measured from their timestamps. For a session longer than 40 MB it holds only `runs` (`historyCut: true`). Times are in milliseconds since 1970. It answers on `localhost` only, like the page.

```bash
curl -s localhost:4317/api/report/c:<session-id> | jq '.runs[] | {prompt, tokens, time, blocked: (.decisions.blocked | length)}'
```

## How it works

`server.js` watches `~/.claude/projects` (each session, and its helpers in `subagents/`) and `~/.codex/sessions`, reads Claude Code's list of running sessions in `~/.claude/sessions`, and parses new transcript lines as they are written. `opencode.js` listens to the OpenCode event stream and refreshes recent messages, permissions and questions for sessions that changed.

The server sends changes to the page over Server-Sent Events. Opening a session loads its history to build its runs. `patterns.js` scans weeks of history in a worker thread. `public/` is the page: plain HTML, CSS and JavaScript.

## Limits

- **Transcripts are an internal format.** Claude Code does not document them, and an update may change them and break parts of the picture until Patchbay catches up.
- **Going to the terminal is macOS only.**
  - **Terminal:** opens the exact tab.
  - **iTerm2:** should open the exact tab, but this is untested.
  - **VS Code and its forks:** opens the right window, matched by folder name, but not the terminal panel's tab.
  - **Any other app:** brought forward as a whole.
  - **tmux:** not supported yet.

  macOS may ask once for permission to control Terminal or iTerm2. The list of running sessions is undocumented too.
- **OpenCode uses the experimental V2 API** (tested with 2.6.4). The live view uses the latest 16 messages plus the latest prompt. Replay and Patterns page through history, which can take time on large projects. Background command details depend on the jobs reported by the service. Session and run reports, Toolbox statistics, offline database access and terminal focus are unavailable for OpenCode.
- **Codex support is basic.** Codex sessions are listed and followed live, but helpers, background commands and Patterns are available for Claude Code and OpenCode only.
- **Tested on macOS.** Linux should work (Node 20+ watches folders recursively there too); Windows is untested.
- **A background command counts as awaited for its first 30 minutes.** A test suite and a dev server look the same in a transcript.
- **Long sessions:** replay reads the last 40 MB of each Claude Code or Codex transcript. Truncated histories show runs but no session totals. OpenCode history is read in pages from the local service.
- **Only exact numbers.** Patchbay shows what the transcripts record and what their timestamps measure, nothing estimated. So:
  - **Cost:** only as Claude Code recorded it, when its process last exited. A session still open shows the cost of its work up to then, says how many responses came since, and gives no cost per run. It's the API-price cost, not your subscription bill.
  - **Tokens:** those of the agents' responses. The checks of auto mode and the compactions are not in transcripts.
  - **Time:** from a call to its answer, approval included. What the model does between calls is not named.
- **Older Claude Code versions** may not record costs, hooks, approvals or compactions. Patchbay then shows what is there and leaves the rest out.

## Development

```bash
npm test     # transcript, live update, replay, Patterns and Patchguard self-checks
```

| File | Role |
|---|---|
| `server.js` | Finds and tails transcripts, keeps each agent's state, serves the page and its data. |
| `opencode.js` | Reads OpenCode V2 sessions, messages, pending requests, jobs and live events. |
| `format.js` | Formats text, tool calls and command details for the transcript readers. |
| `public/runs.js` | Groups lead and helper activity by prompt for replay. |
| `patterns.js` | Reads weeks of history and finds what repeats (runs in a worker thread). |
| `public/app.js` | The page: sidebar, graph, replay, panel, Patterns. |
| `guard.js`, `public/guard.js` | Patchguard in Patchbay: profiles, Claude Code's list, and what guarded sessions got blocked from. |
| `patchguard/` | The `patchguard` command (`cli.js`), the profile rules shared with Patchbay (`profile.js`) and what each command-line tool needs (`recipes.js`). |
| `public/style.css`, `public/index.html` | Look and layout. |
| `test.js` | Checks transcript parsing, provider discovery, live refreshes, replay and Patterns with local fixtures. |

There is no framework and no build: edit a file and reload the page (restart `npm start` after changing the server).

## License

MIT, see [LICENSE](LICENSE).

Patchbay is an independent project, not affiliated with Anthropic, OpenAI or the OpenCode team. Claude Code, Codex and OpenCode are their respective owners’ products.
