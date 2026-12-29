'use strict';
// Patchbay: a live picture of your agents. Left: sessions by project. Center: the selected session as a graph of its
// agents, who started whom and what each one is doing. Bottom: every prompt you sent is a run you can replay.

const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const base = p => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');
const kfmt = n => !n ? '0' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n);
const clock = t => t ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
const ago = t => { if (!t) return ''; const s = (Date.now() - t) / 1000; return s < 45 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`; };
const agoShort = t => { if (!t) return ''; const s = (Date.now() - t) / 1000; return s < 60 ? 'now' : s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`; };
const dur = ms => ms < 60e3 ? `${Math.max(1, Math.round(ms / 1000))} s` : ms < 3600e3 ? `${Math.round(ms / 60e3)} min` : `${(ms / 3600e3).toFixed(1)} h`;
const mmss = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const shortModel = m => { const x = /claude-(\w+)-(\d+)-(\d+)/.exec(m || ''); return x ? `${x[1]} ${x[2]}.${x[3]}` : (m || ''); };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const med = xs => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[s.length >> 1]; };
const lat = ms => ms < 1000 ? `${Math.round(ms)} ms` : ms < 60e3 ? `${(ms / 1000).toFixed(1)} s` : dur(ms);
const money = n => `$${n < 10 ? n.toFixed(2) : Math.round(n).toLocaleString('en')}`;
const pct = (a, b) => b ? `${Math.round(100 * a / b)}%` : '';
const skillKey = s => String(s || '').split(':').pop();
// claude.ai connectors are named by an id: their tool's prefix (ZohoMail_send...) says what they are.
const mcpLabel = (server, tool) => !/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(server) ? server.replace(/^claude_ai_/, '').replace(/^plugin_/, '').replace(/[_-]+/g, ' ')
  : /^([A-Za-z][A-Za-z0-9]{2,})_/.exec(tool || '')?.[1] || `Connector ${server.slice(0, 8)}`;
const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
const plain = s => String(s || '').replace(/\*\*|__|`/g, '').replace(/^\s*(#+|[-*]|\d+\.)\s+/gm, '');
const host = s => { try { return new URL(s).hostname; } catch { return cut(s, 40); } };
const STATUS_WORD = { working: 'Working', idle: 'Finished', done: 'Done', error: 'Failed', waiting: 'Needs you', stalled: 'Went quiet' };
const ORIGIN = { cli: 'Started in a terminal', 'claude-desktop': 'Started in the Claude app', 'sdk-cli': 'Started by a script', 't3-code': 'Started in T3 Code', 'claude-vscode': 'Started in VS Code' };
const ICON = {
  lead: '<svg viewBox="0 0 16 16"><rect x="3" y="5" width="10" height="8" rx="2.2"/><path d="M8 2.5V5M6.2 9h.01M9.8 9h.01"/></svg>',
  helper: '<svg viewBox="0 0 16 16"><circle cx="8" cy="5.8" r="2.4"/><path d="M3.5 13c.8-2.4 2.5-3.5 4.5-3.5s3.7 1.1 4.5 3.5"/></svg>',
  you: '<svg viewBox="0 0 16 16"><path d="M3 4h10v6H7l-3 2.5V10H3z"/></svg>',
  play: '<svg viewBox="0 0 16 16"><path d="M5 3.5v9l7.5-4.5z" fill="currentColor"/></svg>',
  term: '<svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M5 7l2 1.5L5 10M8.5 10.5H11"/></svg>',
  file: '<svg viewBox="0 0 16 16"><path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/></svg>',
  pen: '<svg viewBox="0 0 16 16"><path d="M10.5 2.5l3 3L6 13H3v-3z"/></svg>',
  search: '<svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4"/><path d="M10 10l3.5 3.5"/></svg>',
  globe: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11M8 2.5c2 2.2 2 8.8 0 11M8 2.5c-2 2.2-2 8.8 0 11"/></svg>',
  book: '<svg viewBox="0 0 16 16"><path d="M4 2.5h6l2 2v9H4z"/><path d="M6.5 7h3M6.5 9.5h3"/></svg>',
  ask: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5"/><path d="M6.5 6.5a1.6 1.6 0 1 1 2.2 1.5c-.5.2-.7.6-.7 1.1M8 11.3h.01"/></svg>',
  list: '<svg viewBox="0 0 16 16"><path d="M5.5 4h7.5M5.5 8h7.5M5.5 12h7.5M2.8 4h.01M2.8 8h.01M2.8 12h.01"/></svg>',
  plug: '<svg viewBox="0 0 16 16"><path d="M6 2v3M10 2v3M4.5 5h7v2.5a3.5 3.5 0 0 1-7 0zM8 11v3"/></svg>',
  clock: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5"/><path d="M8 5v3l2 1.5"/></svg>',
  eye: '<svg viewBox="0 0 16 16"><path d="M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8 11.9 12.2 8 12.2 1.8 8 1.8 8z"/><circle cx="8" cy="8" r="1.8"/></svg>',
  tool: '<svg viewBox="0 0 16 16"><path d="M10.5 2.5a3 3 0 0 0-3.3 4l-4.4 4.4a1.3 1.3 0 0 0 1.8 1.8l4.4-4.4a3 3 0 0 0 4-3.3l-1.8 1.8-1.7-.4-.4-1.7z"/></svg>',
  pause: '<svg viewBox="0 0 16 16"><path d="M5.5 3.5v9M10.5 3.5v9"/></svg>',
};
async function getJSON(url) {
  let r;
  try { r = await fetch(url); } catch { throw new Error('Cannot reach Patchbay. Check that it is still running.'); }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r.json();
}

// ---------- state ----------
const S = {
  // What the server streams: agents, their recent events, and who started whom.
  agents: new Map(), events: new Map(), full: new Set(), kids: new Map(),
  // What you are looking at.
  sel: localStorage.sel || null, node: null, view: null, filter: '', closed: new Set(JSON.parse(localStorage.closed || '[]')), showOlder: false, order: [],
  // Runs and replay of the selected session.
  hist: null, histT: 0, run: null, replay: null, wantRun: null, panelAt: 0,
  // The graph as last drawn.
  graphKey: null, last: null, seen: new Set(), count: 0, fitPending: false, openItems: new Set(),
  // Patterns.
  pat: null, patMore: new Set(),
  // The open session's numbers (GET /api/report), read with its history.
  report: null, reportLoading: null,
  // CPU and RAM: each running session's last reading, and the open session's saved ones.
  usage: {}, used: null,
};
const dirty = {};
let raf = 0, soonT = 0;
const soonKeys = new Set();
function invalidate(...keys) { for (const k of keys) dirty[k] = true; raf ||= requestAnimationFrame(frame); }
// Live events arrive in bursts: coalesce their redraws to about 7 per second.
function soon(...keys) { keys.forEach(k => soonKeys.add(k)); soonT ||= setTimeout(() => { soonT = 0; invalidate(...soonKeys); soonKeys.clear(); }, 150); }
const ALL = ['top', 'side', 'home', 'canvas', 'panel', 'runs', 'patterns'];

const title = a => a?.title || (a?.kind === 'subagent' ? a.agentType || 'Helper' : a?.sid ? `Session ${a.sid.slice(0, 8)}` : 'Agent');
// Helpers run inside their lead's process, so the lead's running state is theirs.
const leadOf = a => { while (a?.kind === 'subagent' && S.agents.has(a.parentId)) a = S.agents.get(a.parentId); return a; };
// term: Claude Code lists the session as running, with its status. closedAt: when it stopped being listed.
const ended = a => { const L = leadOf(a); return !!(L?.closedAt && !L.term); };
function display(a) {
  const L = leadOf(a);
  if (a === L && a.term?.status === 'waiting') return 'waiting';
  if (a.status !== 'working') return a.status === 'waiting' && ended(a) ? 'stalled' : a.status;
  if (a.engine === 'opencode') return 'working';
  if (ended(a)) return 'stalled';
  if (Date.now() - a.lastTs < 10 * 60e3) return 'working';
  // Quiet for 10 min: Claude Code's own status says whether it still works; without it, it was probably closed.
  if (a === L && a.term) return a.term.status === 'idle' ? 'idle' : 'working';
  return 'stalled';
}
const busyHelpers = a => (S.kids.get(a.id) || []).reduce((n, k) => n + (display(k) === 'working' ? 1 : 0) + busyHelpers(k), 0);
// A lead that finished its own turn but still has helpers at work is, for you, still working.
// shortcut: a background command counts as awaited for its first 30 min (a dev server runs for hours; nothing says which is which).
const awaiting = a => Object.values(a.background || {}).filter(b => Date.now() - b.t < 30 * 60e3);
const effective = a => { const st = display(a); return (st === 'idle' || st === 'done') && (busyHelpers(a) || awaiting(a).length) ? 'working' : st; };
// ---------- CPU and RAM ----------
const cpuPct = (cpu, ms) => `${Math.round(100 * cpu / ms)}%`;
const ram = kb => kb >= 1048576 ? `${(kb / 1048576).toFixed(1)} GB` : `${Math.round(kb / 1024)} MB`;
const CPU_NOTE = '100% is one core, averaged over each reading of 2 s (the first and last can include a moment outside the run). It covers the session and every command and MCP server it started.';
const RAM_NOTE = 'It is the memory macOS counts for these processes, compressed memory included, like Activity Monitor.';
const useSpan = a => a.engine === 'claude' ? `<span class="use" data-use="${esc(a.id)}"></span>` : '';
// Written straight into the page: a new reading every 2 s must not redraw the lists.
function paintUsage() {
  for (const el of document.querySelectorAll('[data-use]')) {
    const u = S.run != null && el.closest('.top') ? null : S.usage[el.dataset.use], text = u ? `CPU ${u.pct}%, RAM ${ram(u.kb)}` : '';
    if (el.textContent !== text) { el.textContent = text; el.title = u ? `${u.n} ${u.n === 1 ? 'process' : 'processes'}. ${CPU_NOTE} ${RAM_NOTE}` : ''; }
  }
}
// The saved readings of a stretch of time, or null. part: how much of it they cover, when not all.
function usedIn(t0, t1) {
  const rows = S.used?.id === S.sel ? S.used.rows.filter(([t, ms]) => t > t0 && t - ms < t1) : [];
  if (!rows.length) return null;
  let cpu = 0, ms = 0, top = rows[0], kb = 0;
  let got = 0;
  for (const u of rows) { cpu += u[2]; ms += u[1]; got += Math.min(u[0], t1) - Math.max(u[0] - u[1], t0); if (u[2] / u[1] > top[2] / top[1]) top = u; kb = Math.max(kb, u[3]); }
  const whole = Number.isFinite(t1) && got >= t1 - t0;
  return { rows, avgCpu: cpuPct(cpu, ms), topCpu: cpuPct(top[2], top[1]), topRam: ram(kb), part: whole ? '' : Number.isFinite(t1) ? `${dur(got)} of ${dur(t1 - t0)}` : dur(got) };
}
// One row above the scrubber: a bar per reading, as tall as its share of the run's highest. Nothing where nothing was read.
function useLane(rows, r, val, tip, cls) {
  const span = Math.max(1, r.t1 - r.t0), max = rows.reduce((m, u) => Math.max(m, val(u)), 1e-9), W = 800, cols = new Map();
  for (const u of rows) {
    const a = clamp((u[0] - u[1] - r.t0) / span * W, 0, W), b = clamp((u[0] - r.t0) / span * W, 0, W);
    for (let x = Math.floor(a); x < Math.max(b, Math.floor(a) + 1) && x < W; x++) cols.set(x, Math.max(cols.get(x) || 0, val(u)));
  }
  const d = [...cols].map(([x, v]) => { const h = v / max * 20; return `M${x} 22V${(22 - Math.max(h, 0.5)).toFixed(1)}h1V22z`; }).join('');
  return `<svg class="ln-use ${cls}" viewBox="0 0 ${W} 22" preserveAspectRatio="none" role="img" aria-label="${esc(tip)}"><title>${esc(tip)}</title><path d="${d}"/></svg>`;
}

// Where a session's context compacts on its own: its own last auto-compaction, else the highest seen for that model.
function vitals(a) {
  if (a.engine === 'opencode') return '';
  const R = S.report?.id === a.id ? S.report : null, c = R?.cost;
  // Claude Code records the cost when its process exits: shown only when no response came after that record.
  const usd = c && !c.responsesSince ? c.usd : null;
  const tip = [c ? (c.responsesSince ? `Claude Code recorded ${money(c.usd)} when it last closed; ${plural(c.responsesSince, 'response')} since are not counted yet.` : `Cost recorded by Claude Code: ${money(c.usd)}.`) : 'Cost: Claude Code records it when the session closes.',
    a.ctx ? `Context of the last response: ${a.ctx.toLocaleString('en')} tokens.` : '', 'Opens its cost, tokens, time, approvals, skills, MCP servers and hooks (R).'].filter(Boolean).join('\n');
  const parts = [usd != null ? money(usd) : '', a.ctx ? `${kfmt(a.ctx)} context` : ''].filter(Boolean);
  if (S.run != null) return `<button class="vitals" data-act="report" aria-pressed="${S.node === 'report'}" title="This run's tokens, time, approvals, skills, MCP servers and hooks (R)."><b>Run report</b></button>`;
  return `<button class="vitals" data-act="report" aria-pressed="${S.node === 'report'}" title="${esc(tip)}"><b>Session report</b>${parts.map(p => `<span>${esc(p)}</span>`).join('')}${useSpan(a)}</button>`;
}
const teamOf = a => { const out = []; const walk = x => (S.kids.get(x.id) || []).forEach(k => { out.push(k); walk(k); }); walk(a); return out; };
const isTop = a => a.kind === 'session' && (!a.parentId || !S.agents.has(a.parentId));
const PC = ['#7FA2E8', '#E08FB3', '#8CCB7E', '#66C6DB', '#E39A7B', '#C9B2F5', '#9AB0C9'];
const projColor = cwd => { let h = 0; for (const c of cwd || '') h = (h * 31 + c.charCodeAt(0)) | 0; return PC[Math.abs(h) % PC.length]; };

// ---------- plain language ----------
function describe(n, s, desc) {
  s = String(s || '');
  if (desc) return cut(s, 90);
  if (/^(Bash|shell|exec_command|local_shell|container\.exec)$/i.test(n)) return `Running ${cut(s.replace(/^cd\s+[^;&]+?\s*(&&|;)\s*/, ''), 64)}`;
  if (n === 'SubagentHandback') return 'Handing its result back to the lead';
  if (n === 'Read' || n === 'NotebookRead') return `Reading ${base(s)}`;
  if (n === 'Edit' || n === 'MultiEdit' || n === 'NotebookEdit') return `Editing ${base(s)}`;
  if (n === 'Write') return `Writing ${base(s)}`;
  if (n === 'Grep') return `Searching the code for “${cut(s, 40)}”`;
  if (n === 'Glob') return `Looking for files named ${cut(s, 40)}`;
  if (n === 'WebFetch') return `Reading ${host(s)}`;
  if (n === 'WebSearch') return `Searching the web for “${cut(s, 50)}”`;
  if (n === 'Agent' || n === 'Task') return `Handing a task to a helper: ${cut(s.replace(/^[\w-]+: /, ''), 60)}`;
  if (/^(TodoWrite|TaskCreate|TaskUpdate|update_plan)$/.test(n)) return 'Updating its to-do list';
  if (n === 'AskUserQuestion') return 'Asking you a question';
  if (n === 'ExitPlanMode') return 'Showing you a plan to approve';
  if (n === 'ToolSearch') return 'Loading more tools';
  if (n === 'Skill') return `Using the ${cut(s, 30)} skill`;
  if (n === 'Monitor') return `Watching in the background: ${cut(s, 60)}`;
  if (/^(BashOutput|TaskOutput)$/.test(n)) return 'Checking on a background command';
  if (/^(TaskStop|KillShell|KillBash)$/.test(n)) return 'Stopping a background command';
  if (n === 'apply_patch') return 'Editing files';
  const mcp = /^mcp__(.+?)__(.+)$/.exec(n);
  if (mcp) return `Using ${mcp[1].replace(/^claude_ai_/, '').replace(/[_-]+/g, ' ')}: ${mcp[2].replace(/[_-]+/g, ' ')}`;
  return `Using ${n}`;
}
function nowText(a) {
  const act = a.activity || '';
  if (!act || act === 'thinking') return 'Thinking…';
  if (act === 'writing') return 'Writing its answer…';
  const i = act.indexOf(': ');
  return i > 0 ? describe(act.slice(0, i), act.slice(i + 2), a.activityDesc) : act;
}
function sentence(a) {
  const st = display(a);
  if (a.engine === 'opencode' && (st === 'waiting' || st === 'stalled')) return a.activity;
  if (st === 'error') return a.lastError || 'Execution failed';
  // A prompt in its terminal (a permission request, for one): the transcript shows the step it wants to take.
  if (st === 'waiting' && a.status !== 'waiting') return a.status === 'working' && /^(?!(Agent|Task): )[^:\s]+: /.test(a.activity || '') ? `Waiting for your OK in its terminal. Next step: ${nowText(a)}` : 'Waiting for you in its terminal';
  const busy = st === 'idle' || st === 'done' || /^(Agent|Task): /.test(a.activity || '') ? busyHelpers(a) : 0;
  if (st === 'working' && !busy) return nowText(a);
  if (busy) return `Waiting for ${plural(busy, 'helper')} to finish`;
  const bg = st === 'idle' || st === 'done' ? awaiting(a) : [];
  if (bg.length) return bg.length > 1 ? `Waiting for ${bg.length} background commands` : `Waiting for its background command: ${cut(bg[0].s, 70)}`;
  if (st === 'waiting') return (a.activity || '').startsWith('ExitPlanMode') ? 'Has a plan ready for you to approve' : 'Is asking you a question';
  if (st === 'stalled') return ended(a) ? `Stopped: Claude Code was closed ${ago(leadOf(a).closedAt)}, in the middle of its work.` : `Went quiet ${ago(a.lastTs)}. It was probably closed.`;
  if (a.kind === 'subagent') return a.lastText ? `Done: ${cut(plain(a.lastText), 200)}` : 'Done';
  return a.lastText ? `Answered: ${cut(plain(a.lastText), 200)}` : 'No answer yet';
}
const origin = a => a.kind === 'subagent' ? 'Started by its lead agent' : ORIGIN[a.origin] || (a.engine === 'codex' ? 'Codex session' : a.engine === 'opencode' ? 'OpenCode session' : 'Started outside a terminal');
function fmt(s) {
  return String(s).split('```').map((p, i) => i % 2 ? `<pre>${esc(p.replace(/^[\w-]*\n/, ''))}</pre>`
    : esc(p).replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')).join('');
}
// The last few actions in a list of events, up to moment t.
// live: the agent's state ('working' or 'waiting') when drawing it now, else false.
function ticksFrom(evs, n, t = Infinity, live = false) {
  const res = new Map(), go = new Map(), out = [];
  for (const e of evs) if (e.k === 'tres' && e.t <= t) res.set(e.id, e); else if (e.k === 'go' && e.t <= t) go.set(e.id, e.t);
  let first = true;
  for (let i = evs.length - 1; i >= 0 && out.length < n; i--) {
    const e = evs[i];
    if (e.k !== 'tool' || e.t > t) continue;
    const r = res.get(e.id), open = !r && first && live;
    // Its run time counts from its recorded start (call-started), so the wait for your OK is not in it.
    // Not started yet while its agent waits for you: the call is held at your prompt.
    const cls = r ? (r.ok ? 'ok' : 'fail') : !open ? 'ok' : go.has(e.id) ? 'run' : live === 'waiting' ? 'held' : 'run';
    out.push({ cls, text: describe(e.n, e.s, e.desc), ...(open && go.has(e.id) && t === Infinity ? { since: go.get(e.id) } : {}) });
    first = false;
  }
  return out.reverse();
}
const runFor = i => i.since && Date.now() - i.since >= 10e3 ? `<time title="Running since ${clock(i.since)}">${dur(Date.now() - i.since)}</time>` : '';
const ticksHtml = items => items.length ? `<ul class="ticks">${items.map(i => `<li class="${i.cls}"${i.cls === 'held' ? ' title="Not started: waiting for you in its terminal"' : ''}><span>${esc(i.text)}</span>${runFor(i)}</li>`).join('')}</ul>` : '';
// Tools are grouped the way you think of them: one node per kind of tool, per agent. Helpers are drawn as agents instead.
function toolKind(n, s) {
  if (n === 'Agent' || n === 'Task' || n === 'SubagentHandback') return null;
  if (/^(Bash|BashOutput|TaskOutput|TaskStop|KillShell|KillBash|Monitor|shell|exec_command|local_shell|container\.exec|PowerShell)$/i.test(n)) return ['term', 'Terminal', ICON.term];
  if (/^(Read|NotebookRead|LS)$/.test(n)) return ['read', 'Read files', ICON.file];
  if (/^(Edit|MultiEdit|Write|NotebookEdit|apply_patch)$/.test(n)) return ['edit', 'Edit files', ICON.pen];
  if (/^(Grep|Glob)$/.test(n)) return ['search', 'Search code', ICON.search];
  if (/^(WebSearch|WebFetch)$/.test(n)) return ['web', 'Web', ICON.globe];
  if (n === 'Skill') { const k = skillKey(s); return [`skill:${k}`, k || 'Skill', ICON.book]; }
  if (/^(AskUserQuestion|ExitPlanMode)$/.test(n)) return ['ask', 'Asks you', ICON.ask];
  if (/^(TodoWrite|TaskCreate|TaskUpdate|TaskList|update_plan)$/.test(n)) return ['todo', 'To-do list', ICON.list];
  const m = /^mcp__(.+?)__(.*)$/.exec(n);
  if (m) return [`mcp:${m[1]}`, mcpLabel(m[1], m[2]), ICON.plug];
  return [`t:${n}`, n, ICON.tool];
}
function toolGroups(evs, t = Infinity) {
  const res = new Map(), groups = new Map();
  const go = new Map();
  for (const e of evs) if (e.k === 'tres' && e.t <= t) res.set(e.id, e); else if (e.k === 'go' && e.t <= t) go.set(e.id, e.t);
  for (const e of evs) {
    if (e.k !== 'tool' || e.t > t) continue;
    const kind = toolKind(e.n, e.s);
    if (!kind) continue;
    let g = groups.get(kind[0]);
    if (!g) groups.set(kind[0], g = { key: kind[0], label: kind[1], icon: kind[2], calls: 0, fails: 0, open: 0, last: null, lastRes: null, fromCall: [], fromStart: [], names: {} });
    const r = res.get(e.id);
    g.calls++; if (r && !r.ok) g.fails++; if (!r) g.open++;
    g.last = e; g.lastRes = r || null;
    g.names[kind[1]] = (g.names[kind[1]] || 0) + 1;
    if (r) { g.fromCall.push(r.t - e.t); if (go.has(e.id)) g.fromStart.push(r.t - go.get(e.id)); }
  }
  for (const g of groups.values()) g.label = Object.entries(g.names).sort((x, y) => y[1] - x[1])[0][0];
  return [...groups.values()];
}
// Processes: background commands and watchers, and shell commands long enough that the agent sits waiting on them.
// As they were at time t. A shell command shows from 5 s on, and for a moment after it ends.
const SHELL = /^(Bash|PowerShell|shell|exec_command|local_shell|container\.exec)$/i;
function procsOf(evs, t, lingerMs) {
  const res = new Map(), ends = new Map(), events = new Map(), stops = new Map(), gos = new Map();
  for (const e of evs) {
    if (e.t > t) continue;
    if (e.k === 'tres') res.set(e.id, e);
    else if (e.k === 'go') gos.set(e.id, e.t);
    else if (e.k === 'bgend') ends.set(e.id, e);
    else if (e.k === 'bgev') { if (!events.has(e.id)) events.set(e.id, []); events.get(e.id).push(e); }
    else if (e.k === 'tool' && e.target && /^(TaskStop|KillShell|KillBash)$/.test(e.n)) stops.set(e.target, e);
  }
  // A command runs from the start Claude Code recorded, so the wait for your OK is not in its time. Without that
  // record (older versions, and some calls of a few seconds), the call's own time stands in.
  const out = [];
  for (const e of evs) {
    if (e.k !== 'tool' || e.t > t) continue;
    const r = res.get(e.id), t0 = gos.get(e.id) ?? e.t;
    if (e.bg) {
      const end = ends.get(e.id), stop = r?.task && stops.get(r.task), stopped = stop && res.get(stop.id)?.ok ? res.get(stop.id) : null;
      const status = end ? ({ completed: 'done', failed: 'failed' }[end.status] || 'stopped') : stopped ? 'stopped' : r && !r.ok ? 'failed' : 'running';
      out.push({ id: e.id, bg: true, monitor: e.n === 'Monitor', title: e.s, cmd: e.d || e.s, t0, t1: end?.t ?? stopped?.t ?? (r && !r.ok ? r.t : null),
        status, summary: end ? end.s + (end.ev ? ` ${end.ev}` : '') : r && !r.ok ? r.s : '', events: events.get(e.id) || [] });
    } else if (SHELL.test(e.n)) {
      const end = r ? r.t : null;
      if ((end ?? t) - t0 < 5000 || (end != null && t - end > lingerMs)) continue;
      out.push({ id: e.id, bg: false, title: e.s, cmd: e.d || e.s, t0, t1: end, status: end == null ? 'running' : r.ok ? 'done' : 'failed', out: r?.s || '', events: [] });
    }
  }
  return out;
}
function attachProcs(nodes, edges, owner, procs, clockNow, flashMs, ownerWorking) {
  for (const p of procs.slice(-6)) {
    const node = { key: `p:${owner.key}:${p.id}`, kind: 'proc', depth: owner.depth + 1, children: [], p, clockNow, owner,
      status: { running: 'working', done: 'done', failed: 'error', stopped: 'stalled' }[p.status] };
    owner.children.push(node);
    nodes.push(node);
    const run = p.status === 'running', back = !run && p.t1 != null && clockNow - p.t1 < flashMs;
    edges.push({ from: owner.key, to: node.key, label: run ? (p.bg && ownerWorking ? 'in the background' : 'waiting for it') : '',
      cls: run ? 'flow' : back ? (p.status === 'failed' ? 'fail' : 'back') : 'done' });
  }
}
// Hangs an agent's tools under it. A call in flight lights the line; a result flashes back, red when it failed.
function attachTools(nodes, edges, owner, evs, t, working, clockNow, flashMs) {
  owner.tools = [];
  for (const g of toolGroups(evs, t).slice(0, 8)) {
    const live = g.open > 0 && working && !g.lastRes, failed = g.lastRes && !g.lastRes.ok;
    const flash = !live && clockNow - (g.lastRes ? g.lastRes.t : g.last.t) < flashMs;
    const node = { key: `t:${owner.key}:${g.key}`, kind: 'tool', owner, g, evs, status: live ? 'working' : failed ? 'error' : 'done', flash };
    owner.tools.push(node);
    nodes.push(node);
    edges.push({ from: owner.key, to: node.key, vertical: true, cls: live ? 'flow' : flash ? (failed ? 'fail' : 'back') : 'tool' });
  }
}
function turnOf(evs) { let i = evs.length - 1; while (i > 0 && !isRunStart(evs[i])) i--; return evs.slice(Math.max(0, i)); }

