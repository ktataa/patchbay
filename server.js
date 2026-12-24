#!/usr/bin/env node
// Patchbay: see what your agents are doing, live, and how they relate. Zero dependencies.
// It reads your agents and never changes them. The only thing it saves is the Patchguard profiles you compose.
'use strict';
// A number read from a transcript, or 0: the agent writes its sessions' files (Patchguard's sessions especially), and a
// "number" that is really text must never reach the page.
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
// The same for text: anything else in a text field (an object, a number) becomes "", so the page never chokes on it.
const str = v => (typeof v === 'string' ? v : '');
// A map keyed by what a session names (a task id, a server, a skill): no key reaches Object.prototype (`__proto__`).
const dict = () => Object.create(null);
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { Worker } = require('worker_threads');
const { serverLabel, stopName } = require('./patterns.js');
const { execFile } = require('child_process');
const oc = require('./opencode');
const { clip, oneLine, toolLine } = require('./format');
const G = require('./guard');
let openCode;

const PORT = +process.env.PORT || 4317;
const HOME = os.homedir();
// Same overrides as the tools themselves: CLAUDE_CONFIG_DIR for Claude Code, CODEX_HOME for Codex.
const CLAUDE_HOME = process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude');
const CLAUDE_ROOT = path.join(CLAUDE_HOME, 'projects');
// Claude Code's sessions: yours, and those Patchguard's VM keeps per profile (added as they appear).
const claudeRoots = [CLAUDE_ROOT];
const claudeRootOf = file => claudeRoots.find(r => file.startsWith(r + path.sep));
const REGISTRY = path.join(CLAUDE_HOME, 'sessions');
const CODEX_ROOT = path.join(process.env.CODEX_HOME || path.join(HOME, '.codex'), 'sessions');
const LOOKBACK_MS = (+process.env.LOOKBACK_HOURS || 24) * 3600e3;
const TAIL_BYTES = 512 * 1024;
const MAX_EVENTS = 400;
const SNAP_EVENTS = 60;
const PUBLIC = path.join(__dirname, 'public');
const PATTERN_DAYS = +process.env.PATTERN_DAYS || 60;

// ---------- state ----------
const agents = new Map();    // id -> agent (events kept on the object, stripped for the wire)
const toolOwner = new Map(); // tool_use id -> agent id, to nest helpers under the agent that started them
const subByTool = new Map(); // tool_use id -> helper id, to mark helpers done when their lead gets the result
const files = new Map();     // transcript path -> { agentId, engine, offset, rest }
const agentFile = new Map(); // agent id -> transcript path, to rebuild a session's full history on demand

const now = () => Date.now();

const blankAgent = id => ({ id, engine: 'claude', kind: 'session', parentId: null, sid: null, title: '', cwd: '', model: '',
  status: 'idle', activity: '', activityDesc: false, lastTs: 0, tools: 0, ctx: 0, out: 0,
  agentType: '', toolUseId: null, origin: '', lastText: '', lastError: '', background: dict(), events: [],
  // Numbers for the session's vitals: tokens, the context size at which it compacts on its own, cache misses,
  // what was loaded at startup, the cost Claude Code recorded (null until a process of it exits).
  tok: { in: 0, cr: 0, cw: 0, out: 0 }, ctxMax: 0, compactions: 0, misses: 0, start: null, cost: null, effort: '' });
function ensureAgent(id, init = {}) {
  let a = agents.get(id);
  if (!a) { a = blankAgent(id); agents.set(id, a); if (id.startsWith('c:')) a.guard = G.guardOf(id.slice(2)); }
  Object.assign(a, init);
  touch(a);
  return a;
}
const summary = a => { const o = {}; for (const k in a) if (k !== 'events' && k[0] !== '_') o[k] = a[k]; return o; };

// ---------- live push (SSE, batched every 40 ms) ----------
const clients = new Set();
const dirty = new Set();
const pendEv = new Map();
let timer = null;
const kick = () => { timer ||= setTimeout(flush, 40); };
function touch(a) { if (a._quiet) return; dirty.add(a.id); kick(); }
// Kinds only the history needs (the replay lanes and the report): too many for the live window.
const HISTORY_ONLY = new Set(['use', 'hook', 'turn', 'miss', 'cost']);
function pushEv(a, e) {
  if (a._quiet) { a.events.push(e); return; }
  if (HISTORY_ONLY.has(e.k)) return;
  if (e.k === 'text') a.lastText = oneLine(e.s, 240);
  if (e.k === 'err') a.lastError = oneLine(e.s, 240);
  a.events.push(e);
  if (a.events.length > MAX_EVENTS) a.events.splice(0, a.events.length - MAX_EVENTS);
  if (clients.size && e.k !== 'think') { if (!pendEv.has(a.id)) pendEv.set(a.id, []); pendEv.get(a.id).push(e); }
  touch(a);
}
function flush() {
  timer = null;
  if (!clients.size) { dirty.clear(); pendEv.clear(); return; }
  const batch = [];
  for (const id of dirty) { const a = agents.get(id); if (a) batch.push({ op: 'agent', a: summary(a) }); }
  for (const [id, evs] of pendEv) batch.push({ op: 'ev', id, evs, replace: id.startsWith('o:') });
  dirty.clear(); pendEv.clear();
  if (!batch.length) return;
  const msg = `data: ${toJson(batch)}\n\n`;
  for (const c of clients) c.write(msg);
}
// A list written out item by item if it must: one item a transcript made too deep to write is left out, not the list (nor
// the server, from a timer).
function toJson(list) {
  try { return JSON.stringify(list); } catch { return `[${list.map(x => { try { return JSON.stringify(x); } catch { return ''; } }).filter(Boolean).join(',')}]`; }
}
function recent(a, limit) {
  if (a.events.length <= limit) return a.events;
  const tail = a.events.slice(-limit);
  if (a.engine === 'opencode' && !tail.some(e => e.k === 'user')) {
    const prompt = a.events.findLast(e => e.k === 'user');
    if (prompt) tail[0] = prompt;
  }
  return tail;
}
function snapshot() {
  // A session whose values can't be written out (nested too deep) is left out, not every session.
  const list = [...agents.values()].filter(a => { try { JSON.stringify(summary(a)); JSON.stringify(recent(a, SNAP_EVENTS)); return true; } catch { return false; } });
  return { op: 'snap', openCode: openCode.connected, agents: list.map(summary), events: Object.fromEntries(list.map(a => [a.id, recent(a, SNAP_EVENTS).filter(e => e.k !== 'think')])) };
}

// ---------- transcript parsing ----------
const blockText = c => typeof c === 'string' ? c : Array.isArray(c) ? c.map(b => b.text ?? (b.type === 'image' ? '[image]' : '')).join('\n') : '';
const isNoise = s => /^\s*<(system-reminder|local-command|command-name|command-message|command-args)/.test(s) || /^Caveat: /.test(s);

// Background commands and watchers (run_in_background, Monitor) report back with a <task-notification>.
const tagOf = (s, tag) => (new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(s) || [])[1];
const STOPPERS = /^(TaskStop|KillShell|KillBash)$/;
function bgNotice(a, s, ts) {
  const id = tagOf(s, 'tool-use-id'), task = tagOf(s, 'task-id'), status = tagOf(s, 'status'), ev = tagOf(s, 'event');
  if (!id || (!status && !ev)) return;
  // The same notice is written several times (queued, then delivered): keep the first.
  const key = `${task}|${status || ''}|${ev || ''}`;
  a._bgSeen ||= new Set();
  if (a._bgSeen.has(key)) return;
  a._bgSeen.add(key);
  if (status) {
    pushEv(a, { t: ts, k: 'bgend', id, task, status, s: oneLine(tagOf(s, 'summary') || status, 300), ...(ev ? { ev: oneLine(ev, 300) } : {}) });
    if (a.background[id]) { delete a.background[id]; touch(a); }
  } else pushEv(a, { t: ts, k: 'bgev', id, task, s: oneLine(ev, 300) });
}

function setStatus(a, status, activity) {
  // Late Claude transcript lines can arrive after the lead has marked a helper finished.
  if (a.kind === 'subagent' && (status === 'idle' || a._finished)) status = 'done';
  a.status = status;
  if (activity !== undefined) a.activity = activity;
  touch(a);
}

