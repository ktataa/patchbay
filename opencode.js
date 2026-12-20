// OpenCode V2: the CLI authenticates to the shared local service without Patchbay reading credentials.
'use strict';
const { execFile, spawn } = require('child_process');
const { promisify } = require('util');
const { createInterface } = require('readline');
const { clip, oneLine, toolLine } = require('./format');
const run = promisify(execFile);
const env = { ...process.env };
delete env.OPENCODE_SERVER;
delete env.OPENCODE_SERVER_URL;

async function available(exec = run) {
  if (process.env.PATCHBAY_OPENCODE === '0') return false;
  try {
    const { stdout } = await exec('opencode', ['service', 'status'], { env, timeout: 5000 });
    return /^http:\/\/127\.0\.0\.1:\d+$/.test(stdout.trim());
  } catch { return false; }
}

async function get(path) {
  const { stdout } = await run('opencode', ['api', 'get', '/api/' + path], { env, timeout: 30000, maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout);
}

async function* pages(path, limit, request = get) {
  let cursor;
  do {
    const query = cursor ? 'cursor=' + encodeURIComponent(cursor) : 'order=desc';
    const page = await request(`${path}?limit=${limit}&${query}`);
    if (!page.data.length) break;
    yield page.data;
    cursor = page.cursor?.next;
  } while (cursor);
}

async function sessions(since) {
  const list = [];
  for await (const page of pages('session', 100)) {
    for (const s of page) {
      if (s.time.updated < since) return list;
      list.push(s);
    }
  }
  return list;
}

// ---------- transcript parsing ----------
const toolNames = new Map(Object.entries({ shell: 'Bash', read: 'Read', edit: 'Edit', write: 'Write', patch: 'apply_patch',
  grep: 'Grep', glob: 'Glob', webfetch: 'WebFetch', websearch: 'WebSearch', skill: 'Skill', question: 'AskUserQuestion', subagent: 'Agent' }));

function parseOpenCode(messages) {
  const events = [];
  for (const m of messages) {
    const t = m.time.created;
    if (m.type === 'user') events.push({ t, k: 'user', s: clip(m.text || '[attachment]', 4000) });
    if (m.type === 'synthetic' && m.metadata?.shellID && m.metadata.state) {
      const { shellID, state, exit } = m.metadata;
      events.push({ t, k: 'bgend', id: shellID, status: exit || state === 'error' ? 'failed' : state, s: clip(m.description, 400) });
    }
    if (m.type === 'idle' && m.outcome === 'interrupted') events.push({ t, k: 'sys', s: 'Interrupted' });
    if (m.type === 'idle' && m.outcome === 'failed') events.push({ t, k: 'err', s: m.error?.message || 'Execution failed' });
    if (m.type === 'shell') {
      events.push({ t, k: 'tool', id: m.id, n: 'Bash', ...toolLine('Bash', m) });
      if (m.status !== 'running') events.push({ t: m.time.completed || t, k: 'tres', id: m.id, ok: m.exit === 0, s: clip(m.output, 1500) });
    }
    if (m.type !== 'assistant') continue;
    for (const part of m.content) {
      if (part.type === 'text' && part.text) events.push({ t: m.time.completed || t, k: 'text', s: clip(part.text, 8000) });
      if (part.type !== 'tool' || part.state.status === 'streaming') continue;
      const { state, time, name } = part, input = state.input || {};
      const shellID = input.background && state.metadata?.shellID;
      const id = shellID || part.id;
      const n = toolNames.get(name) || name;
      const call = { t: time.ran || time.created, k: 'tool', id, n, ...toolLine(n, input) };
      if (n === 'Read') call.path = input.path ?? input.filePath ?? input.file_path;
      events.push(call);
      if (shellID) call.bg = true;
      if (name === 'subagent' && state.metadata?.sessionID) call.child = state.metadata.sessionID;
      if (state.status === 'running') continue;
      const ok = state.status === 'completed' && !state.metadata?.exit;
      const output = state.content?.map(c => c.text).join('\n');
      events.push({ t: time.completed || call.t, k: 'tres', id, ok, s: clip(output || state.error?.message, 1500) });
    }
  }
  return events.sort((a, b) => a.t - b.t);
}

function withJobs(events, jobs) {
  const ended = new Set(events.filter(e => e.k === 'bgend').map(e => e.id));
  for (const j of jobs) {
    if (j.kind !== 'shell' || j.status === 'running' || ended.has(j.shellID)) continue;
    events.push({ k: 'bgend', id: j.shellID, t: j.time.completed || j.time.started,
      status: j.status === 'error' ? 'failed' : j.status, s: j.title });
  }
  return events.sort((a, b) => a.t - b.t);
}

async function events(sid, jobs = [], request = get) {
  const result = [];
  for await (const page of pages(`session/${encodeURIComponent(sid)}/message`, 50, request)) {
    result.push(parseOpenCode(page.reverse()));
  }
  return withJobs(result.reverse().flat(), jobs);
}

// ---------- live sessions ----------
function buildAgent(s, evs = [], active = false, waiting = '', jobs = []) {
  const parentId = s.parentID && !s.fork ? 'o:' + s.parentID : null;
  const last = evs.at(-1), tool = last?.k === 'tool' && last;
  const background = {};
  for (const j of jobs) if (j.kind === 'shell' && j.status === 'running') {
    const id = j.shellID;
    background[id] = { id, t: j.time.started, s: j.title, d: j.command };
  }
  return { id: 'o:' + s.id, sid: s.id, engine: 'opencode', kind: parentId ? 'subagent' : 'session', parentId,
    agentType: s.agent, title: s.title, cwd: s.location.directory, model: s.model?.id, out: s.tokens?.output,
    status: waiting ? 'waiting' : active ? 'working' : 'idle', lastError: '',
    activity: waiting || (tool ? `${tool.n}: ${tool.s}` : 'thinking'),
    lastTs: Math.max(s.time.updated, last?.t || 0), lastText: oneLine(evs.findLast(e => e.k === 'text')?.s, 240),
    activityDesc: !!tool.desc, background, events: evs };
}

async function readAgent(s, active, jobs, request = get) {
  const sid = s.id, path = `session/${encodeURIComponent(sid)}`;
  if (active === undefined) active = (await request('session/active')).data[sid];
  const [permissions, forms] = active ? await Promise.all([request(path + '/permission'), request(path + '/form')]) : [];
  const waiting = permissions?.data[0] ? 'Waiting for permission' : forms?.data.length ? forms.data[0].title || 'Waiting for your answer' : '';
  // shortcut: keep live reads small (16 messages plus the prompt); replay pages through the entire transcript.
  const page = (await request(path + '/message?limit=16&order=desc')).data;
  const evs = withJobs(parseOpenCode(page.reverse()), jobs);
  if (page.length && !evs.some(e => e.k === 'user')) {
    const prompt = (await request(path + '/message?type=user&limit=1&order=desc')).data[0];
    if (prompt && prompt.time.created <= page[0].time.created) evs.unshift(...parseOpenCode([prompt]));
  }
  const tokens = page.findLast(m => m.tokens)?.tokens;
  const a = buildAgent(s, evs, active, waiting, jobs);
  const idle = page.findLast(m => m.type === 'idle' || m.type === 'user');
  if (!active && !waiting && idle?.outcome === 'failed') {
    a.status = 'error';
    a.lastError = oneLine(idle.error?.message || 'Execution failed', 240);
  }
  if (!active && !waiting && idle?.outcome === 'interrupted') {
    a.status = 'stalled';
    a.activity = 'Interrupted';
  }
  if (tokens) a.ctx = tokens.input + (tokens.cache?.read || 0) + (tokens.cache?.write || 0);
  return a;
}

function eventSession({ type, data }, jobs) {
  if (type === 'experimental.job.updated') {
    if (data.info.kind !== 'shell') return;
    jobs.set(data.info.id, data.info);
    // Keep recent completions until they appear in history; never evict a running shell.
    if (jobs.size > 500) {
      const old = [...jobs.values()].find(j => j.status !== 'running');
      if (old) jobs.delete(old.id);
    }
    return data.info.sessionID;
  }
  if (/^(session\.(created|deleted|forked|renamed|moved|execution\.|tool\.(called|success|failed)|text\.ended|synthetic|shell\.|idle)|permission\.|form\.)/.test(type)) {
    return data.sessionID || data.form?.sessionID;
  }
}

const sessionMissing = err => /^HTTP 404\b/.test(err.stderr || '') && err.stdout?.includes('SessionNotFoundError');

// A missed idle event otherwise leaves an agent working forever. Retry even if no further events arrive.
async function refreshPending(pending, refresh, unavailable, now = Date.now(), running = new Set(), initial = []) {
  async function read(sid) {
    running.add(sid);
    pending.delete(sid);
    try { await refresh(sid); }
    catch (err) {
      const missing = sessionMissing(err);
      unavailable(sid, missing);
      if (!missing && !pending.has(sid)) pending.set(sid, now + 5000);
    } finally { running.delete(sid); }
  }
  const tasks = [];
  for (const [sid, due] of pending) {
    if (running.size >= 3) break;
    if (due <= now && !running.has(sid)) tasks.push(read(sid));
  }
  // Fill unused slots with startup reads after scheduling live updates.
  for (const sid of initial) {
    if (running.size >= 3) break;
    tasks.push(read(sid));
  }
  await Promise.all(tasks);
}

// Clearing the map on disconnect or removing a deleted session invalidates its outstanding read.
function refreshOnce(reads, sid, read, publish) {
  if (reads.has(sid)) return reads.get(sid);
  const task = read().then(a => {
    if (reads.get(sid) === task) publish(a);
  }, err => {
    if (reads.get(sid) === task) throw err;
  }).finally(() => { if (reads.get(sid) === task) reads.delete(sid); });
  reads.set(sid, task);
  return task;
}

function queueInitial(initial, pending, active, retained) {
  for (const sid of Object.keys(active)) { initial.delete(sid); pending.set(sid, 0); }
  // A retained session outside the lookback needs an explicit lookup to confirm deletion.
  for (const sid of retained) if (!initial.has(sid) && !pending.has(sid)) initial.set(sid, null);
}

// Events invalidate a session. Replace its recent messages atomically: tool states change in place,
// and reconnecting or receiving several notifications for one call must not duplicate it.
function watch(lookback, publish, unavailable, connectionChanged, retained) {
  const jobs = new Map();
  const jobsFor = sid => [...jobs.values()].filter(j => j.sessionID === sid);
  let connection;
  const session = async sid => (await get('session/' + encodeURIComponent(sid))).data;
  async function connect() {
    if (!await available()) return;
    const child = spawn('opencode', ['api', 'get', '/api/event'], { env, stdio: ['ignore', 'pipe', 'ignore'] });
    const pending = new Map(), initial = new Map();
    let active = {};
    const running = new Set(), reads = new Map();
    let timer;
    function refresh(sid, s, status) {
      return refreshOnce(reads, sid, async () => readAgent(s || await session(sid), status, jobsFor(sid)), publish);
    }
    function invalidate(sid) {
      initial.delete(sid);
      pending.delete(sid);
      reads.delete(sid);
      for (const j of jobsFor(sid)) jobs.delete(j.id);
    }
    function drain() {
      return refreshPending(pending, sid => {
        const s = initial.get(sid);
        initial.delete(sid);
        return refresh(sid, s, s ? active[sid] || null : undefined);
      }, (sid, missing) => {
        if (connection?.refresh === refresh) unavailable(sid, missing);
      }, Date.now(), running, initial.keys());
    }
    child.on('error', () => child.stdout.destroy());
    try {
      for await (const line of createInterface({ input: child.stdout })) {
        if (!line.startsWith('data: ')) continue;
        const { type, data } = JSON.parse(line.slice(6));
        if (type === 'server.connected') {
          const list = await sessions(Date.now() - lookback);
          active = (await get('session/active')).data;
          jobs.clear();
          for (const j of (await get('experimental/job').catch(() => ({ data: [] }))).data) {
            if (j.kind === 'shell') jobs.set(j.id, j);
          }
          connection = { refresh, invalidate };
          connectionChanged(true);
          for (const s of list) {
            initial.set(s.id, s);
            publish(buildAgent(s, [], active[s.id], '', jobsFor(s.id)), true);
          }
          queueInitial(initial, pending, active, retained());
          // Coalesce bursts of tool events into one CLI refresh per session.
          timer = setInterval(drain, 800);
          drain();
        } else {
          const sid = eventSession({ type, data }, jobs);
          if (!sid) continue;
          initial.delete(sid);
          if (type === 'session.deleted') unavailable(sid, true);
          else pending.set(sid, 0);
        }
      }
    } finally {
      clearInterval(timer);
      reads.clear();
      child.kill();
      if (connection?.refresh === refresh) {
        connection = null;
        unavailable();
        connectionChanged(false);
      }
    }
  }
  async function retry() {
    try { await connect(); } catch { console.warn('OpenCode unavailable; retrying.'); }
    // Keep discovery inexpensive on machines where OpenCode is rarely running.
    if (process.env.PATCHBAY_OPENCODE !== '0') setTimeout(retry, 15000);
  }
  retry();
  return { get connected() { return !!connection; }, history: sid => events(sid, jobsFor(sid)),
    refresh: s => connection.refresh(s.id, s), invalidate: sid => connection?.invalidate(sid), session };
}

module.exports = { available, sessions, events, buildAgent, parseOpenCode, readAgent, eventSession, sessionMissing, refreshPending, refreshOnce, queueInitial, watch };