// ---------- live connection ----------
function connect() {
  const es = new EventSource('/events');
  es.onopen = () => { const l = $('#connLamp'); if (l) { l.classList.remove('off'); l.title = 'Connected'; } };
  es.onerror = () => { const l = $('#connLamp'); if (l) { l.classList.add('off'); l.title = 'Disconnected. Retrying…'; } };
  es.onmessage = e => { for (const op of JSON.parse(e.data)) apply(op); };
}
const inTree = id => { let x = S.agents.get(id); for (let i = 0; x && i < 8; i++) { if (x.id === S.sel) return true; x = S.agents.get(x.parentId); } return false; };
function apply(op) {
  if (op.op === 'usage') { S.usage = op.u; return paintUsage(); }
  if (op.op === 'remove') {
    const affected = S.sel === op.id || inTree(op.id) || S.hist?.agents.has(op.id) || (S.hist?.loading && S.sel?.startsWith('o:'));
    S.agents.delete(op.id);
    S.events.delete(op.id);
    S.full.delete(op.id);
    S.pat = null;
    for (const el of [$('#patterns'), $('#home'), $('#panel'), $('#runs')]) el.innerHTML = el._html = '';
    for (const el of nodeEls.values()) el.remove();
    nodeEls.clear();
    S.last = S.graphKey = null;
    if (affected) open(S.sel === op.id ? null : S.sel);
    if (S.view === 'patterns') loadPatterns(false);
    invalidate(...ALL);
    return;
  }
  if ((op.op === 'snap' || op.op === 'provider') && S.openCode !== op.openCode) {
    S.openCode = op.openCode;
    S.pat = null;
    if (S.view === 'patterns') loadPatterns(false);
  }
  if (op.op === 'snap') {
    S.agents = new Map(op.agents.map(a => [a.id, a]));
    S.events = new Map(Object.entries(op.events));
    S.full.clear();
    if (S.sel && !S.agents.has(S.sel)) open(null);
    else if (S.sel) { loadFull(S.sel); loadHistory(S.sel); }
    S.graphKey = null;
    invalidate(...ALL);
    updateTitle();
  } else if (op.op === 'agent') {
    const before = S.agents.get(op.a.id)?.status;
    S.agents.set(op.a.id, op.a);
    if (op.a.id === S.sel && before === 'working' && op.a.status !== 'working') { clearTimeout(S.histT); S.histT = setTimeout(() => loadHistory(S.sel), 1000); }
    soon('side', 'top', 'home');
    updateTitle();
    if (S.sel && inTree(op.a.id)) soon('canvas', 'panel', 'runs');
  } else if (op.op === 'ev') {
    const previous = S.events.get(op.id) || [];
    const list = op.replace ? [] : previous;
    list.push(...op.evs);
    if (!op.replace && list.length > 400) list.splice(0, list.length - 400);
    S.events.set(op.id, list);
    if (S.sel && inTree(op.id)) {
      soon('canvas', 'panel');
      // A new prompt is a new run: refresh the history behind the timeline.
      if (op.id === S.sel && op.evs.some(e => isRunStart(e) && (!op.replace || e.t > (previous.at(-1)?.t || 0)))) { clearTimeout(S.histT); S.histT = setTimeout(() => loadHistory(S.sel), 1500); }
    }
  }
}
function computeKids() {
  S.kids = new Map();
  for (const a of S.agents.values()) if (a.parentId && S.agents.has(a.parentId)) { if (!S.kids.has(a.parentId)) S.kids.set(a.parentId, []); S.kids.get(a.parentId).push(a); }
}
function frame() {
  raf = 0;
  computeKids();
  if (dirty.top) renderTop();
  if (dirty.side) renderSide();
  if (dirty.home && !S.sel) renderHome();
  if (dirty.canvas && S.sel) renderCanvas();
  if (dirty.runs && S.sel) renderRuns();
  if (dirty.panel) renderPanel();
  if (dirty.patterns) renderPatterns();
}
const loading = new Set();
async function loadFull(id) {
  if (loading.has(id)) return;
  loading.add(id);
  try { await readLive(S, id, getJSON); soon('canvas', 'panel'); }
  catch {} finally { loading.delete(id); }
}

