// CPU and RAM of each running session: its Claude Code process and everything it started (commands, MCP servers).
// Transcripts don't hold this, so Patchbay reads it from the system and keeps the readings, for the replays.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const EVERY = 2000;
const KEEP_DAYS = 60;
const dir = () => path.join(process.env.PATCHBAY_HOME || path.join(os.homedir(), '.patchbay'), 'usage');
const fileOf = sid => /^[\w-]+$/.test(sid) ? path.join(dir(), `${sid}.jsonl`) : null;

// usage.pl's lines, as pid -> { ppid, start, own, kids: ms of CPU, its own and its finished children's, kb, date,
// times: how many times macOS counts each finished child }.
// start is null for a process that can't be read: over, or another user's (other).
function parse(out, ticksPerMs) {
  const procs = new Map();
  for (const line of out.split('\n')) {
    const m = /^(\d+) (\d+) (?:([-x])|(\d+) (\d+) (\d+) (\d+) ([12]) (.+))$/.exec(line);
    if (m) procs.set(+m[1], m[3] ? { ppid: +m[2], start: null, other: m[3] === 'x', own: 0, kids: 0, kb: 0 }
      : { ppid: +m[2], start: m[4], own: m[5] / ticksPerMs, kids: m[6] / ticksPerMs, kb: Math.round(m[7] / 1024), times: +m[8], date: m[9] });
  }
  return procs;
}
// What each session used between two readings: id -> { cpu: ms of CPU, kb: memory now, n: processes }.
// roots: pid -> id; a session can have several. One started from inside another counts for itself only.
// late: some of its cpu was used before prev, by a command that was ending when prev was read.
// Leaves on cur what the next call needs: whose each process is (id), and CPU put off (due, held, put).
function measure(prev, cur, roots) {
  const out = new Map(), ended = new Map();
  const same = pid => { const p = cur.get(pid), q = prev.get(pid); return p && q && p.start === q.start && !p.other === !q.other ? q : null; };
  // Over but not collected by its parent yet: its CPU is in no one's count, so keep the last one read.
  for (const [pid, p] of cur) {
    const q = prev.get(pid);
    if (!p.start && !p.other && q?.start) Object.assign(p, { start: q.start, own: q.own, kids: q.kids, due: q.due, over: true, held: q.held });
  }
  // A process whose parent is gone has launchd as its parent: it stays with the session it was seen in.
  const owner = pid => {
    for (let i = 0; pid > 1 && i < 1000; i++) {
      if (roots.has(pid)) return roots.get(pid);
      const p = cur.get(pid);
      if (!p) return null;
      if (p.ppid <= 1) return same(pid)?.id ?? null;
      pid = p.ppid;
    }
    return null;
  };
  for (const [pid, id] of roots) if (cur.get(pid)?.start) out.set(id, { cpu: 0, kb: 0, n: 0 });
  for (const [pid, p] of cur) p.id = owner(pid);
  for (const [pid, p] of prev) if (p.over && (p.put || !same(pid)) && out.has(p.id)) out.get(p.id).late = true;
  // What ended since, by the process that collected it: its parent, or the closest one above still there.
  for (const [pid, p] of prev) {
    if (same(pid)) continue;
    let up = p.ppid;
    for (let i = 0; up > 1 && !same(up) && i < 1000; i++) up = prev.get(up)?.ppid;
    if (!(up > 1)) continue;
    const e = ended.get(up) || { seen: 0, other: false };
    e.seen += p.own + p.kids + (p.due || 0); e.other ||= !!p.other;
    ended.set(up, e);
  }
  // A process over by the time it was read may have been collected in that same instant: put its parent's part off once.
  const wait = new Set();
  for (const [, p] of cur) if (p.over && !p.held) {
    const up = cur.get(p.ppid), q = same(p.ppid);
    if (q?.start && up.kids - q.kids >= p.own + p.kids) { p.held = p.put = true; wait.add(p.ppid); }
  }
  for (const [pid, p] of cur) {
    if (!p.start) continue;
    const q = same(pid), e = ended.get(pid), u = out.get(p.id);
    const seen = (e?.seen || 0) + (q?.due || 0);
    let kids = (p.kids - (q?.kids || 0)) / Math.max(p.times || 1, q?.times || 1);
    if (p.over) kids = 0;
    else if (wait.has(pid)) { p.kids = q.kids; p.due = seen; kids = 0; }
    // It got the whole CPU of each child it collected, what was already counted included. Less than that: some were
    // killed with their parent, and macOS gave their CPU to no one. With another user's among them, part of it can be
    // from long ago. Then nothing is added, rather than a guess.
    else kids = e?.other ? 0 : Math.max(0, kids - seen);
    if (u) { u.cpu += p.own - (q?.own || 0) + kids; u.kb += p.kb; if (!p.over) u.n++; }
  }
  return out;
}