const skillKey = s => String(s || '').split(':').pop(); // a plugin's skill is plugin:name
// What a session loads before your first word: tool definitions, skill list, MCP instructions, memory files. Counted, not sized.
function startShape(a, shape) {
  if (!shape || a.start?.tools) return;
  const tools = {};
  for (const t of shape.tools || []) { const g = /^mcp__(.+?)__/.exec(t.name || '')?.[1] || 'built-in'; tools[g] = (tools[g] || 0) + 1; }
  a.start = { ...a.start, tools };
}
function attachment(a, x, ts) {
  const st = () => (a.start ||= {});
  switch (x.type) {
    case 'hook_stopped_continuation': pushEv(a, { t: ts, k: 'sys', s: `Stopped by a hook: ${x.message || ''}` }); setStatus(a, 'idle', ''); break;
    case 'hook_success': case 'hook_non_blocking_error': case 'hook_blocking_error': case 'hook_cancelled':
      pushEv(a, { t: ts, k: 'hook', s: x.hookName || x.hookEvent || 'Hook', cmd: oneLine(x.command, 200), ms: num(x.durationMs), ok: x.type === 'hook_success' && !x.exitCode });
      break;
    case 'skill_listing': if (x.isInitial !== false) { st().skills = x.skillCount || (x.names || []).length; touch(a); } break;
    case 'mcp_instructions_delta': for (const n of x.addedNames || []) (st().mcp ||= {})[n] = 1; break;
    case 'deferred_tools_delta': st().deferred = Math.max(0, (st().deferred || 0) + (x.addedNames || []).length - (x.removedNames || []).length); break;
    case 'instructions': for (const f of x.files || []) (st().memory ||= {})[f.path || f.type || 'memory'] = 1; break;
    case 'nested_memory': if (x.content?.content) (st().memory ||= {})[x.content.path || x.path || 'memory'] = 1; break;
    case 'edited_text_file': {
      const f = String(x.filename || ''), last = a._uedit;
      if (f && !(last && last.f === f && ts - last.t < 60e3)) pushEv(a, { t: ts, k: 'uedit', s: f });
      a._uedit = { f, t: ts };
      break;
    }
  }
}
// A skill's text arrives as a hidden message, after the Skill call that asked for it, or after your slash command.
function skillLoaded(a, c, ts) {
  const text = typeof c === 'string' ? c : Array.isArray(c) ? c.map(b => b?.text || '').join('\n') : '';
  const m = /^Base directory for this skill: (.+)/.exec(text);
  if (!m) return;
  const name = path.basename(m[1].trim());
  if (!a._skillAsked && a._slash && skillKey(a._slash) === name) {
    const id = `slash:${ts}:${name}`;
    pushEv(a, { t: ts, k: 'tool', id, n: 'Skill', s: a._slash, via: 'you' });
    pushEv(a, { t: ts, k: 'tres', id, ok: true, s: 'Loaded by your slash command' });
  }
  a._skillAsked = false; a._slash = null;
  pushEv(a, { t: ts, k: 'skill', s: name });
}