// ---------- runs: every prompt you sent, from the session's full history ----------
async function loadHistory(sid) {
  const pending = readHistory(S, sid, getJSON);
  invalidate('runs');
  const history = await pending;
  if (!history || S.hist !== history) return;
  if (!history.error && !sid.startsWith('o:')) loadReport(sid);
  if (!history.error && sid.startsWith('c:')) loadUsage(sid);
  if (S.wantRun && !history.error) {
    const { t, runT = t } = S.wantRun, runs = history.runs;
    let i = runs.length - 1;
    while (i > 0 && runs[i].t0 > runT) i--;
    S.wantRun = null;
    if (runs[i]) { openRun(i); S.replay.t = clamp(t - 1500, runs[i].t0, runs[i].t1); }
  }
  invalidate('runs', 'canvas');
}
async function loadUsage(sid) {
  try {
    const rows = await getJSON(`/api/usage/${encodeURIComponent(sid)}`);
    if (S.sel === sid) { S.used = { id: sid, rows }; invalidate('panel'); if (S.run != null) renderLanes(); }
  } catch {}
}
async function loadReport(sid) {
  if (S.reportLoading === sid) return;
  S.reportLoading = sid;
  try {
    const r = await getJSON(`/api/report/${encodeURIComponent(sid)}`);
    if (S.sel === sid) { S.report = r; invalidate('top', 'panel', 'runs', 'canvas'); if (S.run != null) renderLanes(); }
  } catch {} finally { if (S.reportLoading === sid) S.reportLoading = null; }
}
function renderRuns() {
  dirty.runs = false;
  const el = $('#runs'), H = S.hist;
  const a = S.agents.get(S.sel);
  const live = `<button class="rchip live${S.run == null ? ' sel' : ''}" data-run="live" title="What is happening now"><span class="lamp" data-status="${a ? effective(a) : ''}"></span><b>Live</b></button>`;
  let html = `<span class="label">Runs</span>`;
  if (H?.warning) html += `<span class="label">${esc(H.warning)}</span>`;
  if (!H || (H.loading && !H.runs.length)) html += '<span class="label">Loading the history…</span>';
  else if (H.error) html += `<span class="label">${esc(H.error)}</span>`;
  else if (!H.runs.length) html += '<span class="label">No runs yet</span>';
  else html += H.runs.map(r => `<button class="rchip${S.run === r.i ? ' sel' : ''}" data-run="${r.i}" title="${esc(cut(r.prompt, 300) + (S.report?.id === S.sel && S.report.runs[r.i] ? `\n${runLine(S.report.runs[r.i])}` : ''))}"><b><span>${clock(r.t0)}</span><span>${r.i === H.runs.length - 1 && a && effective(a) === 'working' ? 'running now' : dur(r.t1 - r.t0)}</span>${r.helpers ? `<span>${plural(r.helpers, 'helper')}</span>` : ''}</b><span>${esc(cut(r.prompt, 60) || 'Run')}</span></button>`).join('');
  html += live;
  if (el._html !== html) {
    const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 30;
    el.innerHTML = html; el._html = html;
    const sel = el.querySelector('.rchip.sel');
    if (S.run != null && sel) sel.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    else if (atEnd || !el._scrolled) { el.scrollLeft = el.scrollWidth; el._scrolled = true; }
  }
}
function openRun(i) {
  const keep = S.node === 'report' ? 'report' : null;
  if (i == null) { S.run = null; S.replay = null; S.node = keep; S.graphKey = null; return invalidate(...ALL); }
  const r = S.hist?.runs[i];
  if (!r) return;
  const len = r.t1 - r.t0, speed = [1, 2, 4, 8, 16, 32, 64, 128, 256].find(v => len / v <= 25e3) || 256;
  S.run = i; S.node = keep; S.graphKey = null;
  S.replay = { t: r.t0, t0: r.t0, t1: r.t1, playing: true, speed };
  replayLast = 0;
  playRaf ||= requestAnimationFrame(playLoop);
  renderMarks(r);
  renderLanes();
  invalidate(...ALL);
}
let playRaf = 0, replayLast = 0;
function playLoop(ts) {
  playRaf = 0;
  const R = S.replay;
  if (!R) return;
  if (R.playing) { R.t = Math.min(R.t1, R.t + (replayLast ? ts - replayLast : 0) * R.speed); if (R.t >= R.t1) R.playing = false; }
  replayLast = ts;
  invalidate('canvas');
  if (ts - (S.panelAt || 0) > 300) { S.panelAt = ts; invalidate('panel'); }
  renderPlayer();
  if (R.playing) playRaf = requestAnimationFrame(playLoop);
}
function renderPlayer() {
  const R = S.replay;
  $('#player').hidden = !R;
  $('#lanes').hidden = !R;
  if (!R) return;
  $('#rpPlay').innerHTML = R.playing ? ICON.pause : ICON.play;
  if (document.activeElement !== $('#rpScrub')) $('#rpScrub').value = Math.round((R.t - R.t0) / Math.max(1, R.t1 - R.t0) * 1000);
  $('#rpTime').textContent = `${mmss(R.t - R.t0)} / ${mmss(R.t1 - R.t0)}`;
  const pct = `${((R.t - R.t0) / Math.max(1, R.t1 - R.t0) * 100).toFixed(2)}%`, lp = $('#lanePos'), cx = $('#lanes')._ctx;
  $('#rpFill').style.width = pct;
  if (lp) lp.style.left = pct;
  const sc = $('#scrub'), ln = $('#lanes'), tl = `${sc.offsetLeft}px`, tr = `${$('#player').clientWidth - sc.offsetLeft - sc.offsetWidth}px`;
  if (ln.style.getPropertyValue('--tl') !== tl) ln.style.setProperty('--tl', tl);
  if (ln.style.getPropertyValue('--tr') !== tr) ln.style.setProperty('--tr', tr);
  if (cx && $('#laneCtx')) {
    let c = 0; for (const e of cx.uses) { if (e.t > R.t) break; c = e.c; }
    $('#laneCtx').textContent = c ? `Context of the last response: ${kfmt(c)} tokens` : '';
  }
  if (cx?.used && $('#lnCpu')) {
    const u = cx.used.find(([t, ms]) => t - ms <= R.t && R.t <= t);
    $('#lnCpu').textContent = u ? `CPU ${cpuPct(u[2], u[1])}` : 'CPU: no reading';
    $('#lnRam').textContent = u ? `RAM ${ram(u[3])}` : 'RAM: no reading';
  }
  $('#rpSpeed').value = String(R.speed);
}
// Little ticks above the scrubber: one per action, so you can see where the busy moments are.
function renderMarks(r) {
  const span = Math.max(1, r.t1 - r.t0), out = [];
  const add = (evs, cls) => { for (const e of evs) if ((e.k === 'tool' || e.k === 'user') && e.t >= r.t0 && e.t <= r.t1) out.push(`<i class="${e.k === 'user' ? 'u' : cls}" style="left:${((e.t - r.t0) / span * 100).toFixed(2)}%"></i>`); };
  for (const [id, steps] of r.steps) add(steps, id === S.sel ? '' : 'h');
  $('#marks').innerHTML = out.slice(0, 1500).join('');
}
// Above the scrubber: the run's numbers, its lead's context over time, and markers for what a dev looks for.
function runLine(R) {
  return `${kfmt(R.tokens.in)} tokens in, ${kfmt(R.tokens.out)} out`;
}
// What the lead agent had open at each moment of a run, from its timestamps: a tool call (from call to answer), a helper, or a question to you.
const ACT = { tools: 'Tool call open', helpers: 'Helper at work', answers: 'Waiting for your answer', rest: 'Nothing open' };
function activityOf(evs, t0, t1, helperSpans = []) {
  const res = new Map(), by = { tools: [], helpers: [], answers: [] };
  // Helpers started in the background return their call at once: their own first and last lines say when they worked.
  for (const [a, b] of helperSpans) if (b > t0 && a < t1) by.helpers.push([Math.max(a, t0), Math.min(b, t1)]);
  for (const e of evs) if (e.k === 'tres') res.set(e.id, e);
  for (const e of evs) {
    if (e.k !== 'tool' || e.t < t0 || e.t > t1) continue;
    const r = res.get(e.id);
    if (!r || r.t > t1) continue; // no answer in this run: its length is not known
    const cat = e.n === 'Agent' || e.n === 'Task' ? 'helpers' : e.n === 'AskUserQuestion' || e.n === 'ExitPlanMode' ? 'answers' : 'tools';
    if (r.t > e.t) by[cat].push([e.t, r.t]);
  }
  const merge = iv => { const out = []; for (const [a, b] of iv.sort((x, y) => x[0] - y[0])) { const l = out[out.length - 1]; if (l && a <= l[1]) l[1] = Math.max(l[1], b); else out.push([a, b]); } return out; };
  const segs = {}; for (const k in by) segs[k] = merge(by[k]);
  const len = iv => iv.reduce((n, [a, b]) => n + b - a, 0), total = {};
  for (const k in segs) total[k] = len(segs[k]);
  total.rest = Math.max(0, t1 - t0 - len(merge(Object.values(segs).flat().map(x => [...x]))));
  return { segs, total };
}
const MARKS = { cmp: ['◆', 'compaction'], fail: ['!', 'call failed'], block: ['✕', 'blocked or refused'], you: ['●', 'you approved or answered'], retry: ['↻', 'network retry'], hook: ['⚙', 'hook over 1 s or failed'], miss: ['◌', 'cache miss'], skill: ['✦', 'skill loaded'], pr: ['⚑', 'pull request'], file: ['✎', 'file changed on disk, not by this agent'] };
function renderLanes() {
  const el = $('#lanes'), H = S.hist, r = S.run != null && H?.runs[S.run];
  el.hidden = !r;
  if (!r) { el.innerHTML = ''; el._ctx = null; return; }
  const span = Math.max(1, r.t1 - r.t0), at = t => ((t - r.t0) / span * 100).toFixed(2);
  const team = [S.sel, ...r.team], tools = new Map(), marks = [], count = {};
  for (const id of team) for (const e of r.steps.get(id)) if (e.k === 'tool') tools.set(e.id, e);
  const add = (t, kind, text) => { count[kind] = (count[kind] || 0) + 1; marks.push(`<button class="mk ${kind}" data-seek="${t}" style="left:${at(t)}%" title="${esc(`+${mmss(t - r.t0)}  ${text}`)}">${MARKS[kind][0]}</button>`); };
  for (const id of team) for (const e of r.steps.get(id)) {
    if (e.t < r.t0 || e.t > r.t1) continue;
    const tool = e.k === 'tres' && tools.get(e.id), what = tool ? describe(tool.n, tool.s, tool.desc) : '';
    if (e.cmp) add(e.t, 'cmp', noticeText(e));
    else if (e.k === 'tres' && e.deny) add(e.t, 'block', `${DENIED[e.deny] || 'blocked'}: ${what}`);
    else if (e.k === 'tres' && !e.ok) add(e.t, 'fail', `Failed: ${what}${e.s ? `. ${cut(e.s, 120)}` : ''}`);
    else if (e.k === 'tres' && e.by === 'you' && !/^(AskUserQuestion|ExitPlanMode)$/.test(tool?.n || '')) add(e.t, 'you', `You approved: ${what}`);
    else if (e.k === 'tool' && (e.n === 'AskUserQuestion' || e.n === 'ExitPlanMode')) add(e.t, 'you', e.n === 'ExitPlanMode' ? 'Asked you to approve a plan' : 'Asked you a question');
    else if (e.retry) add(e.t, 'retry', noticeText(e));
    else if (e.k === 'hook' && (e.ms >= 1000 || e.ok === false)) add(e.t, 'hook', `Hook ${e.s} ${e.ok === false ? 'failed' : `took ${lat(e.ms)}`}`);
    else if (e.k === 'miss') add(e.t, 'miss', `Cache miss reported (${(e.why || 'reason not recorded').replace(/_/g, ' ')}): ${e.n.toLocaleString('en')} tokens were not in the cache`);
    else if (e.k === 'skill') add(e.t, 'skill', `Loaded the ${e.s} skill`);
    else if (e.k === 'pr') add(e.t, 'pr', e.s);
    else if (e.k === 'uedit') add(e.t, 'file', noticeText(e));
  }
  const spans = r.team.map(id => {
    const steps = r.steps.get(id);
    return [steps[0].t, helperEnd(steps, H.agents.get(id)?.engine === 'opencode')];
  });
  const lead = r.steps.get(S.sel), act = activityOf(lead, r.t0, r.t1, spans);
  const band = ['tools', 'helpers', 'answers'].flatMap(k => act.segs[k].map(([a, b]) => `<i class="seg ${k}" style="left:${at(a)}%;width:${Math.max(0.15, (b - a) / span * 100).toFixed(2)}%"></i>`)).join('');
  const legendAct = ['tools', 'helpers', 'answers', 'rest'].filter(k => act.total[k] >= 1000)
    .map(k => `<span><i class="sw ${k}"></i>${ACT[k]} ${dur(act.total[k])}</span>`).join('');
  const legendMk = Object.keys(MARKS).filter(k => count[k]).map(k => `<span><b class="mk-s ${k}">${MARKS[k][0]}</b>${MARKS[k][1]}${count[k] > 1 ? ` (${count[k]})` : ''}</span>`).join('');
  const uses = lead.filter(e => e.k === 'use' && e.t >= r.t0 && e.t <= r.t1);
  const U = usedIn(r.t0, r.t1);
  el._ctx = { uses, used: U?.rows };
  const R = S.report?.id === S.sel ? S.report.runs[r.i] : null;
  el.innerHTML = `<div class="ln-head"><span class="ln-chip">${dur(r.t1 - r.t0)}</span>${R ? `<span class="ln-chip">${esc(runLine(R))}</span>` : ''}<span class="ln-now" id="laneCtx"></span>${R ? `<button class="ghost" data-act="copy-run" data-i="${r.i}" title="Copy this run's summary as Markdown, for a PR or a ticket">Copy summary</button>` : ''}</div>
    <div class="ln-body"><div class="ln-tracks"><div class="ln-band" title="What the lead agent had open at each moment, from its timestamps">${band}</div>${marks.length ? `<div class="ln-marks">${marks.slice(0, 400).join('')}</div>` : ''}${U ? useLane(U.rows, r, u => u[2] / u[1], `CPU, highest reading ${U.topCpu}. ${CPU_NOTE}`, 'cpu') + useLane(U.rows, r, u => u[3], `RAM, highest reading ${U.topRam}. ${RAM_NOTE}`, 'ram') : ''}<i class="ln-pos" id="lanePos"></i></div>
      <div class="ln-labels"><span>Activity</span>${marks.length ? '<span>Events</span>' : ''}${U ? '<span class="tall" id="lnCpu"></span><span class="tall" id="lnRam"></span>' : ''}</div></div>
    <div class="ln-legend">${legendAct}${legendAct ? '<span class="ln-sep"></span>' : ''}${legendMk || '<span>Nothing to flag in this run</span>'}${!U && S.used?.id === S.sel ? '<span class="ln-sep"></span><span>CPU and RAM were not recorded for this run</span>' : ''}</div>`;
  renderPlayer();
}
async function copyRun(i) {
  const R = S.report?.runs[i], a = S.agents.get(S.sel);
  if (!R) return toast('The numbers of this run are still being read.');
  const T = R.time, n = (x, one, many) => `${x} ${x === 1 ? one : many}`;
  const times = [T.toolCalls >= 1000 && `tool calls open ${dur(T.toolCalls)}`, T.helpers >= 1000 && `helpers at work ${dur(T.helpers)}`, T.answers >= 1000 && `waiting for your answer ${dur(T.answers)}`, T.hooks >= 1000 && `hooks ${lat(T.hooks)}`].filter(Boolean);
  const U = usedIn(R.t0, R.t1);
  const cmp = R.context.compactions.length, blocked = R.decisions.blocked.length;
  const events = [cmp && n(cmp, 'compaction', 'compactions'), blocked && `${blocked} blocked or refused`, R.retries && n(R.retries, 'network retry', 'network retries')].filter(Boolean);
  const md = [`**${title(a)}**: run of ${day(R.t0)} at ${clock(R.t0)}, ${dur(R.t1 - R.t0)}`, `> ${cut(R.prompt, 200)}`, '',
    ...(times.length ? [`- Time: ${times.join(', ')}`] : []),
    `- Work: ${n(R.actions, 'action', 'actions')}, ${n(R.helpers, 'helper', 'helpers')}`,
    `- Tokens: ${R.tokens.in.toLocaleString('en')} in, ${R.tokens.out.toLocaleString('en')} out`,
    ...(U ? [`- CPU ${U.avgCpu} on average, highest ${U.topCpu}; RAM up to ${U.topRam}${U.part ? ` (recorded for ${U.part})` : ''}`] : []),
    ...(events.length ? [`- Events: ${events.join(', ')}`] : []), ...R.results.prs.map(p => `- Pull request: ${p.url}`)].join('\n');
  try { await navigator.clipboard.writeText(md); toast('Copied the run summary as Markdown.'); } catch { toast('Your browser did not allow copying.'); }
}
$('#rpScrub').addEventListener('input', e => { const R = S.replay; if (!R) return; R.playing = false; R.t = R.t0 + (+e.target.value / 1000) * (R.t1 - R.t0); renderPlayer(); invalidate('canvas', 'panel'); });
$('#rpSpeed').addEventListener('change', e => { if (S.replay) S.replay.speed = +e.target.value; });
function togglePlay() {
  const R = S.replay;
  if (!R) return;
  if (R.t >= R.t1) R.t = R.t0;
  R.playing = !R.playing; replayLast = 0;
  if (R.playing) playRaf ||= requestAnimationFrame(playLoop);
  renderPlayer();
}