// One reading as saved, one per line: [when it ended, length in ms, CPU ms, memory in KB, processes].
const failing = new Set(); // sessions whose readings can't be saved: said once each
function save(sid, row) {
  const f = fileOf(sid);
  if (f) fs.appendFile(f, JSON.stringify(row) + '\n', { mode: 0o600 }, e => {
    if (!e) return void failing.delete(sid);
    if (e.code === 'ENOENT') fs.mkdir(dir(), { recursive: true, mode: 0o700 }, () => {}); // deleted meanwhile: back for the next reading
    else if (!failing.has(sid)) { failing.add(sid); console.error(`Cannot save CPU and RAM readings: ${e.message}`); }
  });
}
async function read(sid) {
  const f = fileOf(sid);
  if (!f) return [];
  let text;
  try { text = await fs.promises.readFile(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const rows = [];
  for (const line of text.split('\n')) try { const r = JSON.parse(line); if (Array.isArray(r) && r.length === 5 && r.every(Number.isFinite) && r[1] > 0) rows.push(r); } catch {} // a line cut by a crash
  // Two Patchbays running at once each save their own: keep one reading for each moment. Saved twice: the last one is right.
  let end = -Infinity;
  return [...new Map(rows.map(r => [r[0], r])).values()].sort((a, b) => a[0] - b[0]).filter(([t, ms]) => t - ms >= end - ms / 10 && (end = t));
}
function prune() {
  for (const n of fs.readdirSync(dir())) {
    const f = path.join(dir(), n);
    try { if (/^[\w-]+\.jsonl$/.test(n) && Date.now() - fs.statSync(f).mtimeMs > KEEP_DAYS * 86400e3) fs.unlinkSync(f); } catch {}
  }
}

// running(): Map of session id -> { sid, status, since, procs: [{ pid, date, status, since }] }. onReading(Map of id -> { pct, kb, n }).
// shortcut: macOS only; Linux has the same counts in /proc/<pid>/stat and smaps, to read when someone asks for it.
function watch(running, onReading) {
  if (process.platform !== 'darwin') return;
  try { fs.mkdirSync(dir(), { recursive: true, mode: 0o700 }); prune(); } catch (e) { console.error(`Cannot save CPU and RAM readings: ${e.message}`); }
  execFile('/usr/sbin/sysctl', ['-n', 'hw.tbfrequency'], (err, out) => {
    if (err || !(+out > 0)) return console.error('CPU and RAM are not shown: this Mac does not say how it counts CPU time.');
    let prev = null, at = 0, failed = 0, busy = false;
    const last = new Map(); // id -> its last reading saved, while it is busy
    const none = () => { prev = null; last.clear(); onReading(new Map()); };
    setInterval(() => {
      const list = running();
      if (busy) return;
      if (!list.size) { if (prev) none(); return; }
      busy = true;
      execFile('/usr/bin/perl', [path.join(__dirname, 'usage.pl')], { timeout: 5000, maxBuffer: 8e6, env: { LC_ALL: 'C', TZ: 'UTC' } }, (err, text) => {
        busy = false;
        const [, t, clock] = (/^at (\d+) (\d+)/.exec(text) || []).map(Number);
        if (err || !t) { if (++failed === 3) none(); return; } // too slow on a busy Mac: the next one covers its time
        failed = 0;
        const cur = parse(text, +out / 1000), ms = clock - at, before = prev;
        prev = cur; at = clock;
        if (!before || ms <= 0 || ms > 5 * EVERY) return last.clear(); // the first reading, or the Mac slept: nothing to compare with
        const live = new Map(), after = running(), roots = new Map();
        // The start date tells a session's process from another that took its number after a crash.
        for (const [id, r] of list) for (const { pid, date } of r.procs) if (!date || cur.get(pid)?.date === date) roots.set(pid, id);
        for (const [id, u] of measure(before, cur, roots)) {
          const cpu = Math.round(u.cpu);
          live.set(id, { pct: Math.round(100 * cpu / ms), kb: u.kb, n: u.n });
          // Busy before or after this reading, or until some moment of it.
          const r = list.get(id);
          if ([...r.procs, ...(after.get(id)?.procs || [])].some(p => p.status !== 'idle' || p.since > t - ms)) { const row = [t, ms, cpu, u.kb, u.n]; save(r.sid, row); last.set(id, row); }
          else {
            // Idle, so this reading isn't kept: CPU that was late goes to the one it belongs to, saved again.
            const row = last.get(id);
            if (row && u.late && cpu) save(r.sid, [row[0], row[1], row[2] + cpu, row[3], row[4]]);
            last.delete(id);
          }
        }
        onReading(live);
      });
    }, EVERY);
  });
}
module.exports = { parse, measure, watch, read };