function parseClaude(a, d) {
  const t = d.timestamp ? Date.parse(d.timestamp) : 0;
  if (t > a.lastTs) a.lastTs = t;
  if (!a.cwd && str(d.cwd)) a.cwd = d.cwd;
  if (!a.sid && str(d.sessionId)) a.sid = d.sessionId;
  if (!a.origin && str(d.entrypoint)) a.origin = d.entrypoint;
  const ts = t || now();
  switch (d.type) {
    case 'ai-title': case 'custom-title': a.title = str(d.aiTitle) || str(d.customTitle) || a.title; touch(a); break;
    case 'summary': if (!a.title) { a.title = str(d.summary); touch(a); } break;
    case 'call-started': { const l = toolLine(d.name, d.input); pushEv(a, { t: ts, k: 'go', id: d.toolUseId }); setStatus(a, 'working', `${d.name}: ${l.s}`); a.activityDesc = !!l.desc; break; }
    case 'cost-state': {
      // Written when a Claude Code process exits (no timestamp), cumulative for that process: keep the last per process.
      const models = {};
      for (const [m, u] of Object.entries(d.modelUsage || {})) if (num(u?.costUSD)) models[m] = num(u.costUSD);
      (a._costs ||= dict())[num(d.startTime)] = { usd: num(+d.totalCostUSD), models, api: num(+d.totalAPIDuration), tool: num(+d.totalToolDuration) };
      a.cost = Object.values(a._costs).reduce((n, c) => n + c.usd, 0);
      pushEv(a, { t: a.lastTs || ts, k: 'cost' });
      touch(a); break;
    }
    case 'pr-link':
      // A pull request's address: https on a site of the internet only (a session's file says it; it becomes a link).
      const prUrl = typeof d.prUrl === 'string' && /^https:\/\/(?!(localhost|127\.|\[|0\.|10\.|192\.168\.|169\.254\.)|[^/]*\.local[:/])[^\s/]+\//i.test(d.prUrl) ? d.prUrl : '';
      if (prUrl && !(a._prs ||= new Set()).has(prUrl)) { a._prs.add(prUrl); pushEv(a, { t: ts, k: 'pr', n: num(d.prNumber), url: prUrl, s: `Opened pull request #${num(d.prNumber)}` }); }
      break;
    case 'permission-mode': a.pmode = str(d.permissionMode) || a.pmode; break;
    case 'api-request': { const e = str(d.params?.output_config?.effort); if (e && e !== a.effort) { a.effort = e; touch(a); } break; }
    case 'api-request-shape': startShape(a, d.shape); break;
    case 'queue-operation':
      if (d.operation === 'enqueue' && typeof d.content === 'string' && d.content.includes('<task-notification>')) bgNotice(a, d.content, ts);
      break;
    case 'attachment': attachment(a, d.attachment || {}, ts); break;
    case 'system':
      if (d.subtype === 'turn_duration') { pushEv(a, { t: ts, k: 'turn', ms: num(d.durationMs) }); setStatus(a, 'idle', ''); }
      else if (d.subtype === 'compact_boundary') {
        const m = d.compactMetadata || {}, c = { preTokens: num(m.preTokens), postTokens: num(m.postTokens), durationMs: num(m.durationMs), trigger: String(m.trigger || '') };
        a.compactions++;
        if (c.trigger === 'auto' && c.preTokens > a.ctxMax) a.ctxMax = c.preTokens;
        pushEv(a, { t: ts, k: 'sys', s: 'Context compacted', cmp: { pre: c.preTokens || 0, post: c.postTokens || 0, trig: c.trigger || '', ms: c.durationMs || 0 } });
        touch(a);
      } else if (d.subtype === 'api_error') pushEv(a, { t: ts, k: 'err', s: oneLine(d.content || d.error?.message || 'API error', 400), ...(num(d.retryAttempt) ? { retry: num(d.retryAttempt), max: num(d.maxRetries) } : {}) });
      else if (d.subtype === 'stop_hook_summary') {
        // With several Stop hooks and an error, the record does not say which one failed: ok is then unknown (null).
        const hs = d.hookInfos || [], failed = (d.hookErrors || []).length > 0;
        for (const h of hs) pushEv(a, { t: ts, k: 'hook', s: stopName(h.command), cmd: oneLine(h.command, 200), ms: num(h.durationMs), ok: !failed ? true : hs.length === 1 ? false : null });
      }
      else if (d.subtype === 'model_refusal_fallback') pushEv(a, { t: ts, k: 'sys', s: `${d.originalModel || 'The model'} declined, ${d.fallbackModel || 'another model'} took over` });
      break;
    case 'user': {
      if (d.isMeta) { skillLoaded(a, d.message?.content, ts); break; }
      const c = d.message?.content;
      const blocks = typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : [];
      for (const b of blocks) {
        if (b.type === 'tool_result') {
          const text = blockText(b.content), r = d.toolUseResult;
          const task = (r && typeof r === 'object' && (r.backgroundTaskId || r.taskId)) || (/running in background with ID: (\w+)|\(task (\w+)/.exec(text) || []).slice(1).find(Boolean);
          const pd = d.permissionDecision || {}, deny = str(d.toolDenialKind) || (pd.decision === 'reject' ? 'rejected' : '');
          const by = pd.source ? (String(pd.source).startsWith('user') ? 'you' : str(pd.reasonType) || 'settings') : '';
          pushEv(a, { t: ts, k: 'tres', id: str(b.tool_use_id), ok: !b.is_error, s: clip(text, 1500), ...(str(task) ? { task: str(task) } : {}),
            ...(by ? { by } : {}), ...(deny ? { deny, ...(str(pd.classifierCategory) ? { cat: str(pd.classifierCategory) } : {}) } : {}) });
          const bg = a.background[b.tool_use_id];
          if (bg && (b.is_error || !task)) delete a.background[b.tool_use_id]; else if (bg) bg.task = task;
          // A background command the agent stopped is over, whether or not a notice follows.
          const stopped = a._stops?.get(b.tool_use_id);
          if (stopped && !b.is_error) for (const [k, v] of Object.entries(a.background)) if (v.task === stopped) delete a.background[k];
          const sub = !a._quiet && agents.get(subByTool.get(b.tool_use_id));
          if (sub && sub.status !== 'done') setStatus(sub, 'done', '');
          setStatus(a, 'working', 'thinking');
        } else if (b.type === 'text' && b.text && /<command-name>/.test(b.text)) {
          const cmd = /<command-name>\/?([^<\s]+)<\/command-name>/.exec(b.text)?.[1];
          if (cmd) a._slash = cmd;
        } else if (b.type === 'text' && b.text && !isNoise(b.text)) {
          if (b.text.includes('<task-notification>')) bgNotice(a, b.text, ts);
          if (b.text.startsWith('[Request interrupted')) { pushEv(a, { t: ts, k: 'sys', s: 'Interrupted' }); setStatus(a, 'idle', ''); continue; }
          pushEv(a, { t: ts, k: 'user', s: clip(b.text) });
          if (!a.title) a.title = oneLine(b.text, 80);
          setStatus(a, 'working', 'thinking');
        }
      }
      break;
    }
    case 'assistant': {
      const m = d.message || {};
      if (str(m.model) && m.model !== '<synthetic>') a.model = m.model;
      const u = m.usage && Object.fromEntries(Object.entries(m.usage).map(([k, v]) => [k, num(v)]));
      if (u) {
        a.ctx = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
        // One response is written as one line per content block, each repeating its usage: count it once.
        const key = m.id || `${ts}:${a.ctx}`, msgs = (a._msgs ||= new Map());
        let rec = msgs.get(key);
        if (!rec) {
          a.tok.in += u.input_tokens || 0; a.tok.cr += u.cache_read_input_tokens || 0; a.tok.cw += u.cache_creation_input_tokens || 0;
          rec = { out: 0, use: { t: ts, k: 'use', c: a.ctx, m: m.model || a.model, o: 0 } };
          msgs.set(key, rec);
          pushEv(a, rec.use);
          const miss = m.diagnostics?.cache_miss_reason;
          if (num(miss?.cache_missed_input_tokens)) { a.misses++; pushEv(a, { t: ts, k: 'miss', why: String(miss.type || ''), n: num(miss.cache_missed_input_tokens) }); }
        }
        const dOut = Math.max(0, (u.output_tokens || 0) - rec.out);
        a.out += dOut; a.tok.out += dOut; rec.out = Math.max(rec.out, u.output_tokens || 0); rec.use.o += dOut;
      }
      let tool = false;
      for (const b of m.content || []) {
        if (b.type === 'text' && b.text?.trim()) pushEv(a, { t: ts, k: 'text', s: clip(b.text, 8000) });
        else if (b.type === 'thinking' && b.thinking?.trim()) pushEv(a, { t: ts, k: 'think', s: clip(b.thinking, 2000) });
        else if (b.type === 'tool_use') {
          tool = true; a.tools++;
          const sub = !a._quiet && agents.get(subByTool.get(b.id));
          if (!a._quiet) toolOwner.set(b.id, a.id);
          if (sub && sub.id !== a.id && sub.parentId !== a.id) { sub.parentId = a.id; touch(sub); }
          const l = toolLine(b.name, b.input), i = b.input || {};
          const bg = (i.run_in_background || b.name === 'Monitor') && b.name !== 'Agent' && b.name !== 'Task';
          const target = STOPPERS.test(b.name) || /^(TaskOutput|BashOutput)$/.test(b.name) ? str(i.task_id) || str(i.shell_id) || str(i.bash_id) : undefined;
          pushEv(a, { t: ts, k: 'tool', id: str(b.id), n: str(b.name), ...l, ...(bg ? { bg: 1 } : {}), ...(target ? { target } : {}) });
          if (bg) a.background[b.id] = { id: str(b.id), n: str(b.name), s: l.s, d: l.d || '', t: ts };
          if (target && STOPPERS.test(b.name)) (a._stops ||= new Map()).set(b.id, target);
          if (b.name === 'SubagentHandback' && a.kind === 'subagent') a._finished = true;
          if (b.name === 'Skill') a._skillAsked = true;
          const asks = b.name === 'AskUserQuestion' || b.name === 'ExitPlanMode';
          setStatus(a, asks ? 'waiting' : 'working', `${b.name}: ${l.s}`);
          a.activityDesc = !!l.desc;
        }
      }
      // Any final stop reason ends the turn (refusals, max tokens...), not only end_turn.
      if (!tool && m.stop_reason && m.stop_reason !== 'tool_use') setStatus(a, 'idle', '');
      else if (!tool && !m.stop_reason) setStatus(a, 'working', 'writing');
      break;
    }
  }
}

function parseCodex(a, d) {
  const t = d.timestamp ? Date.parse(d.timestamp) : 0;
  if (t > a.lastTs) a.lastTs = t;
  const ts = t || now();
  const p = d.payload || {};
  if (d.type === 'session_meta') { a.cwd = str(p.cwd) || a.cwd; a.sid = p.id || a.sid; touch(a); }
  else if (d.type === 'turn_context') { a.model = str(p.model) || a.model; touch(a); }
  else if (d.type === 'event_msg') {
    if (p.type === 'user_message') {
      const s = String(p.message || '').replace(/^# Context from my IDE setup:[\s\S]*?## My request for Codex:\s*/, '');
      pushEv(a, { t: ts, k: 'user', s: clip(s) });
      if (!a.title) a.title = oneLine(s, 80);
      setStatus(a, 'working', 'thinking');
    } else if (p.type === 'agent_message') pushEv(a, { t: ts, k: 'text', s: clip(p.message, 8000) });
    else if (p.type === 'agent_reasoning') pushEv(a, { t: ts, k: 'think', s: clip(p.text, 2000) });
    else if (p.type === 'token_count' && p.info) {
      a.ctx = num(p.info.last_token_usage?.input_tokens) || a.ctx;
      a.out = num(p.info.total_token_usage?.output_tokens) || a.out; touch(a);
    } else if (p.type === 'task_complete') setStatus(a, 'idle', '');
    else if (p.type === 'turn_aborted') { pushEv(a, { t: ts, k: 'sys', s: 'Interrupted' }); setStatus(a, 'idle', ''); }
    else if (p.type === 'error') pushEv(a, { t: ts, k: 'err', s: oneLine(p.message, 400) });
  } else if (d.type === 'response_item') {
    if (/(function|custom_tool|local_shell)_call$/.test(p.type)) {
      let args = p.arguments ?? p.input ?? p.action;
      try { if (typeof args === 'string') args = JSON.parse(args); } catch {}
      const name = p.name || 'shell', line = toolLine(name, args);
      a.tools++;
      pushEv(a, { t: ts, k: 'tool', id: p.call_id || p.id, n: name, ...line });
      setStatus(a, 'working', `${name}: ${line.s}`);
      a.activityDesc = !!line.desc;
    } else if (/_call_output$/.test(p.type)) {
      const out = typeof p.output === 'string' ? p.output : JSON.stringify(p.output);
      let ok = true; try { ok = (JSON.parse(out).metadata?.exit_code ?? 0) === 0; } catch {}
      pushEv(a, { t: ts, k: 'tres', id: p.call_id, ok, s: clip(out, 1500) });
    }
  }
}

// ---------- transcript discovery and tailing ----------
const idFor = (engine, sid) => (engine === 'claude' ? 'c:' : 'x:') + sid;

function classify(file) {
  const croot = claudeRootOf(file);
  if (croot) {
    const rel = path.relative(croot, file).split(path.sep);
    if (rel.length === 2 && rel[1].endsWith('.jsonl')) {
      const id = idFor('claude', rel[1].slice(0, -6));
      ensureAgent(id, { engine: 'claude', sid: rel[1].slice(0, -6) });
      return { agentId: id, engine: 'claude' };
    }
    if (rel.length === 4 && rel[2] === 'subagents' && /^agent-.+\.jsonl$/.test(rel[3])) {
      const sessionId = idFor('claude', rel[1]);
      ensureAgent(sessionId, { engine: 'claude', sid: rel[1] });
      const id = `${sessionId}/${rel[3].slice(6, -6)}`;
      ensureAgent(id, { engine: 'claude', kind: 'subagent', parentId: agents.get(id)?.parentId || sessionId, status: 'working' });
      readMeta(file.slice(0, -6) + '.meta.json');
      return { agentId: id, engine: 'claude' };
    }
  } else if (file.startsWith(CODEX_ROOT + path.sep) && /rollout-.+\.jsonl$/.test(file)) {
    const sid = path.basename(file, '.jsonl').slice(-36);
    const id = idFor('codex', sid);
    ensureAgent(id, { engine: 'codex', sid });
    return { agentId: id, engine: 'codex' };
  }
  return null;
}

function readMeta(metaFile) {
  // A small regular file, opened without following a link or waiting (a FIFO): the agent writes the VM's folders.
  let m;
  try {
    const fd = fs.openSync(metaFile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try { const st = fs.fstatSync(fd); if (!st.isFile() || st.size > 64e3) return; m = JSON.parse(fs.readFileSync(fd, 'utf8')); } finally { fs.closeSync(fd); }
  } catch { return; }
  if (!m || typeof m !== 'object') return;
  const rel = path.relative(claudeRootOf(metaFile) || CLAUDE_ROOT, metaFile).split(path.sep);
  const id = `${idFor('claude', rel[1])}/${rel[3].slice(6, -10)}`;
  const a = agents.get(id); if (!a) return;
  a.agentType = str(m.agentType) || a.agentType;
  if (str(m.description)) a.title = m.description;
  if (str(m.model)) a.model = m.model;
  if (m.toolUseId) { subByTool.set(m.toolUseId, id); a.toolUseId = m.toolUseId; a.parentId = toolOwner.get(m.toolUseId) || a.parentId; }
  if (m.finished) { a._finished = true; setStatus(a, 'done', ''); }
  touch(a);
}

function readNew(file, initial) {
  let info = files.get(file);
  if (!info) { const c = classify(file); if (!c) return; let real; try { real = fs.realpathSync(file); } catch { return; } info = { ...c, real, offset: 0, rest: Buffer.alloc(0) }; files.set(file, info); agentFile.set(c.agentId, file); }
  let size; try { size = fs.statSync(file).size; } catch { return; }
  if (size < info.offset) { info.offset = 0; info.rest = Buffer.alloc(0); }
  if (size === info.offset) return;
  let start = info.offset, skipFirst = false;
  const a = agents.get(info.agentId); if (!a) return;
  if (initial && size - start > TAIL_BYTES) { start = size - TAIL_BYTES; skipFirst = true; scanHead(file, a, info); }
  // At most the tail's size at once: a file that grows by gigabytes at a time is read from its end.
  if (size - start > TAIL_BYTES) { start = size - TAIL_BYTES; skipFirst = true; info.rest = Buffer.alloc(0); }
  const buf = Buffer.alloc(size - start);
  let fd; try { fd = openLog(file, info); } catch { return; }
  try { fs.readSync(fd, buf, 0, buf.length, start); } catch { return; } finally { fs.closeSync(fd); }
  info.offset = size;
  const all = Buffer.concat([info.rest, buf]);
  const cut = all.lastIndexOf(10), dropFirst = info.cutLine;
  info.rest = all.subarray(cut + 1);
  if (cut >= 0) info.cutLine = false;
  // A line that never ends is dropped past the tail's size, with the rest of it when it comes: not kept growing in memory.
  if (info.rest.length > TAIL_BYTES) { info.rest = Buffer.alloc(0); info.cutLine = true; }
  if (cut < 0) return;
  const lines = all.subarray(0, cut).toString('utf8').split('\n');
  if (skipFirst || dropFirst) lines.shift();
  const parse = info.engine === 'claude' ? parseClaude : parseCodex;
  for (const l of lines) parseLine(a, parse, l);
}
// A session's file, opened as a regular file without following a link or waiting (a FIFO), and still where it was found:
// the agent writes the VM's folders, and could swap the file, or a folder above it, for a link.
function openLog(file, info) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try { if (!fs.fstatSync(fd).isFile() || fs.realpathSync(file) !== info.real) throw new Error('not the file found'); } catch (e) { fs.closeSync(fd); throw e; }
  return fd;
}
// One line of a session's file: an object, or skipped; a line the parser can't take is skipped, never the server's end.
function parseLine(a, parse, l) {
  if (!l) return;
  let d; try { d = JSON.parse(l); } catch { return; }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return;
  try { parse(a, d); } catch {}
}

// When only the tail of a long transcript is read, pick up its title from the head.
function scanHead(file, a, info) {
  const engine = info.engine, buf = Buffer.alloc(64 * 1024);
  let fd; try { fd = openLog(file, info); } catch { return; }
  let n; try { n = fs.readSync(fd, buf, 0, buf.length, 0); } catch { return; } finally { fs.closeSync(fd); }
  for (const l of buf.subarray(0, n).toString('utf8').split('\n').slice(0, -1)) {
    let d; try { d = JSON.parse(l); } catch { continue; }
    if (!d || typeof d !== 'object') continue;
    if (engine === 'claude' && (d.type === 'ai-title' || d.type === 'summary' || (d.type === 'user' && !d.isMeta && typeof d.message?.content === 'string' && !isNoise(d.message.content)))) {
      a.title = str(d.aiTitle) || str(d.summary) || a.title || oneLine(d.message.content, 80);
      if (d.type === 'ai-title') return;
    }
    if (engine === 'codex' && d.type === 'session_meta') { a.cwd = str(d.payload?.cwd); a.sid = str(d.payload?.id); }
  }
}

function walk(dir, depth, out) {
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && depth > 0 && e.name !== 'tool-results' && e.name !== 'memory') walk(p, depth - 1, out);
    else if (e.isFile() && e.name.endsWith('.jsonl')) { try { const m = fs.statSync(p).mtimeMs; if (m > now() - LOOKBACK_MS) out.push(p); } catch {} }
  }
}

function watchRoot(root, depth) {
  if (!fs.existsSync(root)) return;
  const rootReal = fs.realpathSync(root);
  const found = [];
  walk(root, depth, found);
  // Main transcripts first so helpers can find the tool call that started them.
  found.sort((x, y) => x.includes(`${path.sep}subagents${path.sep}`) - y.includes(`${path.sep}subagents${path.sep}`));
  for (const f of found) readNew(f, true);
  const pending = new Set();
  let t = null;
  try {
    fs.watch(root, { recursive: true }, (_, rel) => {
      if (!rel) return;
      pending.add(path.join(root, rel));
      t ||= setTimeout(() => {
        t = null;
        const list = [...pending]; pending.clear();
        list.sort((x, y) => x.includes('subagents') - y.includes('subagents'));
        for (const f of list) {
          // A link is never followed, not even a folder swapped for one on the way: in a VM's folder the agent writes, it
          // could lead anywhere on the Mac. The file's true path must still be inside the watched folder.
          try { if (fs.lstatSync(f).isSymbolicLink() || !fs.realpathSync(f).startsWith(rootReal + path.sep)) continue; } catch { continue; }
          if (f.endsWith('.jsonl')) readNew(f, !files.has(f));
          else if (f.endsWith('.meta.json')) readMeta(f);
        }
      }, 25);
    });
  } catch (e) { console.error(`Cannot watch ${root}: ${e.message}`); }
}

// ---------- running sessions: Claude Code's own list of them ----------
// Claude Code writes sessions/<pid>.json for each running session (undocumented). Its status says whether the
// session is busy, idle, or waiting at a prompt in its terminal (a permission request, for one), and since when.
let running = new Map(); // agent id -> { pid, status }
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
function readRegistry() {
  let names;
  try { names = fs.readdirSync(REGISTRY).filter(n => n.endsWith('.json')); } catch { return; }
  const seen = new Map();
  for (const n of names) {
    let d;
    try { d = JSON.parse(fs.readFileSync(path.join(REGISTRY, n), 'utf8')); } catch { return; } // being rewritten: wait for the next pass rather than call it closed
    if (d && typeof d.sessionId === 'string' && Number.isInteger(d.pid) && alive(d.pid)) seen.set(idFor('claude', d.sessionId), { pid: d.pid, status: String(d.status || ''), since: Number.isFinite(d.statusUpdatedAt) ? d.statusUpdatedAt : 0 });
  }
  for (const [id, r] of seen) {
    const a = agents.get(id);
    if (a && (a.term?.status !== r.status || a.term?.since !== r.since || a.closedAt)) { a.term = { status: r.status, since: r.since }; a.closedAt = 0; touch(a); }
  }
  for (const id of running.keys()) {
    const a = agents.get(id);
    if (!seen.has(id) && a?.term) { a.term = null; a.closedAt = now(); touch(a); }
  }
  running = seen;
}

// Sessions run with patchguard: which profile, and how many different things got blocked.
function readGuards() {
  for (const [sid, g] of G.scanLogs()) {
    const a = agents.get('c:' + sid);
    if (a && JSON.stringify(a.guard) !== JSON.stringify(g)) { a.guard = g; touch(a); }
  }
}

// ---------- the one action: bring a session's terminal forward (macOS) ----------
const sh = (cmd, args) => new Promise(ok => execFile(cmd, args, { timeout: 8000 }, (err, out) => ok({ err, out: String(out || '').trim() })));
// The terminal device of a process, and the app that hosts it: the first ancestor inside an .app bundle,
// skipping bundles that tools carry inside a framework (Python's, for one).
async function hostOf(pid) {
  const procs = new Map();
  for (const line of (await sh('ps', ['-axo', 'pid=,ppid=,tty=,comm='])).out.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    if (m) procs.set(+m[1], { ppid: +m[2], tty: m[3], comm: m[4] });
  }
  const me = procs.get(pid);
  if (!me) return null;
  let app = null, tmux = false;
  for (let p = me, i = 0; p && i < 50; p = procs.get(p.ppid), i++) {
    if (path.basename(p.comm).startsWith('tmux')) tmux = true;
    const m = p.comm.match(/^(.*?\.app)\//);
    if (m && !m[1].includes('.framework/')) { app = m[1]; break; }
  }
  return { tty: /^ttys\d+$/.test(me.tty) ? `/dev/${me.tty}` : null, app, tmux };
}
// Apps that can select the exact tab showing a terminal device. The tty is checked above, so it is safe to embed.
const PICK_TAB = {
  Terminal: tty => `tell application id "com.apple.Terminal"
  repeat with w in windows
    repeat with t in tabs of w
      if tty of t is "${tty}" then
        set selected of t to true
        set index of w to 1
        activate
        return "ok"
      end if
    end repeat
  end repeat
end tell
return "missing"`,
  iTerm: tty => `tell application id "com.googlecode.iterm2"
  repeat with w in windows
    repeat with t in tabs of w
      repeat with s in sessions of t
        if tty of s is "${tty}" then
          tell w to select
          tell t to select
          tell s to select
          activate
          return "ok"
        end if
      end repeat
    end repeat
  end repeat
end tell
return "missing"`,
};
// VS Code and its forks cannot pick a terminal from outside, but their CLI lists the open windows, titled with
// their folder's name: opening that folder focuses its window.
const EDITORS = { 'Visual Studio Code': 'code', 'Visual Studio Code - Insiders': 'code-insiders', Cursor: 'cursor', Windsurf: 'windsurf', VSCodium: 'codium' };
async function editorFolder(app, name, cwd) {
  const { out } = await sh(path.join(app, 'Contents', 'Resources', 'app', 'bin', EDITORS[name]), ['--status']);
  const names = new Set();
  for (const m of out.matchAll(/Window \((.*)\)\s*$/gm)) for (const part of m[1].split(' — ')) names.add(part.trim());
  return pickFolder(names, cwd);
}
// The deepest folder holding cwd whose name is a window's.
// shortcut: matches by name, so a window on another folder with the same name makes the editor open a new window; read the full path from the editor if that bites.
const pickFolder = (names, cwd) => { for (let d = cwd; d && d !== path.dirname(d); d = path.dirname(d)) if (names.has(path.basename(d))) return d; return null; };

async function showTerminal(id) {
  let a = agents.get(id);
  while (a?.kind === 'subagent' && agents.has(a.parentId)) a = agents.get(a.parentId); // helpers run inside their lead's process
  const r = a && running.get(a.id);
  if (!r) return [404, { error: 'This session is not running anymore.' }];
  if (process.platform !== 'darwin') return [501, { error: 'Going to the terminal works on macOS only for now.' }];
  const h = await hostOf(r.pid);
  if (!h?.app) return [404, { error: h?.tmux ? 'This session runs inside tmux, which Patchbay cannot switch to yet.' : 'Patchbay cannot tell which app shows this session.' }];
  const name = path.basename(h.app, '.app'), tab = h.tty && PICK_TAB[name];
  if (tab) {
    const { err, out } = await sh('osascript', ['-e', tab(h.tty)]);
    if (!err && out === 'ok') return [200, { message: `Opened its tab in ${name}.` }];
    if (err && /-1743|not authori[sz]ed/i.test(err.message)) return [403, { error: `macOS did not let Patchbay control ${name}. Allow it in System Settings, Privacy & Security, Automation.` }];
  }
  const folder = EDITORS[name] ? await editorFolder(h.app, name, a.cwd) : null;
  const { err } = await sh('open', ['-a', h.app, ...(folder ? [folder] : [])]);
  if (err) return [500, { error: `Could not bring ${name} forward.` }];
  if (folder) return [200, { message: `Brought forward the ${name} window for ${path.basename(folder)}. The session is in its terminal panel.` }];
  if (tab) return [200, { message: `Brought ${name} forward, but none of its tabs shows this session.` }];
  if (EDITORS[name]) return [200, { message: `Brought ${name} forward. Patchbay could not tell which window: look for ${path.basename(a.cwd || '') || 'this session'}.` }];
  return [200, { message: `Brought ${name} forward. Patchbay cannot pick the tab in ${name}: look for the one running this session.` }];
}

// ---------- history: a session's full transcript, rebuilt on demand ----------
const HISTORY_MAX = 40 * 1024 * 1024;
// One full read serves both the history and the report, until the transcript grows.
const parsed = new Map(); // agent id -> { size, tmp }
function parseFull(id) {
  const file = agentFile.get(id), info = file && files.get(file);
  if (!info) return null;
  let size, buf;
  try { size = fs.statSync(file).size; } catch { return null; }
  const hit = parsed.get(id);
  if (hit?.size === size) return hit.tmp;
  try {
    const start = Math.max(0, size - HISTORY_MAX), fd = openLog(file, info);
    buf = Buffer.alloc(size - start);
    try { fs.readSync(fd, buf, 0, buf.length, start); } finally { fs.closeSync(fd); }
  } catch { return null; }
  const tmp = { ...blankAgent(id), tok: { in: 0, cr: 0, cw: 0, out: 0 }, kind: agents.get(id)?.kind || 'session', _quiet: true };
  const parse = info.engine === 'claude' ? parseClaude : parseCodex;
  for (const l of buf.toString('utf8').split('\n')) parseLine(tmp, parse, l);
  // Kept as the page receives it: no thinking, long texts cut. A cached session then weighs little.
  tmp.events = tmp.events.filter(e => e.k !== 'think').map(e => ({ ...e, ...(typeof e.s === 'string' ? { s: clip(e.s, e.k === 'text' || e.k === 'user' ? 3000 : e.k === 'tres' ? 400 : 600) } : {}), ...(e.d ? { d: clip(e.d, 600) } : {}) }));
  parsed.delete(id); parsed.set(id, { size, tmp });
  if (parsed.size > 24) parsed.delete(parsed.keys().next().value); // the oldest read
  return tmp;
}
function fullEvents(id) {
  const tmp = parseFull(id);
  if (!tmp) return agents.get(id)?.events || [];
  return tmp.events;
}
async function history(id, provider = openCode) {
  const list = [...agents.values()].filter(a => a.id === id || a.id.startsWith(`${id}/`));
  const events = {};
  const seen = new Set([id]);
  const children = new Map();
  if (id.startsWith('o:')) for (const a of agents.values()) if (a.parentId) {
    if (!children.has(a.parentId)) children.set(a.parentId, []);
    children.get(a.parentId).push(a);
  }
  let warning;
  function skipDeleted(err) {
    if (!oc.sessionMissing(err)) throw err;
    warning = 'Replay excludes deleted OpenCode helpers.';
  }
  for (const a of list) {
    if (a.engine !== 'opencode') { events[a.id] = fullEvents(a.id); continue; }
    if (!provider.connected) throw new Error('OpenCode disconnected');
    try { events[a.id] = await provider.history(a.sid); }
    catch (err) {
      if (oc.sessionMissing(err) && agents.get(a.id) === a) unavailableOpenCode(a.sid, true, provider);
      if (a.id === id) throw err;
      skipDeleted(err);
      continue;
    }
    for (const child of children.get(a.id) || []) if (!seen.has(child.id)) {
      seen.add(child.id);
      list.push(child);
    }
    // A long-running session may have started helpers before the live lookback window.
    for (const e of events[a.id]) if (e.child && !seen.has('o:' + e.child)) {
      seen.add('o:' + e.child);
      const s = await provider.session(e.child).catch(skipDeleted);
      if (s?.parentID === a.sid && !s.fork) list.push(oc.buildAgent(s));
    }
  }
  return { agents: list.filter(a => events[a.id]).map(({ id, engine, title, kind, parentId, agentType, toolUseId, model }) => ({ id, engine, title, kind, parentId, agentType, toolUseId, model })),
    events, warning };
}

// ---------- report: a session's numbers, per run and in total (GET /api/report/:id, documented in the README) ----------
const isRunStart = e => e.k === 'user' && !/^\s*(<(task-notification|agent-message|system-reminder)|\[SYSTEM NOTIFICATION)/.test(e.s);
const median = xs => { if (!xs.length) return 0; const s = [...xs].sort((x, y) => x - y); return s[s.length >> 1]; };
// Merged intervals, and their total length.
function merge(iv) {
  const out = [];
  for (const [a, b] of [...iv].sort((x, y) => x[0] - y[0])) { const l = out[out.length - 1]; if (l && a <= l[1]) l[1] = Math.max(l[1], b); else out.push([a, b]); }
  return out;
}
const spanOfEvents = evs => { const t = evs.map(e => e.t).filter(Boolean); return t.length ? [Math.min(...t), Math.max(...t)] : [0, 0]; };
const spanOf = iv => merge(iv).reduce((n, [a, b]) => n + b - a, 0);
// Measured times in a stretch of a lead's work: tool calls open (from the call to its result), helpers at work
// (from each helper's own first to last line: helpers started in the background return their call at once),
// your answers awaited, hooks running. Nothing is inferred: the rest of the time is left unnamed.
function runTimes(evs, t0, t1, helperSpans = []) {
  const res = new Map(), iv = { tools: [], helpers: [], answers: [] };
  for (const e of evs) if (e.k === 'tres') res.set(e.id, e);
  for (const e of evs) {
    if (e.k !== 'tool' || e.t < t0 || e.t > t1) continue;
    const r = res.get(e.id);
    if (!r || r.t > t1) continue; // no result in this stretch: its length is not known
    const cat = e.n === 'Agent' || e.n === 'Task' ? 'helpers' : e.n === 'AskUserQuestion' || e.n === 'ExitPlanMode' ? 'answers' : 'tools';
    if (r.t > e.t) iv[cat].push([e.t, r.t]);
  }
  for (const [a, b] of helperSpans) if (b > t0 && a < t1) iv.helpers.push([Math.max(a, t0), Math.min(b, t1)]);
  return { span: t1 - t0, toolCalls: spanOf(iv.tools), helpers: spanOf(iv.helpers), answers: spanOf(iv.answers),
    hooks: evs.filter(e => e.k === 'hook' && e.t >= t0 && e.t <= t1).reduce((n, e) => n + e.ms, 0) };
}
// The report's sections for one stretch of work, the whole session or one run: the lead's events in it and the helpers it started.
function sections(id, evs, crew, t0, t1) {
  const allEvs = [...evs.map(e => ({ e, who: id })), ...crew.flatMap(x => x.p.events.map(e => ({ e, who: x.live.id })))];
  const leadUses = evs.filter(e => e.k === 'use');
  const misses = allEvs.filter(x => x.e.k === 'miss').map(x => x.e), why = dict();
  for (const m of misses) why[m.why] = (why[m.why] || 0) + 1;

  const toolById = new Map(allEvs.filter(x => x.e.k === 'tool').map(x => [x.e.id, x.e]));
  const goById = new Map(allEvs.filter(x => x.e.k === 'go').map(x => [x.e.id, x.e.t]));
  const decided = dict(), blocked = [];
  for (const { e } of allEvs) if (e.k === 'tres') {
    // Answering a question or a plan is not approving a call.
    const asked = /^(AskUserQuestion|ExitPlanMode)$/.test(toolById.get(e.id)?.n || '');
    if (e.by) { const k = asked ? 'answered' : e.by; decided[k] = (decided[k] || 0) + 1; }
    if (e.deny) blocked.push({ t: e.t, tool: toolById.get(e.id)?.n || '', what: toolById.get(e.id)?.s || '', why: e.deny, ...(e.cat ? { cat: e.cat } : {}) });
  }

  const skills = dict(), mcp = dict(), hooks = dict();
  const resById = new Map(allEvs.filter(x => x.e.k === 'tres').map(x => [x.e.id, x.e]));
  for (const { e } of allEvs) {
    // A plugin's skill is called plugin:name, and its folder is just name.
    if (e.k === 'tool' && e.n === 'Skill') { const s = skills[skillKey(e.s)] ||= { name: e.s, calls: 0, by: e.via === 'you' ? 'you' : 'agent' }; s.calls++; s.name = e.s; }
    if (e.k === 'tool' && str(e.n).startsWith('mcp__')) {
      const [, server, tool] = /^mcp__(.+?)__(.*)$/.exec(e.n) || [, e.n, ''], r = resById.get(e.id);
      const s = mcp[server] ||= { server, calls: 0, errors: 0, fromCall: [], fromStart: [], tools: dict() };
      s.calls++; s.tools[tool] = (s.tools[tool] || 0) + 1;
      if (r) { if (!r.ok) s.errors++; s.fromCall.push(r.t - e.t); if (goById.has(e.id)) s.fromStart.push(r.t - goById.get(e.id)); }
    }
    if (e.k === 'hook') { const h = hooks[e.s] ||= { name: e.s, runs: 0, failed: 0, unknown: 0, ms: [] }; h.runs++; h.ms.push(e.ms); if (e.ok === false) h.failed++; if (e.ok === null) h.unknown++; }
  }
  const helpers = crew.map(({ live, p }) => {
    const t = p.events.map(e => e.t).filter(Boolean);
    return { id: live.id, title: live.title, type: live.agentType || 'general-purpose', model: p.model || live.model, ms: t.length ? Math.max(...t) - Math.min(...t) : 0,
      actions: p.tools, tokens: { in: p.tok.in + p.tok.cr + p.tok.cw, out: p.tok.out } };
  });
  return {
    cache: { misses: misses.length, tokensMissed: misses.reduce((n, m) => n + m.n, 0), reasons: why },
    context: { first: leadUses[0]?.c || null, largest: Math.max(0, ...leadUses.map(e => e.c)), compactions: evs.filter(e => e.cmp).map(e => ({ t: e.t, ...e.cmp })) },
    time: { turns: evs.filter(e => e.k === 'turn').reduce((n, e) => n + (e.ms || 0), 0), ...runTimes(evs, t0, t1, crew.map(x => spanOfEvents(x.p.events))) },
    decisions: { ...decided, blocked },
    extensions: {
      skills: Object.values(skills),
      // A call can wait for others before it starts. When every call's start is recorded, time it from there.
      mcp: Object.values(mcp).map(s => { const started = s.fromStart.length && s.fromStart.length === s.fromCall.length;
        return { server: s.server, label: serverLabel(s.server, Object.keys(s.tools)), calls: s.calls, errors: s.errors, medianMs: median(started ? s.fromStart : s.fromCall), timedFrom: started ? 'start' : 'call', tools: s.tools }; }).sort((x, y) => y.calls - x.calls),
      hooks: Object.values(hooks).map(h => ({ name: h.name, runs: h.runs, failed: h.failed, failedUnknown: h.unknown, medianMs: median(h.ms), maxMs: Math.max(0, ...h.ms), totalMs: h.ms.reduce((n, x) => n + x, 0) })).sort((x, y) => y.totalMs - x.totalMs),
      helpers,
    },
    results: { prs: evs.filter(e => e.k === 'pr').map(e => ({ t: e.t, number: e.n, url: e.url })), filesChangedOutside: evs.filter(e => e.k === 'uedit').map(e => ({ t: e.t, file: e.s })) },
    retries: allEvs.filter(x => x.e.retry).length,
  };
}
// Only what the transcripts record or what is measured from their timestamps. Totals are left out when the history was cut.
function report(id) {
  if (!agents.has(id) || id.startsWith('o:')) return null;
  const team = [...agents.values()].filter(a => a.id === id || a.id.startsWith(`${id}/`));
  const full = team.map(a => ({ live: a, p: parseFull(a.id) || { ...a, events: a.events } }));
  const L = full.find(x => x.live.id === id).p, evs = L.events, crewAll = full.filter(x => x.live.id !== id);
  const leadUses = evs.filter(e => e.k === 'use');

  // Runs, cut the way the page cuts them: one per prompt you sent. A run read from its prompt on is complete, so each has its own sections, cost aside.
  const starts = evs.filter(isRunStart);
  const runs = starts.map((u, i) => {
    const next = starts[i + 1]?.t ?? Infinity, mine = evs.filter(e => e.t >= u.t && e.t < next);
    const crew = crewAll.filter(x => x.p.events[0] && x.p.events[0].t >= u.t && x.p.events[0].t < next);
    const t1 = Math.max(u.t + 1000, ...mine.map(e => e.t), ...crew.map(x => x.p.events[x.p.events.length - 1].t));
    const us = [...mine, ...crew.flatMap(x => x.p.events)].filter(e => e.k === 'use');
    return { i, t0: u.t, t1, prompt: oneLine(u.s, 200), actions: mine.filter(e => e.k === 'tool').length + crew.reduce((n, x) => n + x.p.events.filter(e => e.k === 'tool').length, 0),
      helpers: crew.length, tokens: { in: us.reduce((n, e) => n + e.c, 0), out: us.reduce((n, e) => n + e.o, 0) }, ...sections(id, mine, crew, u.t, t1) };
  });
  let historyCut = false;
  try { historyCut = fs.statSync(agentFile.get(id)).size > HISTORY_MAX; } catch {}
  const head = { id, title: agents.get(id).title, cwd: L.cwd, model: L.model, effort: L.effort || null, started: evs[0]?.t || null, last: evs[evs.length - 1]?.t || null, contextNow: leadUses[leadUses.length - 1]?.c || null };
  if (historyCut) return { ...head, historyCut, runs };

  // Cost and time, as Claude Code recorded them when its process last exited; responses since are not in them.
  const procs = Object.values(L._costs || {}), lastCost = evs.filter(e => e.k === 'cost').pop()?.t ?? null, byModel = {};
  for (const c of procs) for (const [m, usd] of Object.entries(c.models)) byModel[m] = (byModel[m] || 0) + usd;
  const uses = full.flatMap(x => x.p.events).filter(e => e.k === 'use');
  const cost = procs.length ? { usd: procs.reduce((n, c) => n + c.usd, 0), byModel, recordedAt: lastCost, responsesSince: uses.filter(u => u.t > lastCost).length,
    apiMs: procs.reduce((n, c) => n + c.api, 0), toolMs: procs.reduce((n, c) => n + c.tool, 0) } : null;

  const tok = full.reduce((o, x) => { for (const k in o) o[k] += x.p.tok?.[k] || 0; return o; }, { in: 0, cr: 0, cw: 0, out: 0 });
  const st = L.start || {};
  return {
    ...head, historyCut,
    cost,
    tokens: { input: tok.in, cacheRead: tok.cr, cacheWrite: tok.cw, output: tok.out },
    startup: { skills: st.skills ?? null, tools: st.tools || null, mcpServers: Object.keys(st.mcp || {}), memoryFiles: Object.keys(st.memory || {}), deferredTools: st.deferred ?? null },
    ...sections(id, evs, crewAll, evs[0]?.t || 0, evs[evs.length - 1]?.t || 0),
    runs,
  };
}

// ---------- patterns: work your agents keep redoing, from weeks of history (see patterns.js) ----------
let patterns = null, patternsJob = null, patternSources = new Map(), revision = 0;
function scanPatterns() {
  return new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, 'patterns.js'), { workerData: { root: CLAUDE_ROOT, days: PATTERN_DAYS, openCode: openCode.connected } });
    w.once('message', resolve);
    w.once('error', reject);
    w.once('exit', code => code && reject(new Error(`the scan stopped (code ${code})`)));
  });
}
async function getPatterns(fresh, scan = scanPatterns) {
  if (patterns && !fresh && now() - patterns.at < 5 * 60e3) return patterns;
  if (patternsJob) return patternsJob;
  const start = revision;
  patternsJob = (async () => {
    const { claudeOnly, ...combined } = await scan();
    const stale = start !== revision;
    const { sources, ...result } = stale && claudeOnly ? claudeOnly : combined;
    patternSources = new Map(Object.entries(sources));
    if (stale) result.warning = 'OpenCode changed during the scan. Showing Claude Code only. Select “Read again” to retry.';
    else patterns = result;
    return result;
  })();
  try { return await patternsJob; }
  finally { patternsJob = null; }
}
function invalidatePatterns(op) {
  revision++;
  patterns = null;
  patternSources.clear();
  const msg = `data: ${JSON.stringify([op])}\n\n`;
  for (const c of clients) c.write(msg);
}
function connectionChanged(connected) {
  invalidatePatterns({ op: 'provider', openCode: connected });
}
// Patterns point at sessions older than the live window: opening one reads its transcript and its helpers into the view.
async function loadSession(id, provider = openCode) {
  if (agents.has(id)) return true;
  const source = patternSources.get(id);
  if (id.startsWith('o:')) {
    if (!source || !provider.connected) return false;
    for (const s of source) {
      try { await provider.refresh(s); }
      catch (err) {
        if (!oc.sessionMissing(err)) throw err;
        unavailableOpenCode(s.id, true, provider);
        if ('o:' + s.id === id) return false;
      }
    }
    return agents.has(id);
  }
  if (!source || !fs.existsSync(source)) return false;
  readNew(source, true);
  const sub = path.join(source.slice(0, -6), 'subagents');
  try { for (const f of fs.readdirSync(sub)) if (f.endsWith('.jsonl')) readNew(path.join(sub, f), true); } catch {}
  return agentFile.has(id);
}

