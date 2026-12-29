# Patchbay

See what your Claude Code, Codex and OpenCode agents are doing, live: every session, the helpers (subagents) it started, the tools and commands each one is running, and what it is waiting for. Replay any prompt you sent as an animation, and find the work your agents keep redoing from one session to the next.

Patchbay has no npm dependencies. It reads local Claude Code and Codex transcripts and uses the OpenCode CLI to read sessions from the local service. It never starts, stops or changes an agent, and nothing leaves your machine. The only thing it saves is the CPU and RAM of your running sessions (numbers only). Its one action is bringing forward a Claude Code terminal on macOS.

![A lead agent hands work to three helpers, one of which starts its own; their tools, shell commands and a background test suite light up as they run, with the session's CPU and RAM in the header](docs/media/videos/02-live-team.gif)

<sub>*Add gift wrapping to checkout* is a real Claude Code session on a small demo project, with its measured CPU and RAM, shown here at twice its speed. The other sessions are made up. The whole run and the other recordings are in [`docs/media/videos`](docs/media/videos), as MP4s.</sub>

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

When Patchbay was running during the run, two more rows show the **CPU** and **RAM** it used, with the values at the moment you are watching.

A legend lists only what the run contains. Hover a marker for the details, click it to jump there. **Copy summary** puts the run in Markdown on your clipboard, for a PR or a ticket.

**CPU and RAM (Claude Code on macOS).** Each running session shows what it uses now, in the list, on its tile and in the header. It counts the session's process and every command and MCP server it started, read every 2 seconds (in a run, the first and last readings can include a moment outside it):
- **CPU:** 100% is one core. Commands that finished between two readings are included: macOS adds their time to the process that started them.
- **RAM:** the memory macOS counts for these processes, compressed memory included, like Activity Monitor.

Transcripts do not hold these numbers, so Patchbay saves its own readings while a session is busy: a run from before, or made while Patchbay was closed, says it was not recorded. Helpers run inside their lead's process, so there is no figure per helper. A command that outlives the shell that started it stays with its session if Patchbay saw it there first; one that detaches between two readings is missed. When such a command ends, or any command is killed, the CPU it used since the last reading (up to 2 seconds) can be missing: macOS does not pass it on to the session. Programs of another user (`sudo`) are not counted. Nothing is recorded while the Mac sleeps.

**The numbers of a session.** The **Session report** button in the header shows the cost Claude Code recorded for the session and the context of its last response. Click it, or press `R`, to open the report. It opens with a few plain sentences (what it cost and on which model, what was blocked, which server failed, how it compacted, how long its turns took). The details sit below, folded:
- **Cost and tokens:** with the cache misses Claude Code reported and their cause.
- **Context:** its first and largest size, and each compaction.
- **What loads at startup:** skills listed, tools defined, tools loaded on demand, MCP servers with instructions, memory files.
- **Time:** turns as Claude Code timed them, tool calls open, helpers at work, your answers, hooks.
- **Approvals:** who approved each call, and what auto mode blocked.
- **Skills, MCP servers (calls, failures, latency), hooks and helpers.**
- **Pull requests, and every run with its time and tokens.**

**The numbers of a run.** While you replay a run, the button becomes **Run report**: the same sections, for that run and the helpers it started. Switching runs keeps it open. A run has no cost: Claude Code records one for the whole session, when it closes.

![Opening the session report: a few plain sentences, then the cost and tokens unfolded](docs/media/videos/07-session-report.gif)

Each agent card shows the context of its last response, and each step in the panel says who let it run (auto mode, a permission rule, you) and how long it took from the call to its answer.

![Replaying a run: helpers pop in as they were started, CPU and RAM rows show what the run used, then jumping to a moment with the scrubber](docs/media/videos/04-replay.gif)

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

## Configuration

All optional, as environment variables:

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `4317` | Port to listen on (always on `127.0.0.1`). |
| `LOOKBACK_HOURS` | `24` | How far back to list sessions at startup. |
| `PATTERN_DAYS` | `60` | How far back Patterns looks. |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Where Claude Code keeps its data, if you moved it. |
| `CODEX_HOME` | `~/.codex` | Where Codex keeps its data, if you moved it. |
| `PATCHBAY_HOME` | `~/.patchbay` | Where Patchbay saves the CPU and RAM readings. |
| `PATCHBAY_OPENCODE` | `1` | Set to `0` to disable OpenCode discovery and all CLI calls. |

```bash
PORT=5000 LOOKBACK_HOURS=48 npm start
```

## Privacy and security

Your transcripts hold your prompts, your code and whatever your agents read, so Patchbay treats them as private:

- It listens on `127.0.0.1` only, and answers only to `localhost` (this blocks DNS rebinding).
- It refuses anything but reads, except **Go to its terminal**, which only Patchbay's own page can ask for. It brings a window forward and never types into it. It also refuses requests made by other websites open in your browser.
- The page runs only its own script (a strict Content Security Policy), and all transcript text is escaped before display.
- It makes no network requests of its own and saves one thing: the CPU and RAM readings of your running sessions, in `~/.patchbay/usage`, one file per session, readable by you only. They hold times and numbers, no text, and are deleted 60 days after the session's last one. Delete the folder whenever you like. When `opencode` is installed and the local service is running, Patchbay runs `opencode api get` against that service on `127.0.0.1`, including for its event stream. Your browser only remembers your view (selected session, folded projects, zoom).

Do not expose its port to a network: anyone who can reach it can read your transcripts.

## Report API

`GET /api/report/<session id>` returns a session's numbers as JSON, for your own scripts. The session id is the one in the page (`c:` and Claude Code's session id). It holds `cost` (`usd`, `byModel`, `recordedAt`, `responsesSince`, `apiMs`, `toolMs`), `tokens`, `cache`, `context` (with `compactions`), `startup`, `time`, `decisions` (with `blocked`), `extensions` (`skills`, `mcp`, `hooks`, `helpers`), `results` (`prs`), and `runs`, one per prompt, each with its own `tokens` and the same sections (`cache`, `context`, `time`, `decisions`, `extensions`, `results`, `retries`), cost and startup aside. Every value is recorded in the transcripts or measured from their timestamps. For a session longer than 40 MB it holds only `runs` (`historyCut: true`). Times are in milliseconds since 1970. It answers on `localhost` only, like the page.