// ---------- top bar ----------
// Since when a session waits for you: Claude Code's own status time, else the question it asked. 0: unknown.
function waitedSince(a) {
  if (a.term?.status === 'waiting' && a.term.since) return a.term.since;
  const evs = S.events.get(a.id) || [];
  for (let i = evs.length - 1; i >= 0; i--) if (evs[i].k === 'tool') return /^(AskUserQuestion|ExitPlanMode)$/.test(evs[i].n) ? evs[i].t : 0;
  return 0;
}
const waitKey = a => waitedSince(a) || a.lastTs; // the longest wait first
// In the header: how many sessions wait for you. Each click opens the next one, in order of wait, then starts over.
const waitingAll = () => [...S.agents.values()].filter(a => isTop(a) && effective(a) === 'waiting').sort((x, y) => waitKey(x) - waitKey(y));
// Set outside the redraw: browsers pause redraws in a background tab, and that is where the count matters.
function updateTitle() { const n = waitingAll().length; document.title = n ? `(${n}) Patchbay` : 'Patchbay'; }
function needsBtn(onHome) {
  const all = waitingAll();
  const here = all.findIndex(a => a.id === S.sel), next = all[(here + 1) % all.length];
  if (onHome || !next || next.id === S.sel) return ''; // none, or only the one you are on
  const tip = all.map(a => { const t = waitedSince(a); const w = Date.now() - t; return `${a.id === S.sel ? '(open) ' : ''}${title(a)}${t ? `, waiting ${w < 60e3 ? 'under 1 min' : dur(w)}` : ''}`; }).join('\n');
  return `<button class="needs-btn" data-open="${esc(next.id)}" title="${esc(`Opens ${title(next)}\n\n${tip}`)}"><span class="lamp" data-status="waiting"></span>${all.length} need${all.length === 1 ? 's' : ''} you</button>`;
}
function renderTop() {
  dirty.top = false;
  const brand = '<button class="brand" data-act="home" title="All agents"><span class="brand-lamp" id="connLamp"></span>Patchbay</button>';
  const a = S.sel && S.agents.get(S.sel);
  const n = S.pat?.data ? ['relearn', 'corrections', 'failures', 'prompts'].reduce((k, x) => k + S.pat.data[x].length, 0) : 0;
  const patBtn = `<button class="ghost" data-act="patterns" title="What your agents keep redoing across sessions (P)">Patterns${n ? ` <span class="n">${n}</span>` : ''}</button>`;
  let html;
  const needs = needsBtn(S.view !== 'patterns' && !a);
  if (S.view === 'patterns') {
    html = `${brand}<span class="crumb">/</span><span class="top-title">Patterns</span><span class="grow"></span><span class="meta">Across your sessions of the last ${S.pat?.data?.days || 60} days</span>${needs}`;
  } else if (a) {
    const team = teamOf(a), busy = [a, ...team].filter(x => display(x) === 'working').length, st = effective(a), r = S.run != null && S.hist?.runs[S.run];
    html = `${brand}<span class="crumb">/</span><span class="top-title" title="${esc(title(a))}">${esc(title(a))}</span>
      ${r ? `<span class="pill replaying"><span class="lamp" data-status="waiting"></span>Replaying the run of ${clock(r.t0)}</span>`
        : `<span class="pill" data-status="${st}"><span class="lamp" data-status="${st}"></span>${team.length ? `Team of ${team.length + 1} agents${busy ? `, ${busy} working` : ''}` : st === 'working' ? 'Working alone' : 'Works alone'}</span>`}
      <span class="grow"></span><span class="meta">${esc(base(a.cwd))}, last active ${ago(a.lastTs)}</span>
      ${vitals(a)}${r ? '<button data-run="live">Back to live</button>' : `${a.term ? termBtn(a) : ''}${patBtn}`}${needs}`;
  } else {
    const working = [...S.agents.values()].filter(isTop).filter(x => effective(x) === 'working').length;
    html = `${brand}<span class="crumb">/</span><span class="top-title">All agents</span><span class="grow"></span><span class="meta">${plural(working, 'session')} working right now</span>${patBtn}`;
  }
  const top = $('#top');
  if (top._html !== html) { top.innerHTML = html; top._html = html; paintUsage(); }
}

// ---------- sidebar ----------
function renderSide() {
  dirty.side = false;
  const q = S.filter.trim().toLowerCase();
  const sessions = [...S.agents.values()].filter(isTop).filter(a => !q || `${a.title} ${a.cwd} ${a.lastText}`.toLowerCase().includes(q));
  const recent = sessions.filter(a => ['working', 'waiting'].includes(effective(a)) || Date.now() - a.lastTs < 3 * 3600e3);
  const shown = S.showOlder || q ? sessions : recent;
  const needs = shown.filter(a => effective(a) === 'waiting').sort((x, y) => waitKey(x) - waitKey(y));
  const groups = new Map(), ids = [];
  for (const a of shown) { if (needs.includes(a)) continue; const k = a.cwd || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(a); }
  const row = a => {
    ids.push(a.id);
    const st = effective(a), team = teamOf(a).length;
    const detail = st === 'working' || st === 'waiting' ? cut(sentence(a), 60) : team ? `Team of ${team + 1} agents` : '';
    const sub = [a.engine === 'opencode' && 'OpenCode', detail].filter(Boolean).join(' · ');
    return `<button class="srow${S.sel === a.id ? ' sel' : ''}" data-open="${esc(a.id)}" data-status="${st}" aria-label="${esc(`${title(a)}, ${STATUS_WORD[st] || st}`)}"><span class="lamp"></span><span><span class="s-title">${esc(title(a))}</span>${sub ? `<span class="s-sub">${esc(sub)}</span>` : ''}${useSpan(a)}</span><time>${agoShort(a.lastTs)}</time></button>`;
  };
  let html = '';
  if (needs.length) html += `<div class="g-head needs">Needs you <span class="n">${needs.length}</span></div>${needs.map(row).join('')}`;
  const order = [...groups].sort((x, y) => Math.max(...y[1].map(a => a.lastTs)) - Math.max(...x[1].map(a => a.lastTs)));
  for (const [cwd, list] of order) {
    const closed = S.closed.has(cwd) && !q;
    html += `<button class="p-head" data-proj="${esc(cwd)}" aria-expanded="${!closed}" title="${esc(cwd)}"><i class="proj-dot" style="--pc:${projColor(cwd)}"></i>${esc(base(cwd) || 'No folder')}<span class="n">${list.length}</span><span class="chev" aria-hidden="true"></span></button>`;
    if (!closed) html += list.sort((x, y) => y.lastTs - x.lastTs).map(row).join('');
  }
  if (!shown.length) html += `<p class="side-empty">${q ? 'No session matches.' : 'No session in the last 3 hours.'}</p>`;
  if (!q && sessions.length > recent.length) html += `<button class="ghost side-more" data-act="older">${S.showOlder ? 'Hide older sessions' : `Show ${plural(sessions.length - recent.length, 'older session')}`}</button>`;
  S.order = ids; // the rows as drawn, so the arrow keys follow what you see
  const el = $('#sideList');
  if (el._html !== html) { const top = el.scrollTop; el.innerHTML = html; el._html = html; el.scrollTop = top; paintUsage(); }
}

// ---------- home: everything at a glance ----------
function renderHome() {
  dirty.home = false;
  const tops = [...S.agents.values()].filter(isTop);
  const needs = tops.filter(a => effective(a) === 'waiting').sort((x, y) => waitKey(x) - waitKey(y)), working = tops.filter(a => effective(a) === 'working');
  const recent = tops.filter(a => !needs.includes(a) && !working.includes(a) && Date.now() - a.lastTs < 3 * 3600e3).sort((x, y) => y.lastTs - x.lastTs).slice(0, 9);
  const tile = a => { const st = effective(a), team = teamOf(a).length; return `<button class="tile" data-open="${esc(a.id)}" data-status="${st}"><h3><span class="lamp" data-status="${st}"></span>${esc(cut(title(a), 60))}</h3><p>${esc(cut(sentence(a), 140))}</p><span class="meta">${esc(base(a.cwd))}${team ? `, team of ${team + 1}` : ''}, ${ago(a.lastTs)}</span>${useSpan(a)}</button>`; };
  const html = `<h1>Your agents</h1><p>Claude Code, Codex and OpenCode sessions on this computer, live. Pick one to see its agents as a graph: who started whom, and what each is doing right now. Every prompt you send becomes a run you can replay.</p>
    ${needs.length ? `<h2 class="needs">Needs you</h2><div class="tiles">${needs.map(tile).join('')}</div>` : ''}
    <h2 class="working">Working now</h2>${working.length ? `<div class="tiles">${working.map(tile).join('')}</div>` : '<p class="calm">No agent is working right now.</p>'}
    ${recent.length ? `<h2>Recently</h2><div class="tiles">${recent.map(tile).join('')}</div>` : ''}`;
  const el = $('#home');
  if (el._html !== html) { el.innerHTML = html; el._html = html; paintUsage(); }
}