// ---------- HTTP (read-only) ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
// The page runs only its own script, and no other site may frame it.
const HEADERS = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
};
const send = (res, code, obj) => {
  let body; try { body = JSON.stringify(obj); } catch { [code, body] = [500, '{"error":"This session holds a value too deep to send."}']; }
  res.writeHead(code, { ...HEADERS, 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(body);
};

function route(req, res) {
  const url = new URL(req.url, 'http://localhost'), p = url.pathname;
  // DNS-rebinding guard: transcripts are private, so only answer to localhost names.
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host || '')) return send(res, 403, { error: 'Forbidden host.' });
  // Other pages open in your browser (even on another localhost port) may not make Patchbay read or scan anything.
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return send(res, 403, { error: 'Requests from other sites are refused.' });
  // A link (in a session's text, say) opens a page: only the report, a plain read, may be opened that way. The rest is
  // asked for by Patchbay's own page (fetch), and some of it acts (lists a project's tools by starting Claude Code).
  if (p.startsWith('/api/') && !p.startsWith('/api/report/') && req.headers['sec-fetch-mode'] === 'navigate') return send(res, 403, { error: 'Open Patchbay itself, not this address.' });
  const term = req.method === 'POST' && p.match(/^\/api\/agents\/(.+)\/terminal$/);
  // Its only action, so it takes a request from Patchbay's own page and nothing else.
  if (term && req.headers.origin === `http://${req.headers.host}`) {
    showTerminal(decodeURIComponent(term[1])).then(([code, o]) => send(res, code, o), e => send(res, 500, { error: e.message }));
    return;
  }
  const pg = req.method === 'POST' && p.match(/^\/api\/guard\/profiles\/([a-z0-9][a-z0-9-]{0,39})(\/delete)?$/);
  // Saving a Patchguard profile: only from Patchbay's own page, like the terminal button.
  if (pg && req.headers.origin === `http://${req.headers.host}`) {
    if (pg[2]) { const [code, o] = G.remove(pg[1]); return send(res, code, o); }
    let body = '', big = false;
    req.on('data', c => { body += c; if (body.length > 256e3) { big = true; req.destroy(); } });
    req.on('end', () => {
      if (big) return;
      let o; try { o = JSON.parse(body); } catch { return send(res, 400, { errors: ['This profile isn\'t valid JSON.'] }); }
      try { const [code, r] = G.save(pg[1], o); send(res, code, r); } catch (e) { send(res, 500, { errors: [`Couldn't save it: ${e.message}`] }); }
    });
    return;
  }
  if (req.method !== 'GET') return send(res, 405, { error: 'Patchbay changes nothing in your agents. It only saves Patchguard profiles, from its own page.' });
  if (p === '/events') {
    res.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify([snapshot()])}\n\n`);
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => { clients.delete(res); clearInterval(ping); });
    return;
  }
  if (p === '/api/patterns') {
    getPatterns(url.searchParams.has('fresh')).then(r => send(res, 200, r), e => send(res, 500, { error: `Could not read your history: ${e.message}` }));
    return;
  }
  const o = p.match(/^\/api\/session\/(.+)$/);
  if (o) {
    const id = decodeURIComponent(o[1]);
    return loadSession(id).then(ok => ok ? send(res, 200, summary(agents.get(id))) : send(res, 404, { error: 'This session is no longer on this computer.' }),
      () => send(res, 503, { error: 'Could not load the OpenCode session.' }));
  }
  if (p === '/api/guard') return send(res, 200, G.overview([...agents.values()].filter(a => a.kind === 'session' && a.engine === 'claude').sort((x, y) => y.lastTs - x.lastTs).map(a => a.cwd)));
  if (p === '/api/guard/browse') return send(res, 200, G.browse(url.searchParams.get('path'), { files: url.searchParams.has('files'), hidden: url.searchParams.has('hidden') }));
  if (p === '/api/guard/inventory') {
    // This starts Claude Code to ask for its list: in Patchbay's own empty folder, or in a folder one of your sessions worked in.
    const everywhere = url.searchParams.has('everywhere'), cwd = everywhere ? G.everywhereDir() : url.searchParams.get('cwd') || '';
    if (!everywhere && (![...agents.values()].some(a => a.cwd === cwd) || !fs.existsSync(cwd))) return send(res, 400, { error: 'Pick a project one of your sessions worked in.' });
    return G.inventory(cwd, url.searchParams.has('fresh')).then(r => send(res, 200, r), e => send(res, 500, { error: e.message }));
  }
  const gb = p.match(/^\/api\/guard\/blocks\/(.+)$/);
  if (gb) {
    const id = decodeURIComponent(gb[1]), r = id.startsWith('c:') && G.blocks(id.slice(2));
    return r ? send(res, 200, r) : send(res, 404, { error: 'This session didn\'t run with patchguard.' });
  }
  const rp = p.match(/^\/api\/report\/(.+)$/);
  if (rp) { const r = report(decodeURIComponent(rp[1])); return r ? send(res, 200, r) : send(res, 404, { error: 'Session not found.' }); }
  const h = p.match(/^\/api\/history\/(.+)$/);
  if (h) {
    const id = decodeURIComponent(h[1]);
    if (!agents.has(id)) return send(res, 404, { error: 'Session not found.' });
    return history(id).then(r => send(res, 200, r), () => send(res, 503, { error: 'Could not read OpenCode history.' }));
  }
  const m = p.match(/^\/api\/agents\/(.+)\/events$/);
  if (m) { const a = agents.get(decodeURIComponent(m[1])); return a ? send(res, 200, a.events.filter(e => e.k !== 'think')) : send(res, 404, { error: 'Agent not found.' }); }
  const f = path.join(PUBLIC, p === '/' ? 'index.html' : path.normalize(p).replace(/^([/\\])+/, ''));
  if (!f.startsWith(PUBLIC + path.sep)) return send(res, 404, { error: 'Not found.' });
  fs.readFile(f, (err, data) => {
    if (err) return send(res, 404, { error: 'Not found.' });
    res.writeHead(200, { ...HEADERS, 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
}

function publishOpenCode(data, initial) {
  if (initial && agents.has(data.id)) return;
  const a = ensureAgent(data.id, data);
  a.tools = null; // The live window cannot give a session total.
  a.events = recent(a, MAX_EVENTS);
  if (clients.size) pendEv.set(a.id, a.events);
}

function unavailableOpenCode(sid, missing, provider = openCode) {
  if (missing) {
    provider?.invalidate?.(sid);
    const id = 'o:' + sid;
    agents.delete(id);
    dirty.delete(id);
    pendEv.delete(id);
    invalidatePatterns({ op: 'remove', id });
    return;
  }
  for (const a of sid ? [agents.get('o:' + sid)] : agents.values()) {
    if (a?.engine !== 'opencode') continue;
    if (!sid && !['working', 'waiting'].includes(a.status) && !Object.keys(a.background).length) continue;
    a.background = {};
    setStatus(a, 'stalled', sid ? 'Could not refresh OpenCode; retrying' : 'Lost connection to OpenCode');
  }
}

function start() {
  openCode = oc.watch(LOOKBACK_MS, publishOpenCode, unavailableOpenCode, connectionChanged,
    () => [...agents.values()].filter(a => a.engine === 'opencode').map(a => a.sid));
  watchRoot(CLAUDE_ROOT, 3);
  const watchVmSessions = () => { for (const r of G.vmSessionRoots()) if (!claudeRoots.includes(r)) { claudeRoots.push(r); watchRoot(r, 3); } };
  watchVmSessions();
  setInterval(watchVmSessions, 5000).unref();
  watchRoot(CODEX_ROOT, 4);
  readRegistry();
  readGuards();
  setInterval(() => { readRegistry(); readGuards(); }, 2000);
  http.createServer((req, res) => { try { route(req, res); } catch (e) { console.error(e); if (!res.headersSent) send(res, 500, { error: e.message }); } })
    .on('error', e => {
      console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Is Patchbay already running? Pick another port: PORT=4318 npm start` : e.message);
      process.exit(1);
    })
    .listen(PORT, '127.0.0.1', () => G.notePort(PORT) || console.log(`Patchbay on http://localhost:${PORT}  (${agents.size} agents from the last ${LOOKBACK_MS / 3600e3} h)`));
}

if (require.main === module) start();
module.exports = { openLog, toJson, parseLine, parseClaude, parseCodex, ensureAgent, agents, toolOwner, blankAgent, readRegistry, pickFolder, hostOf, PICK_TAB,
  report, runTimes, serverLabel, readNew,
  publishOpenCode, unavailableOpenCode, history, loadSession, getPatterns, connectionChanged };