```bash
curl -s localhost:4317/api/report/c:<session-id> | jq '.runs[] | {prompt, tokens, time, blocked: (.decisions.blocked | length)}'
```

`GET /api/usage/<session id>` returns a session's saved CPU and RAM readings, each as `[when it ended, its length in ms, CPU time used in ms, memory in KB, processes]`.

## How it works

`server.js` watches `~/.claude/projects` (each session, and its helpers in `subagents/`) and `~/.codex/sessions`, reads Claude Code's list of running sessions in `~/.claude/sessions`, and parses new transcript lines as they are written. `usage.js` reads the CPU and RAM of the running sessions from the macOS kernel, through `usage.pl` and the Perl that comes with macOS. `opencode.js` listens to the OpenCode event stream and refreshes recent messages, permissions and questions for sessions that changed.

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
npm test     # transcript, live update, replay and Patterns self-checks
```

| File | Role |
|---|---|
| `server.js` | Finds and tails transcripts, keeps each agent's state, serves the page and its data. |
| `opencode.js` | Reads OpenCode V2 sessions, messages, pending requests, jobs and live events. |
| `format.js` | Formats text, tool calls and command details for the transcript readers. |
| `public/runs.js` | Groups lead and helper activity by prompt for replay. |
| `patterns.js` | Reads weeks of history and finds what repeats (runs in a worker thread). |
| `public/app.js` | The page: sidebar, graph, replay, panel, Patterns. |
| `public/style.css`, `public/index.html` | Look and layout. |
| `test.js` | Checks transcript parsing, provider discovery, live refreshes, replay and Patterns with local fixtures. |

There is no framework and no build: edit a file and reload the page (restart `npm start` after changing the server).

## License

MIT, see [LICENSE](LICENSE).

Patchbay is an independent project, not affiliated with Anthropic, OpenAI or the OpenCode team. Claude Code, Codex and OpenCode are their respective owners’ products.
