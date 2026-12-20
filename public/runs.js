'use strict';

// Claude Code prefixes a helper's task with its working directory, and pastes come wrapped in tags.
const task = s => String(s || '').replace(/^Working directory:[^\n]*\n+/, '').replace(/<\/?pasted_content[^>]*>/g, '').trim();
const isRunStart = e => e.k === 'user' && !/^\s*(<(task-notification|agent-message|system-reminder)|\[SYSTEM NOTIFICATION)/.test(e.s);

function runsOf(sid, agents, events) {
  const lead = events.get(sid) || [];
  const runs = lead.filter(isRunStart).map((u, i) => ({
    i, t0: u.t, t1: u.t + 1000, prompt: task(u.s), actions: 0, helpers: 0, team: [], steps: new Map([[sid, []]])
  }));
  function runAt(t) {
    let lo = 0, hi = runs.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (runs[mid].t0 <= t) lo = mid + 1;
      else hi = mid;
    }
    return runs[lo - 1];
  }
  function assign(id, evs) {
    const openCode = agents.get(id)?.engine === 'opencode';
    // Claude helpers stay in their starting run. OpenCode can reuse a helper.
    const fixed = id !== sid && !openCode;
    const first = fixed && evs.length ? runAt(evs[0].t) : null;
    const calls = new Map();
    for (const e of evs) {
      let run = fixed ? first : runAt(e.t);
      if (openCode && e.k === 'tool') calls.set(e.id, run);
      if ((e.k === 'tres' || e.k === 'bgend') && calls.has(e.id)) run = calls.get(e.id);
      if (!run) continue;
      if (!run.steps.has(id)) {
        run.steps.set(id, []);
        run.team.push(id);
        run.helpers++;
      }
      run.steps.get(id).push(e);
      run.t1 = Math.max(run.t1, e.t);
      if (e.k === 'tool') run.actions++;
    }
  }
  assign(sid, lead);
  for (const id of agents.keys()) if (id !== sid) assign(id, events.get(id) || []);
  return runs;
}

function processInRun(p, run, next, openCode) {
  if (!openCode) return p.t0 >= run.t0 || p.status === 'running';
  if (p.t0 < run.t0) return p.bg && p.status === 'running';
  return p.t0 < next;
}

function helperEnd(evs, openCode) {
  if (!openCode) return evs.at(-1).t;
  return evs.findLast(e => e.k !== 'bgend')?.t ?? evs[0].t;
}

async function readHistory(state, sid, getJSON) {
  const keep = state.hist?.sid === sid ? state.hist : null;
  const request = state.hist = { sid, loading: true, runs: keep?.runs || [], agents: keep?.agents || new Map(), events: keep?.events || new Map() };
  try {
    const h = await getJSON(`/api/history/${encodeURIComponent(sid)}`);
    if (state.hist !== request || state.sel !== sid) return;
    const agents = new Map(h.agents.map(a => [a.id, a])), events = new Map(Object.entries(h.events));
    state.hist = { sid, loading: false, at: Date.now(), agents, events, runs: runsOf(sid, agents, events), warning: h.warning };
  } catch (e) {
    if (state.hist !== request || state.sel !== sid) return;
    request.loading = false;
    request.error = e.message;
  }
  return state.hist;
}

async function readLive(state, id, getJSON) {
  const previous = state.events.get(id);
  const events = await getJSON(`/api/agents/${encodeURIComponent(id)}/events`);
  if (!state.agents.has(id) || state.events.get(id) !== previous) return;
  state.events.set(id, events);
  state.full.add(id);
}

if (typeof module !== 'undefined') module.exports = { runsOf, processInRun, helperEnd, readHistory, readLive };