// ---------- patterns: what your agents keep redoing across sessions ----------
const day = t => new Date(t).toLocaleDateString();
function showPatterns() {
  open(null, 'patterns');
  if (!S.pat?.data && !S.pat?.loading) loadPatterns(false);
  $('#patterns').scrollTop = 0;
}
async function loadPatterns(fresh) {
  const request = S.pat = { loading: true, data: S.pat?.data };
  invalidate('patterns', 'top');
  try { request.data = await getJSON(`/api/patterns${fresh ? '?fresh=1' : ''}`); }
  catch (e) { request.error = e.message; }
  request.loading = false;
  invalidate('patterns', 'top');
}
// Opens the session behind a piece of evidence and replays the run where it happened.
async function goEvidence(sid, t, runT) {
  if (!S.agents.has(sid)) {
    const pat = S.pat;
    try {
      const a = await getJSON(`/api/session/${encodeURIComponent(sid)}`);
      if (S.pat !== pat && !S.agents.has(sid)) return;
      S.agents.set(a.id, a);
    }
    catch (e) { S.pat = { ...S.pat, error: e.message }; return invalidate('patterns'); }
  }
  open(sid, null, { t, runT });
}
async function copyCorrections(btn) {
  const c = S.pat?.data?.corrections.find(x => x.cwd === btn.dataset.key);
  if (!c) return;
  try { await navigator.clipboard.writeText(c.items.map(e => `- ${e.text}`).join('\n')); btn.textContent = 'Copied'; }
  catch { btn.textContent = 'Copy failed: your browser blocked the clipboard'; }
  setTimeout(() => { btn.textContent = 'Copy them as a list'; }, 2000);
}
const instructionFiles = p => p.hasOpenCode ? 'CLAUDE.md or AGENTS.md' : 'CLAUDE.md';
function failFix(err, files) {
  const m = /command not found: (\S+)/.exec(err);
  if (/no matches found/.test(err)) return `Your shell is zsh, where a glob that matches nothing is an error. One line in ${files} fixes it: "Quote globs in shell commands."`;
  if (m) return `<code>${esc(m[1])}</code> isn't installed on this computer. Tell the agents what to use instead, in ${files}.`;
  if (/No module named/.test(err)) return `A Python package is missing from the environment the agents use. Say in ${files} how to activate the right one.`;
  return `The agents lack one fact here: the folder, the tool or the flag. Write it once in ${files} and every session gets it.`;
}
function renderPatterns() {
  dirty.patterns = false;
  if (S.view !== 'patterns') return;
  const P = S.pat || {}, d = P.data;
  const evRow = (e, detail) => `<button class="pt-ev" data-ev="${esc(e.sid)}|${e.t}|${e.runT ?? e.t}" title="Replay this moment"><time>${day(e.t)} ${clock(e.t)}</time><span class="pt-ev-main"><span class="pt-ev-text">${esc(e.text)}</span>${detail ? `<span class="pt-ev-detail">${esc(detail)}</span>` : ''}</span><span class="pt-ev-sess">${esc(cut(e.title, 48))}</span></button>`;
  const evList = (key, items, detail, n = 3) => {
    const all = S.patMore.has(key), shown = all ? items : items.slice(0, n);
    return `<div class="pt-evs">${shown.map(e => evRow(e, detail(e))).join('')}</div>${items.length > n ? `<button class="ghost pt-more" data-act="pt-more" data-key="${esc(key)}">${all ? 'Show fewer' : `Show ${items.length - n} more`}</button>` : ''}`;
  };
  const art = (cwd, head, body) => `<article class="pt" style="--pc:${cwd ? projColor(cwd) : 'var(--line)'}"><h3>${head}</h3>${body}</article>`;
  const facts = list => `<ul class="pt-facts">${list.filter(Boolean).map(f => `<li>${f}</li>`).join('')}</ul>`;
  const fix = html => `<p class="pt-fix"><b>What to do</b><span>${html}</span></p>`;
  let html = `<header class="pt-head"><div><h1>Patterns</h1><p>What your agents keep redoing from one session to the next. Every line below is evidence: click it to replay that moment. Patchbay only reads, so the fixes are yours to make.</p></div>
    <button data-act="patterns-refresh"${P.loading ? ' disabled' : ''}>${P.loading ? 'Reading…' : 'Read again'}</button></header>`;
  if (P.error || d?.warning) html += `<p class="pt-error">${esc(P.error || d.warning)}</p>`;
  if (!d) {
    html += P.loading ? '<p class="pt-wait"><span class="lamp" data-status="working"></span>Reading your sessions…</p>' : '';
  } else {
    html += `<p class="pt-scope">${plural(d.scanned.sessions, 'session')}, ${plural(d.scanned.runs, 'run')} and about ${Math.round(d.scanned.hours)} h of agent work in the last ${d.days} days. Read ${ago(d.at)}, in ${(d.ms / 1000).toFixed(1)} s. Sessions in temporary folders (scripts, tests) are left out.</p>`;
    const relearn = d.relearn.map(p => {
      const md = p.instructionsMtime, cmp = p.before?.n >= 2 && p.after?.n >= 2 && Math.max(p.before.avg, p.after.avg) >= 5;
      const ev = [...p.scans.map(e => ({ ...e, d: `${e.min} min, ${plural(e.actions, 'action')}` })), ...p.explores.map(e => ({ ...e, d: `${e.reads} reads and searches` }))].sort((a, b) => b.t - a.t);
      return art(p.cwd, `Your agents re-learned ${esc(p.name)} in ${plural(p.sessions, 'session')}`,
        facts([p.scans.length && `You asked for a scan of the project ${plural(p.scans.length, 'time')}: <b>${p.minutes} min</b> of agent work and ${plural(p.actions, 'action')}.`,
          p.explores.length && `${plural(p.explores.length, 'session')} opened with 10 or more reads and searches.`,
          md ? `Its ${instructionFiles(p)} last changed on ${day(md)}${p.scansAfter ? `, and you still asked for ${plural(p.scansAfter, 'scan')} after that` : ''}.` : `This project has no ${instructionFiles(p)}, so every session starts from zero.`,
          cmp && `Reads and searches in a session's first run: ${p.before.avg} on average before that change, ${p.after.avg} after (${p.before.n} and ${p.after.n} sessions). An indication, not proof: sessions differ.`])
        + (p.files.length ? `<div class="pt-files"><span>Read again in ${p.files[p.files.length - 1][1]}+ sessions</span>${p.files.map(([f, n]) => `<code title="Read in ${n} sessions">${esc(f)}</code>`).join('')}</div>` : '')
        + fix(p.hasOpenCode ? 'Document the files agents keep reading and what each part is for in CLAUDE.md or AGENTS.md.'
          : !md ? 'Run <code>/init</code> once in this project, then add what the agents kept looking up.'
          : p.scansAfter ? 'Its CLAUDE.md is missing what the agents look for. Add what they kept reading and what each part is for.'
          : 'Check that its CLAUDE.md covers what the agents keep looking up.')
        + evList('r:' + p.cwd, ev, e => e.d));
    });
    const corr = d.corrections.map(c => art(c.cwd, `You corrected the agents ${plural(c.total, 'time')} in ${esc(c.name)}`,
      facts([`That's ${c.total} of your ${c.followups} follow-up prompts in this project (${Math.round(c.total / c.followups * 100)}%). Each one is something the first prompt didn't say.`])
      + fix(`Read them together: the ones that come back are rules. Put them in this project's ${instructionFiles(c)}, or say them in your first prompt. <button class="ghost pt-copy" data-act="pt-copy" data-key="${esc(c.cwd)}">Copy them as a list</button>`)
      + evList('c:' + c.cwd, c.items, e => e.prev ? `It had just said: ${plain(e.prev)}` : '', 4)));
    const fails = d.failures.map(f => art(f.cwd, `The same error came back in ${plural(f.sessions, 'session')} of ${esc(f.name)}`,
      `<pre class="pt-err">${esc(f.error)}</pre>` + facts([`${plural(f.times, 'failed command')}, from ${f.cmds.map(c => `<code>${esc(c)}</code>`).join(', ')}.`])
      + fix(failFix(f.error, instructionFiles(f))) + evList('f:' + f.cwd + f.error, f.items, e => e.error === f.error ? '' : e.error)));
    const prm = d.prompts.map(p => art('', `You sent this ${plural(p.count, 'time')} in ${plural(p.sessions, 'session')}`,
      `<blockquote>${esc(p.text)}</blockquote>` + facts([`In ${p.projects.map(esc).join(', ')}.`])
      + fix('Make it a skill or a slash command: one word, always the same, and it can carry what you usually add afterwards.') + evList('p:' + p.text, p.items, () => '')));
    const sec = (title, why, arts) => arts.length ? `<section class="pt-sec"><h2>${title}<span class="n">${arts.length}</span></h2><p class="pt-why">${why}</p>${arts.join('')}</section>` : '';
    html += sec('Re-learning the project', `Every new session starts from zero. When agents explore the same project again and again, what they look up belongs in its CLAUDE.md${d.relearn.some(p => p.hasOpenCode) ? ' or, for OpenCode, AGENTS.md' : ''}.`, relearn)
      + sec('What you keep correcting', 'A follow-up that sets the agent straight. Matched on how it starts ("no", "actually", "instead"…), so some may be false: judge them by reading.', corr)
      + sec('Errors that keep coming back', 'The same error in several sessions usually means the agents lack one fact about this computer or project.', fails)
      + sec('Prompts you keep sending', 'Long requests you type again and again.', prm);
    const none = [[relearn, 'projects being re-learned'], [corr, 'corrections'], [fails, 'repeated errors'], [prm, 'repeated prompts']].filter(([a]) => !a.length).map(([, w]) => w);
    if (none.length) html += `<p class="pt-none">Nothing repeats enough to be a pattern for ${none.join(', ')}.</p>`;
    if (d.toolbox) html += toolboxHtml(d.toolbox, d.days);
  }
  const el = $('#patterns');
  if (el._html !== html) { el.innerHTML = html; el._html = html; }
}

// What your sessions used and what it cost, with what is installed and never used.
function toolboxHtml(T, days) {
  const c = T.cost, more = (list, what, how) => list.length ? `<details class="pt-unused"><summary>${plural(list.length, what)} ${how} in these sessions</summary><p>${list.map(n => `<code>${esc(n)}</code>`).join(' ')}</p></details>` : '';
  const blocks = [
    c.sessions ? `<h3>What it cost</h3><p class="pt-why">${money(c.total)} over ${plural(c.sessions, 'session')}, as Claude Code recorded it when each one last closed: work done since in a session still open is not in it. Click a session to open it.</p>
      <div class="pt-cols">${table(['Project', 'Sessions', 'Cost'], c.projects.slice(0, 8).map(p => [esc(p.name), p.sessions, money(p.usd)]))}
      ${table(['Costliest sessions', 'Project', 'Cost'], c.top.map(s => [`<button class="ghost" data-ev="${esc(s.sid)}|${s.t}" title="Open this session">${esc(cut(s.title, 44))}</button>`, esc(s.name), money(s.usd)]))}</div>` : '',
    T.skills.length || T.unusedSkills.length ? `<h3>Skills</h3>${table(['Skill', 'Uses', 'Sessions', 'Projects'], T.skills.map(s => [esc(s.name), s.calls, s.sessions, esc(s.projects.join(', '))]))}${more(T.unusedSkills, 'listed skill', 'not called by an agent nor typed by you')}` : '',
    T.mcp.length || T.unusedServers.length ? `<h3>MCP servers</h3>${table(['Server', 'Calls', 'Failed', 'Usually takes'], T.mcp.map(m => [esc(m.label), m.calls, m.errors ? `<span class="bad">${m.errors}</span>` : '0', `${lat(m.medianMs)} ${m.timedFrom === 'start' ? 'once started' : 'from the call'}`]))}
      ${more(T.unusedServers, 'connected server', 'not called')}` : '',
    T.hooks.length ? `<h3>Hooks</h3>${table(['Hook', 'Runs', 'Usually takes', 'Longest', 'In all', 'Failed'], T.hooks.map(h => [esc(h.name), h.runs, lat(h.medianMs), lat(h.maxMs), dur(h.totalMs), h.failed ? `<span class="bad">${h.failed}</span>` : '0']))}` : '',
  ].filter(Boolean);
  return blocks.length ? `<section class="pt-sec pt-toolbox"><h2>Your toolbox</h2><p class="pt-why">What your sessions used, how it behaved, and what Claude Code recorded it cost. Calls by helpers count too. MCP servers are named after their tools when Claude Code names them by an id.</p>${blocks.join('')}</section>` : '';
}

// ---------- the graph ----------
const canvasEl = $('#canvas'), worldEl = $('#world'), nodesEl = $('#nodes'), edgesEl = $('#edges'), labelsEl = $('#labels');
const nodeEls = new Map();
const PORT_Y = 33;
const cam = (() => {
  const c = { x: 80, y: 80, k: 1 };
  let key = null, t = 0;
  const apply = () => {
    worldEl.style.transform = `translate(${c.x}px,${c.y}px) scale(${c.k})`;
    $('#zoomPct').textContent = `${Math.round(c.k * 100)}%`;
    clearTimeout(t); if (key) t = setTimeout(() => { localStorage[key] = JSON.stringify(c); }, 300);
  };
  const zoomAt = (cx, cy, f) => {
    const r = canvasEl.getBoundingClientRect(), mx = cx - r.left, my = cy - r.top, k = clamp(c.k * f, 0.2, 2);
    c.x = mx - (mx - c.x) * k / c.k; c.y = my - (my - c.y) * k / c.k; c.k = k; apply();
  };
  canvasEl.addEventListener('wheel', e => {
    if (e.target.closest('.dock')) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.01)); else { c.x -= e.deltaX; c.y -= e.deltaY; apply(); }
  }, { passive: false });
  return {
    c, zoomAt,
    load(k) { key = k; const s = localStorage[k]; if (s) { Object.assign(c, JSON.parse(s)); apply(); return true; } return false; },
    fit(boxes) {
      if (!boxes.length) return;
      const r = canvasEl.getBoundingClientRect(), pad = 70;
      const x0 = Math.min(...boxes.map(b => b.x)), y0 = Math.min(...boxes.map(b => b.y)), x1 = Math.max(...boxes.map(b => b.x + b.w)), y1 = Math.max(...boxes.map(b => b.y + b.h));
      c.k = clamp(Math.min((r.width - pad * 2) / (x1 - x0), (r.height - pad * 2 - 110) / (y1 - y0)), 0.3, 1);
      c.x = (r.width - (x1 - x0) * c.k) / 2 - x0 * c.k; c.y = (r.height - 110 - (y1 - y0) * c.k) / 2 - y0 * c.k; apply();
    },
    pan(e, onClick) {
      const sx = e.clientX, sy = e.clientY, cx = c.x, cy = c.y;
      canvasEl.classList.add('panning');
      const move = ev => { c.x = cx + ev.clientX - sx; c.y = cy + ev.clientY - sy; apply(); };
      const up = ev => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); canvasEl.classList.remove('panning'); if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) onClick?.(ev); };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    },
  };
})();

// Builds the picture: the prompt that started the current run, the lead agent, and its helpers to the right.
// Live: from what is happening now. Replay: as it was at moment t of the chosen run.
function graph(a) {
  const R = S.replay, r = R && S.hist?.runs[S.run], H = S.hist;
  const nodes = [], edges = [];
  if (r) {
    const you = { key: 'you', kind: 'you', depth: -1, children: [], text: r.prompt, t: r.t0 };
    nodes.push(you);
    const leadEvs = r.steps.get(a.id);
    const lead = { key: `a:${a.id}`, kind: 'agent', lead: true, depth: 0, children: [], vm: replayVM(H.agents.get(a.id) || a, leadEvs, R.t, r.t0, r.t1, true) };
    nodes.push(lead);
    edges.push({ from: 'you', to: lead.key, cls: lead.vm.status === 'working' ? 'flow' : 'done' });
    attachTools(nodes, edges, lead, leadEvs, R.t, lead.vm.status === 'working', R.t, 1200 * R.speed);
    const next = H.runs[r.i + 1]?.t0 ?? Infinity;
    const procsAt = (evs, owner) => attachProcs(nodes, edges, owner, procsOf(evs, R.t, 1500 * R.speed).filter(p =>
      processInRun(p, r, next, a.engine === 'opencode')), R.t, 1500 * R.speed, owner.vm.status === 'working');
    const byId = new Map([[a.id, lead]]);
    const team = r.team.map(id => ({ id, info: H.agents.get(id), evs: r.steps.get(id) })).filter(h => h.evs[0].t <= R.t);
    for (let pass = 0; pass < 5; pass++) for (const h of team) {
      if (byId.has(h.id)) continue;
      // Wait a pass for a parent that appears later in the list; a parent outside this run means the lead.
      const parent = byId.get(h.info?.parentId) || (pass > 0 ? lead : null);
      if (!parent) continue;
      const first = h.evs[0].t, last = helperEnd(h.evs, h.info?.engine === 'opencode');
      const node = { key: `a:${h.id}`, kind: 'agent', depth: parent.depth + 1, children: [], vm: replayVM(h.info || { id: h.id }, h.evs, R.t, first, last, false) };
      parent.children.push(node); byId.set(h.id, node); nodes.push(node);
      attachTools(nodes, edges, node, h.evs, R.t, node.vm.status === 'working', R.t, 1200 * R.speed);
      const back = R.t >= last && R.t - last < 1500 * R.speed;
      edges.push({ from: parent.key, to: node.key, label: title(h.info), cls: node.vm.status === 'working' ? 'flow' : back ? 'back' : 'done' });
    }
    // Processes go after the helpers, so each agent's helpers stay together.
    procsAt(H.events.get(a.id) || [], lead);
    for (const h of team) if (byId.has(h.id)) procsAt(H.events.get(h.id), byId.get(h.id));
    return { nodes, edges, root: lead, you };
  }
  const leadEvs = S.events.get(a.id) || [], start = [...leadEvs].reverse().find(isRunStart);
  const you = start ? { key: 'you', kind: 'you', depth: -1, children: [], text: task(start.s), t: start.t } : null;
  if (you) nodes.push(you);
  const build = (x, depth) => {
    const node = { key: `a:${x.id}`, kind: 'agent', lead: depth === 0, depth, children: [], vm: liveVM(x, depth === 0) };
    nodes.push(node);
    const evs = S.events.get(x.id) || [];
    attachTools(nodes, edges, node, x.kind === 'subagent' ? evs : turnOf(evs), Infinity, display(x) === 'working', Date.now(), 2500);
    if (depth < 5) for (const k of S.kids.get(x.id) || []) {
      const child = build(k, depth + 1);
      node.children.push(child);
      const st = effective(k), back = (st === 'done' || st === 'idle') && Date.now() - k.lastTs < 4000;
      edges.push({ from: node.key, to: child.key, label: title(k), cls: st === 'working' ? 'flow' : back ? 'back' : 'done' });
    }
    const now = Date.now(), t0 = (x.kind === 'subagent' ? evs : turnOf(evs))[0]?.t ?? 0;
    // A pending shell call may be waiting for approval before it starts.
    // shortcut: Claude reports prompts per session; show concurrent shells when per-call status is available.
    const held = leadOf(x)?.term?.status === 'waiting' || x.status === 'waiting';
    const procs = procsOf(evs, now, 4000).filter(p => (p.status === 'running' || p.t0 >= t0) && !(held && !p.bg && p.status === 'running'));
    // Started before the events we hold: the agent's own list of what still runs in the background.
    for (const b of Object.values(x.background || {})) if (!procs.some(p => p.id === b.id)) procs.push({ id: b.id, bg: true, monitor: b.n === 'Monitor', title: b.s, cmd: b.d || b.s, t0: b.t, t1: null, status: 'running', summary: '', events: [] });
    attachProcs(nodes, edges, node, procs, now, 4000, display(x) === 'working');
    return node;
  };
  const root = build(a, 0);
  if (you) edges.push({ from: 'you', to: root.key, cls: effective(a) === 'working' ? 'flow' : 'done' });
  return { nodes, edges, root, you };
}
function liveVM(x, lead) {
  const st = effective(x), evs = S.events.get(x.id) || [], t0 = turnOf(evs)[0]?.t;
  const kids = (S.kids.get(x.id) || []).length;
  return { id: x.id, lead, title: title(x), status: st, role: lead ? (x.kind === 'subagent' ? 'This helper' : 'Lead agent') : 'Helper',
    sub: st === 'working' && t0 ? `working for ${dur(Date.now() - t0)}` : (STATUS_WORD[st] || st).toLowerCase(),
    now: sentence(x), items: ticksFrom(evs, 3, Infinity, (st === 'working' || st === 'waiting') && st),
    meta: [x.tools != null && plural(x.tools, 'action'), kids ? plural(kids, 'helper') : '', Object.keys(x.background || {}).length ? `${Object.keys(x.background).length} in the background` : '', shortModel(x.model), x.ctx ? `${kfmt(x.ctx)} context` : ''].filter(Boolean) };
}
// An agent as it was at moment t of a replay.
const ctxAt = past => { const c = [...past].reverse().find(e => e.k === 'use')?.c; return c ? `${kfmt(c)} context` : ''; };
function replayVM(info, evs, t, first, last, lead) {
  const past = evs.filter(e => e.t <= t);
  const end = info.engine === 'opencode' && past.findLast(e => e.k !== 'tres' && e.k !== 'bgend');
  const st = t < last || (lead && t < S.replay.t1) ? 'working' : end?.k === 'err' ? 'error' : end?.k === 'sys' ? 'stalled' : 'done';
  const lastStep = [...past].reverse().find(e => e.k === 'tool' || e.k === 'text');
  const answer = [...past].reverse().find(e => e.k === 'text');
  const now = st === 'done' ? (answer ? `${lead ? 'Answered' : 'Done'}: ${cut(plain(answer.s), 180)}` : 'Done')
    : !lastStep ? 'Thinking…' : lastStep.k === 'text' ? `Writing: ${cut(plain(lastStep.s), 120)}` : describe(lastStep.n, lastStep.s, lastStep.desc);
  return { id: info.id, lead, title: title(info), status: st, role: lead ? 'Lead agent' : 'Helper', sub: `${STATUS_WORD[st].toLowerCase()}, ${mmss(Math.min(t, last) - first)} in`,
    now: st === 'error' || st === 'stalled' ? end.s : now, items: ticksFrom(past, 3, t, st === 'working'), meta: [plural(past.filter(e => e.k === 'tool').length, 'action') + ' so far', shortModel(info.model), ctxAt(past)].filter(Boolean) };
}
function nodeHtml(n) {
  if (n.kind === 'proc') {
    const p = n.p, d = dur((p.t1 ?? n.clockNow) - p.t0);
    const what = p.monitor ? 'Watcher' : p.bg ? 'Background command' : 'Shell command';
    const sub = { running: p.bg ? `running for ${d}` : `the agent is waiting, ${d}`, done: `finished in ${d}`, failed: `failed after ${d}`, stopped: `stopped after ${d}` }[p.status];
    const last = p.events[p.events.length - 1];
    return `<span class="port in"></span><div class="n-head"><span class="n-icon">${p.monitor ? ICON.eye : p.bg ? ICON.clock : ICON.term}</span><div style="min-width:0;flex:1"><div class="n-name">${esc(cut(p.title, 60))}</div><div class="n-sub">${what}, ${esc(sub)}</div></div><span class="lamp" data-status="${n.status}"></span></div>
      <div class="n-body">${p.cmd !== p.title ? `<code class="p-cmd">$ ${esc(cut(p.cmd, 120))}</code>` : ''}${p.summary ? `<div class="p-sum">${esc(cut(p.summary, 140))}</div>` : ''}${last ? `<div class="p-sum">${plural(p.events.length, 'event')}, last: ${esc(cut(last.s, 100))}</div>` : ''}</div>`;
  }
  if (n.kind === 'tool') {
    const g = n.g;
    return `<span class="port up"></span><div class="t-head"><span class="t-icon">${g.icon}</span><span class="t-name">${esc(g.label)}</span><span class="t-count">${g.calls}${g.fails ? `<span class="t-fail">${g.fails} failed</span>` : ''}</span></div>
      <div class="t-line">${esc(cut(describe(g.last.n, g.last.s, g.last.desc), 70))}</div>${toolStats(g)}`;
  }
  if (n.kind === 'you') return `<div class="n-head"><span class="n-icon">${ICON.you}</span><div style="min-width:0;flex:1"><div class="n-name">You asked</div><div class="n-sub">at ${clock(n.t)}</div></div></div><div class="n-body"><div class="n-text">${esc(cut(n.text, 220))}</div></div><span class="port out"></span>`;
  const v = n.vm;
  return `<span class="port in"></span><div class="n-head"><span class="n-icon">${v.lead ? ICON.lead : ICON.helper}</span><div style="min-width:0;flex:1"><div class="n-name">${esc(v.title)}</div><div class="n-sub">${v.role}, ${esc(v.sub)}</div></div><span class="lamp" data-status="${v.status}"></span></div>
    <div class="n-body"><div class="n-now"><span>${esc(v.now)}</span></div>${v.items.length || v.meta.length ? `<div class="n-live">${ticksHtml(v.items)}<div class="n-meta">${v.meta.map(m => `<span>${esc(m)}</span>`).join('')}</div></div>` : ''}</div>
    ${n.children.length ? '<span class="port out"></span>' : ''}`;
}
// MCP servers carry how long their calls usually take: from the moment each started when every start is recorded,
// else from the call (which then includes waiting for approval or for other calls).
function toolStats(g) {
  if (!g.key.startsWith('mcp:') || !g.fromCall.length) return '';
  const started = g.fromStart.length === g.fromCall.length;
  return `<div class="t-stats" title="${started ? 'Median time from the moment a call started to its answer' : 'Median time from the call to its answer, waiting for approval or for other calls included'}">usually ${esc(lat(med(started ? g.fromStart : g.fromCall)))}${started ? ' once started' : ''}</div>`;
}
const TOOL_COLS = 2, TOOL_GAP = 10, TOOL_DROP = 34;
function layout(g, H) {
  let y = 0;
  // Wide gaps between columns leave room for the task written on each connection.
  const X = d => d < 0 ? 0 : (g.you ? 300 : 0) + d * 480;
  const toolsH = n => { const ts = n.tools || []; if (!ts.length) return 0; const ph = Math.max(...ts.map(t => H.get(t.key).h)); return TOOL_DROP + Math.ceil(ts.length / TOOL_COLS) * (ph + TOOL_GAP) - TOOL_GAP; };
  const block = n => H.get(n.key).h + toolsH(n);
  const place = t => {
    t.x = X(t.depth);
    if (!t.children.length) { t.y = y; y += block(t) + 30; return; }
    const y0 = y;
    t.children.forEach(place);
    const first = t.children[0], last = t.children[t.children.length - 1];
    t.y = Math.max(y0, (first.y + last.y + H.get(last.key).h) / 2 - H.get(t.key).h / 2);
    y = Math.max(y, t.y + block(t) + 30);
  };
  place(g.root);
  if (g.you) { g.you.x = 0; g.you.y = g.root.y; }
  for (const n of g.nodes) {
    if (!n.tools?.length) continue;
    const ph = Math.max(...n.tools.map(t => H.get(t.key).h));
    n.tools.forEach((t, i) => { t.x = n.x + (i % TOOL_COLS) * (H.get(t.key).w + TOOL_GAP); t.y = n.y + H.get(n.key).h + TOOL_DROP + Math.floor(i / TOOL_COLS) * (ph + TOOL_GAP); });
  }
}
function renderCanvas() {
  dirty.canvas = false;
  const a = S.agents.get(S.sel);
  if (!a) return;
  const g = graph(a), key = `${a.id}|${S.run ?? 'live'}`;
  if (S.graphKey !== key) {
    S.graphKey = key;
    for (const el of nodeEls.values()) el.remove();
    nodeEls.clear(); labelsEl.innerHTML = ''; labelsEl._html = ''; edgesEl._html = ''; S.seen = new Set(); S.count = 0;
    S.fitPending = S.run != null || !cam.load(`cam:${a.id}`);
  }
  const seen = new Set();
  for (const n of g.nodes) {
    seen.add(n.key);
    let el = nodeEls.get(n.key);
    if (!el) {
      el = document.createElement('div'); el.dataset.key = n.key; el.tabIndex = 0; el.setAttribute('role', 'button');
      nodesEl.append(el); nodeEls.set(n.key, el);
      // New agents and tools pop in (the first picture appears at once); the class goes once played, so result flashes still show.
      if (S.seen.size) { el.classList.add('pop'); el.addEventListener('animationend', () => el.classList.remove('pop'), { once: true }); }
    }
    const html = nodeHtml(n);
    if (el._html !== html) { el.innerHTML = html; el._html = html; }
    const cls = `node ${n.kind === 'you' ? 'you' : n.kind === 'tool' ? `tool${n.flash ? ' flash' : ''}` : n.kind === 'proc' ? 'proc' : n.vm.lead ? 'lead' : 'helper'}${S.node === n.key ? ' sel' : ''}${el.classList.contains('pop') ? ' pop' : ''}`;
    if (el.className !== cls) el.className = cls;
    el.style.setProperty('--tc', n.kind === 'you' ? 'var(--t-you)' : n.kind === 'tool' ? 'var(--t-tool)' : n.kind === 'proc' ? 'var(--t-proc)' : n.vm.lead ? 'var(--t-lead)' : 'var(--t-helper)');
    const status = n.vm?.status || n.status;
    if (status) el.dataset.status = status; else delete el.dataset.status;
    el.setAttribute('aria-label', n.kind === 'you' ? 'Your prompt' : n.kind === 'tool' ? `${n.g.label}: ${plural(n.g.calls, 'call')}, last ${describe(n.g.last.n, n.g.last.s, n.g.last.desc)}` : n.kind === 'proc' ? `${n.p.bg ? 'Background command' : 'Shell command'} ${n.p.title}: ${n.p.status}` : `${n.vm.role} ${n.vm.title}: ${n.vm.now}`);
  }
  for (const [k, el] of nodeEls) if (!seen.has(k)) { el.remove(); nodeEls.delete(k); }
  S.seen = seen;
  const H = new Map();
  for (const n of g.nodes) { const el = nodeEls.get(n.key); H.set(n.key, { w: el.offsetWidth, h: el.offsetHeight }); }
  layout(g, H);
  for (const n of g.nodes) { const tr = `translate(${n.x}px,${n.y}px)`, el = nodeEls.get(n.key); if (el.style.transform !== tr) el.style.transform = tr; }
  const pos = new Map(g.nodes.map(n => [n.key, n]));
  let paths = '', labels = '';
  for (const e of g.edges) {
    const p = pos.get(e.from), q = pos.get(e.to);
    if (!p || !q) continue;
    if (e.vertical) {
      const x2 = q.x + H.get(q.key).w / 2, y2 = q.y, x1 = clamp(x2, p.x + 24, p.x + H.get(p.key).w - 24), y1 = p.y + H.get(p.key).h, dy = Math.max(12, (y2 - y1) / 2);
      paths += `<path class="${e.cls}" d="M${x1},${y1} C${x1},${y1 + dy} ${x2},${y2 - dy} ${x2},${y2}"/>`;
      continue;
    }
    const x1 = p.x + H.get(p.key).w, y1 = p.y + PORT_Y, x2 = q.x, y2 = q.y + PORT_Y, dx = Math.max(50, (x2 - x1) * 0.45);
    paths += `<path class="${e.cls}" d="M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}"/>`;
    if (e.label) labels += `<span class="elabel ${e.cls}" style="left:${(x1 + x2) / 2}px;top:${(y1 + y2) / 2}px">${esc(cut(e.label, 34))}</span>`;
  }
  if (edgesEl._html !== paths) { edgesEl.innerHTML = paths; edgesEl._html = paths; }
  if (labelsEl._html !== labels) { labelsEl.innerHTML = labels; labelsEl._html = labels; }
  const boxes = g.nodes.map(n => ({ x: n.x, y: n.y, w: H.get(n.key).w, h: H.get(n.key).h }));
  // New agents, tools or processes that land off-screen bring the camera along.
  const grew = g.nodes.length > (S.count || 0) && !inView(boxes);
  S.count = g.nodes.length;
  if (S.fitPending || grew) { S.fitPending = false; cam.fit(boxes); }
  S.last = { g, H };
  renderPlayer();
}
canvasEl.addEventListener('pointerdown', e => {
  if (e.button !== 0 || e.target.closest('button, input, select, .dock')) return;
  if (!e.target.closest('.node')) cam.pan(e, () => { S.node = null; invalidate('canvas', 'panel'); });
});
canvasEl.addEventListener('click', e => {
  const el = e.target.closest('.node');
  if (el) { S.node = S.node === el.dataset.key ? null : el.dataset.key; invalidate('canvas', 'panel'); }
});
canvasEl.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('node')) { e.preventDefault(); e.target.click(); } });

// ---------- panel: exactly what one agent did ----------
function stepsHtml(evs, t = Infinity, from = 0) {
  const res = new Map();
  for (const e of evs) if (e.k === 'tres') res.set(e.id, e);
  const go = new Map(evs.filter(e => e.k === 'go').map(e => [e.id, e.t]));
  return `<ol class="steps">${evs.filter(e => e.k === 'tool').map(e => {
    const r = res.get(e.id), later = e.t > t, done = r && r.t <= t, meta = done ? stepMeta(e, r, go.get(e.id)) : '';
    return `<li class="${later ? 'later' : done ? (r.ok ? 'ok' : 'fail') : 'run'}"><details class="step" data-tid="${esc(e.id)}" ${S.openItems.has(e.id) ? 'open' : ''}><summary>${from ? `<time>+${mmss(e.t - from)}</time>` : ''}${esc(describe(e.n, e.s, e.desc))}${meta ? `<span class="s-meta">${esc(meta)}</span>` : ''}</summary><pre>${esc(e.d || e.s)}${r ? `\n\n${esc(r.s || '(no output)')}` : ''}</pre></details></li>`;
  }).join('')}</ol>`;
}
const APPROVED = { classifier: 'approved by auto mode', mode: 'allowed by the permission mode', rule: 'allowed by a permission rule', subcommandResults: 'allowed after checking each part of the command', settings: 'allowed, no reason recorded', other: 'allowed, reason recorded as "other"', answered: 'you answered' };
const DENIED = { 'automode-blocked': 'blocked by auto mode', 'user-rejected': 'you refused it', 'permission-rule': 'blocked by a permission rule', 'automode-unavailable': 'blocked: auto mode was unavailable', rejected: 'refused' };
// Who let a call run, how long it took, and how much came back. With its start recorded, approval and run time split.
function stepMeta(e, r, started) {
  const parts = [];
  if (/^(AskUserQuestion|ExitPlanMode)$/.test(e.n)) return `you answered after ${lat(r.t - e.t)}`;
  if (r.deny) parts.push(`${DENIED[r.deny] || r.deny}${r.cat ? ` (${r.cat.replace(/_/g, ' ')})` : ''}`);
  else if (r.by === 'you') parts.push(started ? `you approved after ${lat(started - e.t)}, ran ${lat(r.t - started)}` : `you approved it, ${lat(r.t - e.t)} in all`);
  else if (r.by) parts.push(APPROVED[r.by] || 'allowed');
  if (!(r.by === 'you' && !r.deny)) parts.push(started ? `waited ${lat(started - e.t)}, ran ${lat(r.t - started)}` : `${lat(r.t - e.t)} from call to answer`);
  return parts.join(', ');
}
function noticeText(e) {
  if (e.cmp) return `Context compacted ${e.cmp.trig === 'auto' ? 'automatically' : 'on request'}: ${kfmt(e.cmp.pre)} → ${kfmt(e.cmp.post)} tokens`;
  if (e.retry) return `${e.s} Retry ${e.retry} of ${e.max || '?'}.`;
  if (e.k === 'uedit') return `${base(e.s)} changed on disk, not by this agent`;
  return e.s;
}
function convo(evs) {
  const out = [];
  let tools = 0;
  const flush = () => { if (tools) out.push(`<div class="work-line">${plural(tools, 'action')}</div>`); tools = 0; };
  for (const e of evs) {
    if (e.k === 'tool') { tools++; continue; }
    if (!['user', 'text', 'sys', 'err', 'pr', 'uedit'].includes(e.k)) continue;
    flush();
    if (e.k === 'user') out.push(`<div class="bubble">${fmt(cut(task(e.s), 1500))}</div>`);
    else if (e.k === 'text') out.push(`<div class="reply">${fmt(e.s)}</div>`);
    else out.push(`<p class="notice${e.k === 'err' ? ' err' : ''}">${esc(noticeText(e))}</p>`);
  }
  flush();
  return out.slice(-40).join('');
}
function panelInfo() {
  if (!S.node || !S.sel) return null;
  if (S.node === 'report') return reportInfo();
  const r = S.run != null && S.hist?.runs[S.run], R = S.replay;
  if (S.node === 'you') {
    const text = r ? r.prompt : task([...(S.events.get(S.sel) || [])].reverse().find(isRunStart)?.s || '');
    return { title: 'Your prompt', body: `<div class="bubble">${fmt(text)}</div><p class="help">${r ? `Sent at ${clock(r.t0)}. This run took ${dur(r.t1 - r.t0)}, with ${plural(r.actions, 'action')}${r.helpers ? ` and ${plural(r.helpers, 'helper')}` : ''}.` : 'The prompt that started what is happening now.'}</p>` };
  }
  if (S.node.startsWith('p:')) {
    const n = S.last?.g.nodes.find(x => x.key === S.node);
    if (!n) return null;
    const p = n.p, d = dur((p.t1 ?? n.clockNow) - p.t0);
    const state = { running: p.bg ? `Running for ${d}${n.owner.vm.status === 'working' ? '' : '. The agent is waiting for it to finish.'}` : `Running for ${d}. The agent is waiting for it.`, done: `Finished in ${d}`, failed: `Failed after ${d}`, stopped: `Stopped after ${d}` }[p.status];
    return { title: p.title, body: `<dl><dt>What</dt><dd>${p.monitor ? 'A watcher: it runs in the background and tells the agent each time something happens' : p.bg ? 'A command started in the background: the agent is told when it ends' : 'A shell command'}</dd><dt>Started by</dt><dd>${esc(n.owner.vm.title)}, at ${clock(p.t0)}</dd><dt>Status</dt><dd>${esc(state)}</dd></dl>
      <h3>Command</h3><pre class="cmd">${esc(p.cmd)}</pre>
      ${p.summary ? `<h3>How it ended</h3><p class="help">${esc(p.summary)}</p>` : ''}
      ${p.events.length ? `<h3>What it reported</h3><ul class="steps">${p.events.slice(-20).map(e => `<li><time>${clock(e.t)}</time><span>${esc(e.s)}</span></li>`).join('')}</ul>` : ''}
      ${p.out ? `<h3>Output</h3><pre class="cmd">${esc(p.out)}</pre>` : ''}` };
  }
  if (S.node.startsWith('t:')) {
    const n = S.last?.g.nodes.find(x => x.key === S.node);
    if (!n) return null;
    const calls = n.evs.filter(e => (e.k === 'tool' && toolKind(e.n, e.s)?.[0] === n.g.key) || e.k === 'tres' || e.k === 'go');
    const who = n.owner.vm.title;
    return { title: n.g.label, body: `<p class="help">Used by ${esc(who)}: ${plural(n.g.calls, 'call')}${n.g.fails ? `, ${n.g.fails} failed` : ''}${r ? ' in this run so far' : ' in its latest turn'}. Click a call to see exactly what ran and what came back.</p>
      ${stepsHtml(calls, r ? R.t : Infinity, r ? r.t0 : 0)}` };
  }
  const id = S.node.slice(2);
  if (r) {
    const info = S.hist.agents.get(id) || S.agents.get(id) || { id }, evs = r.steps.get(id) || [];
    const asked = evs.find(e => e.k === 'user'), answer = [...evs].reverse().find(e => e.k === 'text' && e.t <= R.t);
    const shown = evs.filter(e => e.t <= R.t).length;
    return { title: title(info), body: `<p class="help">${id === S.sel ? 'Lead agent' : 'Helper'} in the run of ${clock(r.t0)}. At this point of the replay it has taken ${plural(evs.filter(e => e.k === 'tool' && e.t <= R.t).length, 'action')}.</p>
      ${asked && id !== S.sel ? `<h3>Its task</h3><div class="bubble">${fmt(cut(task(asked.s), 1500))}</div>` : ''}
      <h3>What it did, in order</h3>${evs.some(e => e.k === 'tool') ? stepsHtml(evs, R.t, r.t0) : '<p class="help">No actions in this run.</p>'}
      <h3>Its answer</h3>${answer ? `<div class="reply">${fmt(answer.s)}</div>` : `<p class="help">${shown ? 'Not answered yet at this point of the replay.' : 'Not started yet at this point of the replay.'}</p>`}` };
  }
  const x = S.agents.get(id);
  if (!x) return null;
  if (!S.full.has(id)) loadFull(id);
  const evs = S.events.get(id) || [], st = effective(x);
  return { title: title(x), body: `<div data-status="${st}"><p class="status-line">${esc(sentence(x))}</p></div>${leadOf(x)?.term ? `<p>${termBtn(leadOf(x))}</p>` : ''}
    <dl>${x.model ? `<dt>Model</dt><dd>${esc(shortModel(x.model))}</dd>` : ''}${x.tools != null ? `<dt>Actions</dt><dd>${x.tools}</dd>` : ''}<dt>Memory used</dt><dd>${kfmt(x.ctx)} tokens</dd><dt>Started</dt><dd>${esc(origin(x))}</dd><dt>Folder</dt><dd title="${esc(x.cwd)}">${esc(x.cwd || '')}</dd>${x.sid ? `<dt>Session</dt><dd>${esc(x.sid)}</dd>` : ''}</dl>
    <h3>Its latest turn, step by step</h3>${turnOf(evs).some(e => e.k === 'tool') ? stepsHtml(turnOf(evs)) : '<p class="help">No actions in its latest turn.</p>'}
    <hr class="divider"><h3>Conversation</h3>${convo(evs) || '<p class="help">No messages yet.</p>'}` };
}
const termBtn = a => `<button data-act="terminal" data-id="${esc(a.id)}" title="Bring forward the terminal where this session runs">Go to its terminal</button>`;
async function goTerminal(id) {
  let r, body;
  try { r = await fetch(`/api/agents/${encodeURIComponent(id)}/terminal`, { method: 'POST' }); body = await r.json(); }
  catch { return toast('Cannot reach Patchbay. Check that it is still running.'); }
  toast(r.ok ? body.message : body.error);
}
function toast(text) {
  const el = $('#toast');
  el.textContent = text; el.hidden = false;
  clearTimeout(el._t); el._t = setTimeout(() => { el.hidden = true; }, 6000);
}
const table = (head, rows) => rows.length ? `<table class="rt"><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>` : '';
const bars = rows => { const max = Math.max(1, ...rows.map(r => r[1])); return `<div class="bars">${rows.map(([name, v, label]) => `<div class="bar"><span title="${esc(name)}">${esc(name)}</span><i style="width:${(100 * v / max).toFixed(1)}%"></i><b>${esc(label)}</b></div>`).join('')}</div>`; };
// A few plain sentences, each a recorded or measured fact worth acting on.
function insights(R) {
  const out = [], c = R.cost, x = R.extensions, d = R.decisions, T = R.time;
  if (c) {
    const top = Object.entries(c.byModel).sort((a, b) => b[1] - a[1])[0], all = Object.values(c.byModel).reduce((n, v) => n + v, 0);
    out.push(`Claude Code recorded ${money(c.usd)}${top && Object.keys(c.byModel).length > 1 ? `, ${pct(top[1], all)} of it on ${shortModel(top[0])}` : ''}${c.responsesSince ? `, when it last closed. The ${plural(c.responsesSince, 'response')} since are not in it` : ''}.`);
  }
  const refused = d.blocked.filter(b => b.why === 'user-rejected').length, other = d.blocked.length - refused;
  if (other) { const cats = {}; for (const b of d.blocked) if (b.cat) cats[b.cat] = (cats[b.cat] || 0) + 1; const top = Object.entries(cats).sort((a, b) => b[1] - a[1])[0]; out.push(`${other === 1 ? 'One call was' : `${other} calls were`} blocked${top ? `, ${top[1]} of them as ${top[0].replace(/_/g, ' ')}` : ''}.`); }
  if (refused) out.push(`You refused ${plural(refused, 'call')}.`);
  for (const m of x.mcp) if (m.errors) out.push(`${m.label} failed ${m.errors} of its ${plural(m.calls, 'call')}.`);
  const cmp = R.context.compactions;
  if (cmp.length) out.push(`Its context was compacted ${cmp.length === 1 ? `once, from ${kfmt(cmp[0].pre)} to ${kfmt(cmp[0].post)} tokens` : `${cmp.length} times`}.`);
  if (T.turns >= 60e3) out.push(`Its turns took ${dur(T.turns)} in all, with tool calls open for ${dur(T.toolCalls)}.`);
  const hooks = x.hooks.reduce((n, h) => n + h.totalMs, 0);
  if (hooks >= 60e3) out.push(`Hooks ran for ${dur(hooks)} in all${x.hooks[0] ? `, ${dur(x.hooks[0].totalMs)} of it ${x.hooks[0].name}` : ''}.`);
  if (R.results.prs.length) out.push(`It opened ${R.results.prs.length === 1 ? `pull request #${R.results.prs[0].number}` : `${R.results.prs.length} pull requests`}.`);
  return out.slice(0, 5);
}
// A folded section: its headline shows while closed, and it stays open across redraws once opened.
const fold = (id, title, headline, body) => body ? `<details class="rs" data-tid="rs:${id}" ${S.openItems.has(`rs:${id}`) ? 'open' : ''}><summary><span>${title}</span><b>${esc(headline)}</b></summary>${body}</details>` : '';
const runsTable = R => table(['When', 'Prompt', 'Time', 'Tokens in', ''], R.runs.slice(-30).reverse().map(r => [`<button class="ghost" data-run="${r.i}" title="Replay this run">${clock(r.t0)}</button>`, esc(cut(r.prompt, 50)), dur(r.t1 - r.t0), kfmt(r.tokens.in), `<button class="ghost" data-act="copy-run" data-i="${r.i}" title="Copy as Markdown">Copy</button>`]));
// The session's numbers: in short first, the details folded below. Every number is recorded or measured.
function reportInfo() {
  const sess = S.report?.id === S.sel ? S.report : null, scoped = S.run != null, name = scoped ? 'Run report' : 'Session report';
  if (!sess) { loadReport(S.sel); return { title: name, body: '<p class="help">Reading the session…</p>' }; }
  // A run has the session's sections, cost and startup aside: Claude Code records the cost per process, not per prompt.
  const R = scoped ? sess.runs[S.run] : sess;
  if (!R) return { title: name, body: '<p class="help">Reading this run…</p>' };
  const intro = scoped ? `<p class="help">Run of ${day(R.t0)} at ${clock(R.t0)}, ${dur(R.t1 - R.t0)}: ${esc(cut(R.prompt, 140))}</p>`
    : `<p class="help">${esc(base(R.cwd))}, from ${day(R.started)} ${clock(R.started)}${R.effort ? `, effort ${esc(R.effort)}` : ''}.</p>`;
  const exp = scoped ? `<p class="help r-export">This run as <button class="ghost" data-act="copy-run" data-i="${R.i}">Markdown</button> or <button class="ghost" data-act="copy-json">JSON</button>. Its cost is not recorded: Claude Code records one for the whole session, when it closes.</p>`
    : `<p class="help r-export">All of it as JSON, for your scripts: <a href="/api/report/${encodeURIComponent(R.id)}" target="_blank" rel="noopener">open the report</a> or <button class="ghost" data-act="copy-json">copy it</button>.</p>`;
  if (!scoped && R.historyCut) return { title: name, body: `${intro}<p class="help">This session is longer than the 40 MB Patchbay reads, so its totals would be incomplete and are not shown. Its runs below are complete: replay one for its report.</p>${fold('runs', 'Runs', plural(R.runs.length, 'run'), runsTable(R))}${exp}` };
  const c = scoped ? null : R.cost, cx = R.context, st = R.startup || {}, T = R.time, x = R.extensions, d = R.decisions;
  const tk = scoped ? null : R.tokens, why = Object.entries(R.cache.reasons).map(([k, n]) => `${k.replace(/_/g, ' ')} (${n})`).join(', ');
  const tokLine = tk ? `${(tk.input + tk.cacheRead + tk.cacheWrite).toLocaleString('en')} in (${tk.cacheRead.toLocaleString('en')} read from the cache, ${tk.cacheWrite.toLocaleString('en')} written to it), ${tk.output.toLocaleString('en')} out`
    : `${R.tokens.in.toLocaleString('en')} in, ${R.tokens.out.toLocaleString('en')} out`;
  const cost = `<dl>${scoped ? '' : `<dt>Recorded</dt><dd>${c ? `${money(c.usd)} by Claude Code when it last closed${c.recordedAt ? `, at ${clock(c.recordedAt)} on ${day(c.recordedAt)}` : ''}${c.responsesSince ? `. The ${plural(c.responsesSince, 'response')} since are not in it` : ''}` : 'Nothing yet: Claude Code records the cost when the session closes'}</dd>
    ${c && Object.keys(c.byModel).length > 1 ? `<dt>By model</dt><dd>${Object.entries(c.byModel).map(([m, v]) => `${esc(shortModel(m))} ${money(v)}`).join(', ')}</dd>` : ''}
    `}<dt>${scoped ? 'Lead and helpers' : 'Tokens'}</dt><dd>${tokLine}. Responses of the agents only: the checks of auto mode and the compactions are not in transcripts.</dd>
    ${R.cache.misses ? `<dt>Cache misses</dt><dd>${R.cache.misses} reported, ${R.cache.tokensMissed.toLocaleString('en')} tokens not found in the cache: ${esc(why)}</dd>` : ''}</dl>`;
  const context = `<dl>${cx.first ? `<dt>First response</dt><dd>${cx.first.toLocaleString('en')} tokens</dd>` : ''}<dt>Largest</dt><dd>${cx.largest.toLocaleString('en')} tokens</dd>
    <dt>Compactions</dt><dd>${cx.compactions.length ? cx.compactions.map(k => `${clock(k.t)}: ${k.pre.toLocaleString('en')} → ${k.post.toLocaleString('en')} tokens${k.trig === 'auto' ? ', automatic' : k.trig ? ', on request' : ''}`).join('<br>') : 'None'}</dd></dl>`;
  const tools = st.tools ? Object.entries(st.tools) : [], builtIn = st.tools?.['built-in'] || 0, mcpTools = tools.filter(([k]) => k !== 'built-in');
  const startRows = scoped ? [] : [st.skills != null && ['Skills listed', st.skills], tools.length && ['Tools defined', `${builtIn} built in${mcpTools.length ? `, ${mcpTools.reduce((n, [, v]) => n + v, 0)} from ${plural(mcpTools.length, 'MCP server')}` : ''}`],
    st.deferredTools != null && ['More tools, loaded on demand', st.deferredTools], st.mcpServers.length && ['MCP servers with instructions', st.mcpServers.length], st.memoryFiles.length && ['Memory files', st.memoryFiles.map(base).join(', ')]].filter(Boolean);
  const timeRows = [['Turns, as Claude Code timed them', T.turns], ['Tool calls open (call to answer)', T.toolCalls], ['Helpers at work', T.helpers], ['Waiting for your answers', T.answers], ['Hooks', T.hooks]].filter(r => r[1] >= 500);
  const ok = Object.entries(d).filter(([k]) => k !== 'blocked').sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k === 'you' ? 'you approved' : APPROVED[k] || k} ${n}`).join(', ');
  const prs = R.results.prs.filter(p => /^https?:\/\//.test(p.url));
  const mcpFails = x.mcp.reduce((n, m) => n + m.errors, 0), hookMs = x.hooks.reduce((n, h) => n + h.totalMs, 0), unknownFails = x.hooks.reduce((n, h) => n + h.failedUnknown, 0);
  const said = insights(R), U = scoped ? usedIn(R.t0, R.t1) : usedIn(R.started, Infinity);
  const body = `${intro}
    ${said.length ? `<div class="r-short"><h3>In short</h3><ul>${said.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>` : ''}
    ${scoped ? fold('cost', 'Tokens', `${kfmt(R.tokens.in)} in`, cost) : fold('cost', 'Cost and tokens', c ? `${money(c.usd)} recorded` : 'cost not recorded yet', cost)}
    ${cx.largest ? fold('ctx', 'Context', `largest ${kfmt(cx.largest)}${cx.compactions.length ? `, ${plural(cx.compactions.length, 'compaction')}` : ''}`, context) : ''}
    ${fold('start', 'Loaded at startup', st.skills != null ? `${st.skills} skills listed` : '', startRows.length && `<dl>${startRows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(String(v))}</dd>`).join('')}</dl>`)}
    ${fold('time', 'Time', T.turns ? `${dur(T.turns)} of turns` : '', timeRows.length && `${bars(timeRows.map(([n, v]) => [n, v, dur(v)]))}${c?.apiMs ? `<p class="help">Claude Code's own count, until it last closed: ${dur(c.apiMs)} waiting on the API, ${dur(c.toolMs)} running tools.</p>` : ''}`)}
    ${fold('use', 'CPU and RAM', U ? `up to ${U.topCpu}, ${U.topRam}` : '', U && `<dl><dt>CPU</dt><dd>${U.avgCpu} on average, highest reading ${U.topCpu}. ${CPU_NOTE}</dd><dt>RAM</dt><dd>${U.topRam} at the highest reading. ${RAM_NOTE}</dd><dt>Recorded</dt><dd>${U.part ? `${U.part}: Patchbay reads it only while it runs${scoped ? '' : ', and saves it only while the session is busy'}` : 'The whole run'}</dd></dl>`)}
    ${fold('ok', 'Approvals', d.blocked.length ? `${d.blocked.length} blocked or refused` : 'nothing blocked', `<p class="help">${esc(ok || 'No decisions recorded.')}.</p>${table(['Blocked or refused', 'Why'], d.blocked.slice(-20).map(b => [esc(cut(describe(b.tool, b.what), 60)), esc(`${DENIED[b.why] || b.why}${b.cat ? `, ${b.cat.replace(/_/g, ' ')}` : ''}`)]))}`)}
    ${fold('skills', 'Skills', plural(x.skills.length, 'skill'), x.skills.length && table(['Skill', 'Uses', 'Loaded by'], x.skills.map(s => [esc(s.name), s.calls, s.by === 'you' ? 'you' : 'the agent'])))}
    ${fold('mcp', 'MCP servers', `${plural(x.mcp.length, 'server')}${mcpFails ? `, ${plural(mcpFails, 'failure')}` : ''}`, x.mcp.length && table(['Server', 'Calls', 'Failed', 'Usually takes'], x.mcp.map(m => [esc(m.label), m.calls, m.errors ? `<span class="bad">${m.errors}</span>` : '0', `${lat(m.medianMs)} ${m.timedFrom === 'start' ? 'once started' : 'from the call'}`])))}
    ${fold('hooks', 'Hooks', `${dur(hookMs)} in all`, x.hooks.length && table(['Hook', 'Runs', 'Usually takes', 'Longest', 'Failed'], x.hooks.map(h => [esc(h.name), h.runs, lat(h.medianMs), lat(h.maxMs), h.failed ? `<span class="bad">${h.failed}</span>` : '0'])) + (unknownFails ? `<p class="help">Stop hooks failed ${plural(unknownFails, 'more time')} when several ran together; the record does not say which one.</p>` : ''))}
    ${fold('helpers', 'Helpers', plural(x.helpers.length, 'helper'), x.helpers.length && table(['Helper', 'Model', 'Time', 'Actions', 'Tokens in'], x.helpers.map(h => [esc(cut(h.title || h.type, 40)), esc(shortModel(h.model)), dur(h.ms), h.actions, kfmt(h.tokens.in)])))}
    ${fold('prs', 'Pull requests', prs.map(p => `#${p.number}`).join(', '), prs.length && `<p>${prs.map(p => `<a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">#${esc(p.number)}</a>`).join(', ')}</p>`)}
    ${scoped ? '' : fold('runs', 'Runs', plural(R.runs.length, 'run'), runsTable(R))}
    ${exp}`;
  return { title: name, body };
}
function renderPanel() {
  dirty.panel = false;
  const info = panelInfo(), panel = $('#panel');
  $('#main').classList.toggle('with-panel', !!info);
  panel.hidden = !info;
  $('#top .vitals')?.setAttribute('aria-pressed', S.node === 'report');
  if (!info) return;
  const html = `<div class="p-top"><h2>${esc(info.title)}</h2><button class="icon" data-act="close-panel" aria-label="Close" title="Close (Esc)">×</button></div><div class="p-body">${info.body}</div>`;
  if (panel._html !== html) { const top = panel.querySelector('.p-body')?.scrollTop; panel.innerHTML = html; panel._html = html; if (top) panel.querySelector('.p-body').scrollTop = top; }
}
$('#panel').addEventListener('toggle', e => { const d = e.target; if (d.dataset?.tid) d.open ? S.openItems.add(d.dataset.tid) : S.openItems.delete(d.dataset.tid); }, true);

// ---------- navigation, clicks, keys ----------
function open(id, view = null, wantRun = null) {
  clearTimeout(S.histT);
  S.wantRun = wantRun;
  S.sel = id || null;
  S.view = id ? null : view;
  if (id) localStorage.sel = id; else localStorage.removeItem('sel');
  S.node = null; S.run = null; S.replay = null; S.graphKey = null; S.hist = null; S.report = null; S.used = null;
  $('#home').hidden = !!id || !!S.view;
  $('#patterns').hidden = S.view !== 'patterns';
  $('#canvas').hidden = !id;
  if (id) { if (!S.full.has(id)) loadFull(id); loadHistory(id); }
  invalidate(...ALL);
}
document.addEventListener('click', e => {
  const t = e.target;
  const o = t.closest('[data-open]');
  if (o) return open(o.dataset.open);
  const ev = t.closest('[data-ev]');
  if (ev) { const [sid, ts, runT = ts] = ev.dataset.ev.split('|'); return goEvidence(sid, +ts, +runT); }
  const seek = t.closest('[data-seek]');
  if (seek && S.replay) { const R = S.replay; R.playing = false; R.t = clamp(+seek.dataset.seek, R.t0, R.t1); renderPlayer(); return invalidate('canvas', 'panel'); }
  const run = t.closest('[data-run]');
  if (run) {
    const i = run.dataset.run === 'live' ? null : +run.dataset.run, r = i != null && S.hist?.runs[i], a = S.agents.get(S.sel);
    // The session moved on since its history was read: read it again, then replay.
    if (r && a && S.hist.at && a.lastTs > S.hist.at) { S.wantRun = { t: r.t0 }; return loadHistory(S.sel); }
    return openRun(i);
  }
  const proj = t.closest('[data-proj]');
  if (proj) { const c = proj.dataset.proj; S.closed.has(c) ? S.closed.delete(c) : S.closed.add(c); localStorage.closed = JSON.stringify([...S.closed]); return invalidate('side'); }
  const act = t.closest('[data-act]')?.dataset.act;
  if (act === 'home') open(null);
  else if (act === 'patterns') showPatterns();
  else if (act === 'patterns-refresh') loadPatterns(true);
  else if (act === 'pt-more') { const k = t.closest('[data-key]').dataset.key; S.patMore.has(k) ? S.patMore.delete(k) : S.patMore.add(k); invalidate('patterns'); }
  else if (act === 'pt-copy') copyCorrections(t.closest('[data-key]'));
  else if (act === 'terminal') goTerminal(t.closest('[data-id]').dataset.id);
  else if (act === 'report') { S.node = S.node === 'report' ? null : 'report'; invalidate('canvas', 'panel'); }
  else if (act === 'copy-run') copyRun(+t.closest('[data-i]').dataset.i);
  else if (act === 'copy-json') { const run = S.run != null ? S.report?.runs[S.run] : null; navigator.clipboard.writeText(JSON.stringify(run || S.report, null, 2)).then(() => toast(`Copied the ${run ? 'run' : 'session'} report as JSON.`), () => toast('Your browser did not allow copying.')); }
  else if (act === 'older') { S.showOlder = !S.showOlder; invalidate('side'); }
  else if (act === 'close-panel') { S.node = null; invalidate('canvas', 'panel'); }
  else if (act === 'rp-play') togglePlay();
  else if (act === 'fit') fit();
  else if (act === 'zoom-in' || act === 'zoom-out') zoomBy(act === 'zoom-in' ? 1.2 : 1 / 1.2);
});
function inView(boxes) {
  const r = canvasEl.getBoundingClientRect(), c = cam.c;
  return boxes.every(b => b.x * c.k + c.x >= 0 && (b.x + b.w) * c.k + c.x <= r.width && b.y * c.k + c.y >= 0 && (b.y + b.h) * c.k + c.y <= r.height - 110);
}
function fit() { const L = S.last; if (L) cam.fit(L.g.nodes.map(n => ({ x: n.x, y: n.y, w: L.H.get(n.key).w, h: L.H.get(n.key).h }))); }
function zoomBy(f) { const r = canvasEl.getBoundingClientRect(); cam.zoomAt(r.left + r.width / 2, r.top + r.height / 2, f); }
$('#search').addEventListener('input', e => { S.filter = e.target.value; invalidate('side'); });
document.addEventListener('keydown', e => {
  if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.key !== 'Escape') return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key;
  if (k === 'Escape' && S.view) open(null);
  else if ((k === 'p' || k === 'P') && S.view !== 'patterns') showPatterns();
  else if (k === 'Escape') { if (S.node) { S.node = null; invalidate('canvas', 'panel'); } else if (S.run != null) openRun(null); else if (S.sel) open(null); document.activeElement?.blur?.(); }
  else if (k === ' ' && S.replay) { e.preventDefault(); togglePlay(); }
  else if ((k === '[' || k === ']') && S.hist?.runs.length) {
    const n = S.hist.runs.length, cur = S.run ?? n;
    const next = clamp(cur + (k === ']' ? 1 : -1), 0, n);
    openRun(next === n ? null : next);
  }
  else if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'j' || k === 'k') {
    const list = S.order || [], i = list.indexOf(S.sel);
    const next = list[clamp(i + (k === 'ArrowDown' || k === 'j' ? 1 : -1), 0, list.length - 1)] ?? list[0];
    if (next) { e.preventDefault(); open(next); requestAnimationFrame(() => document.querySelector('.srow.sel')?.scrollIntoView({ block: 'nearest' })); }
  }
  else if ((k === 'f' || k === 'F') && S.sel) fit();
  else if ((k === 'r' || k === 'R') && S.sel && !S.sel.startsWith('o:') && S.view !== 'patterns') { S.node = S.node === 'report' ? null : 'report'; invalidate('canvas', 'panel'); }
  else if ((k === '+' || k === '=') && S.sel) zoomBy(1.2);
  else if (k === '-' && S.sel) zoomBy(1 / 1.2);
});

// Elapsed times move with the clock.
setInterval(() => { const a = S.sel && S.agents.get(S.sel); if (a && !S.replay && effective(a) === 'working') invalidate('canvas'); }, 2000);
setInterval(() => { invalidate('side', 'top', 'home'); updateTitle(); }, 30000);
new ResizeObserver(() => { if (S.sel) invalidate('canvas'); }).observe(canvasEl);

open(S.sel);
connect();
