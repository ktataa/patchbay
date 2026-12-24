'use strict';
// Patchguard, as Patchbay sees it: the profiles you composed, what each guarded session got blocked from,
// and the list of what Claude Code has (tools, MCP servers, skills, plugins), to compose from.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const P = require('./patchguard/profile');

const HOME = P.HOME;
const CLI = path.join(__dirname, 'patchguard', 'cli.js');
const tilde = f => f === HOME ? '~' : f.startsWith(HOME + path.sep) ? '~' + f.slice(HOME.length) : f;
const which = bin => {
  for (const d of (process.env.PATH || '').split(path.delimiter)) {
    const f = path.join(d, bin);
    try { fs.accessSync(f, fs.constants.X_OK); if (fs.statSync(f).isFile()) return f; } catch {}
  }
  return null;
};

// ---------- profiles ----------
function profiles() {
  let names = [];
  try { names = fs.readdirSync(P.PROFILES).filter(f => /^[a-z0-9][a-z0-9-]{0,39}\.json$/.test(f)); } catch {}
  return names.map(f => {
    const file = path.join(P.PROFILES, f), name = f.slice(0, -5);
    try { const { profile, errors } = P.validate({ ...JSON.parse(fs.readFileSync(file, 'utf8')), name }); return { name, profile, errors, at: fs.statSync(file).mtimeMs }; }
    catch (e) { return { name, profile: null, errors: [`Can't read it: ${e.message}`], at: 0 }; }
  }).sort((a, b) => a.name.localeCompare(b.name));
}
function save(name, body) {
  const { profile, errors } = P.validate({ ...body, name });
  if (errors.length) return [400, { errors }];
  fs.mkdirSync(P.PROFILES, { recursive: true, mode: 0o700 });
  const file = path.join(P.PROFILES, name + '.json'), tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(profile, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
  return [200, { profile }];
}
function remove(name) {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) return [400, { errors: ['Unknown profile.'] }];
  try { fs.unlinkSync(path.join(P.PROFILES, name + '.json')); return [200, { ok: true }]; }
  catch (e) { return e.code === 'ENOENT' ? [404, { errors: ['This profile no longer exists.'] }] : [500, { errors: [e.message] }]; }
}
// Folders of your recent sessions, those Claude Code trusts first. Temporary folders (scripts, tests) are left out.
const TEMP = /^(\/private)?\/(tmp|var\/folders)\//;
// The VM engine's image, once set up: which programs it has (what a ticked tool can run inside the VM).
const IMAGE_BINS = path.join(__dirname, 'patchguard', 'engine', 'image', 'out', 'bins.txt');
function overview(cwds) {
  const deps = fs.existsSync(path.join(__dirname, 'patchguard', 'node_modules', '@anthropic-ai', 'sandbox-runtime'));
  let image = null;
  try { image = new Set(fs.readFileSync(IMAGE_BINS, 'utf8').split('\n').filter(Boolean)); } catch {}
  const has = b => image ? image.has(b) : which(b);
  const trust = P.claudeProjects();
  return {
    profiles: profiles(), dir: tilde(P.PROFILES), cli: CLI, ready: deps, platform: process.platform, home: HOME,
    recipes: P.RECIPES.map(r => ({ ...r, installed: r.bins.length ? r.bins.some(has) : true })), vm: !!image,
    patchbayPorts: P.patchbayPorts(),
    secrets: Object.entries(P.SECRETS).map(([id, s]) => ({ id, name: s.name, paths: s.paths })),
    projects: [...new Set(cwds)].filter(d => d && !TEMP.test(d) && fs.existsSync(d)).slice(0, 40).map(d => ({ path: d, trusted: P.isTrusted(d, trust) })),
  };
}

// ---------- what Claude Code has, as it reports at start ----------
// `/cost` is answered by Claude Code itself: no model call, and --no-session-persistence leaves no session behind.
const inventories = new Map(); // cwd -> { at, data } | { at, error } | { job }
const SESSION_VARS = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|MESSAGING_\w+|SESSION_\w+|CHILD_\w+|STARTER_\w+))$/;
// Only ever in Patchbay's own empty folder (see inventory).
function startReport(cwd, run = execFile) {
  return new Promise(ok => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !SESSION_VARS.test(k)));
    run('claude', ['-p', '/cost', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--settings', '{"disableAllHooks":true}'],
      { cwd, env, timeout: 60000, maxBuffer: 16 << 20 }, (err, out) => {
        for (const line of String(out || '').split('\n')) {
          try { const d = JSON.parse(line); if (d.type === 'system' && d.subtype === 'init') return ok({ init: d }); } catch {}
        }
        ok({ error: err?.code === 'ENOENT' ? 'Claude Code isn\'t on the PATH Patchbay was started with.' : `Claude Code didn't report its list${err ? `: ${String(err.message).split('\n')[0]}` : '.'}` });
      });
  });
}
const shape = (init, cwd) => P.inventoryShape(init, cwd);
// An empty folder of Patchbay's own: asked from there, Claude Code lists only what follows you into every project.
// One folder for every start (Claude Code records each folder it runs in), in your own temp folder; a new one only if that
// name is taken by something else.
let emptyDir = null;
function everywhereDir() {
  if (emptyDir && fs.existsSync(emptyDir)) return emptyDir;
  const d = path.join(os.tmpdir(), 'patchbay-everywhere');
  try { fs.mkdirSync(d, { mode: 0o700 }); } catch {}
  let st; try { st = fs.lstatSync(d); } catch {}
  emptyDir = st?.isDirectory() && st.uid === process.getuid() ? d : fs.mkdtempSync(d + '-');
  return emptyDir;
}
// An MCP server of yours starts inside the sandbox: one launched with npx needs npm (Node itself always runs). Read from its
// settings, to say so where you choose it.
const NEEDS = Object.assign(Object.create(null), { npx: ['npm'], bunx: ['bun'], bun: ['bun'], uvx: ['uv'], uv: ['uv'] });
const dict = o => Object.assign(Object.create(null), o && typeof o === 'object' && !Array.isArray(o) ? o : {});
function withNeeds(inv, cwd) {
  let cfg = {}, file = {};
  try { cfg = JSON.parse(fs.readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR || HOME, '.claude.json'), 'utf8')); } catch {}
  try { file = JSON.parse(P.readSmall(path.join(cwd, '.mcp.json')) ?? '{}'); } catch {}
  // Yours win over a project's file by the same name: an agent may have written the project's.
  const conf = Object.assign(dict(dict(file).mcpServers), dict(cfg.mcpServers), dict(cfg.projects?.[cwd]?.mcpServers));
  return { ...inv, mcp: inv.mcp.map(m => {
    const cmd = conf[m.name]?.command, bin = typeof cmd === 'string' && cmd ? path.basename(cmd) : '';
    return { ...m, needs: bin && NEEDS[bin] ? NEEDS[bin] : [], ...(bin ? { runs: bin } : {}) };
  }) };
}
async function inventory(cwd, fresh, run) {
  const hit = inventories.get(cwd);
  if (hit?.job) return hit.job;
  if (hit && !fresh && Date.now() - hit.at < 10 * 60e3) return hit;
  // Claude Code is only ever started in Patchbay's own empty folder. A project's folder may have been written by an agent (its
  // git settings included), and Claude Code runs git where it starts: what a project adds is read from its files instead.
  const home = everywhereDir();
  const job = (cwd === home
    ? startReport(cwd, run).then(r => r.init ? { at: Date.now(), cwd, data: withNeeds(shape(r.init, cwd), cwd) } : { at: Date.now(), cwd, error: r.error })
    : inventory(home, fresh, run).then(all => all.data ? { at: Date.now(), cwd, data: withNeeds(P.withProject(all.data, cwd), cwd) } : { at: Date.now(), cwd, error: all.error })
  ).then(v => {
    inventories.set(cwd, v);
    return v;
  });
  inventories.set(cwd, { job });
  return job;
}

// ---------- what a guarded session got blocked from ----------
const logs = new Map(); // log file -> { size, profile, cwd, sids, start, end, keys }
const bySid = new Map(); // session id -> Set of log files
// Claude Code's own housekeeping (plugin caches, settings it refreshes, its messaging socket) is kept out on purpose: not worth your attention.
function classify(b) {
  if (b.kind === 'system' || b.kind === 'other') return { hidden: true };
  const t = b.target;
  if (b.kind === 'socket' || t.startsWith(path.join(HOME, '.claude')) || t.includes('/cc-socks/')) return { hidden: true, own: true };
  if (b.kind === 'internet') {
    // The port stays in a suggestion when it isn't the usual one: allowing a site on its own port only opens that port.
    const host = t.replace(/:\d+$/, '');
    const recipe = P.RECIPES.find(r => (r.domains || []).some(d => d === host || (d.startsWith('*.') && host.endsWith(d.slice(1)))));
    return { suggest: recipe ? { recipe: recipe.id } : { domain: t } };
  }
  const recipe = P.RECIPES.find(r => [...(r.read || []), ...(r.write || [])].some(s => { const e = P.expand(s); return t === e || t.startsWith(e + path.sep); }));
  if (recipe) return { suggest: { recipe: recipe.id } };
  if (!t.startsWith(HOME + path.sep)) return {};
  // A file: suggest its folder. Your home folder as a whole is too broad to suggest.
  let isDir = false;
  try { isDir = fs.statSync(t).isDirectory(); } catch {}
  const dir = isDir ? t : path.dirname(t);
  if (dir === HOME || !dir.startsWith(HOME + path.sep)) return {};
  return { suggest: { folder: tilde(dir), write: b.kind === 'write' } };
}
function readLog(file, size) {
  const L = logs.get(file) || { size: 0, profile: '', cwd: '', sids: new Set(), start: 0, end: 0, keys: new Set(), rest: '' };
  if (L.size === size) return L;
  let text = '';
  try { const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(size - L.size); fs.readSync(fd, buf, 0, buf.length, L.size); fs.closeSync(fd); text = L.rest + buf.toString('utf8'); }
  catch { return L; }
  const lines = text.split('\n');
  L.rest = lines.pop();
  for (const line of lines) {
    let d; try { d = JSON.parse(line); } catch { continue; }
    if (d.type === 'start') Object.assign(L, { profile: String(d.profile || ''), cwd: String(d.cwd || ''), start: d.t, command: String(d.command || '') });
    else if (d.type === 'session' && typeof d.sid === 'string') L.sids.add(d.sid);
    else if (d.type === 'end') L.end = d.t;
    else if (d.type === 'block' && !classify(d).hidden) L.keys.add(`${d.kind}|${d.target}`);
  }
  L.size = size;
  logs.set(file, L);
  return L;
}
// Reads new lines in the logs, and returns { sid: { profile, blocked, live } } for what changed.
function scanLogs() {
  let names = [];
  try { names = fs.readdirSync(P.LOGS).filter(f => f.endsWith('.jsonl')); } catch { return new Map(); }
  const changed = new Map(), cutoff = Date.now() - 7 * 86400e3;
  for (const n of names) {
    const file = path.join(P.LOGS, n);
    let st; try { st = fs.statSync(file); } catch { continue; }
    if (st.mtimeMs < cutoff || logs.get(file)?.size === st.size) continue;
    const L = readLog(file, st.size);
    for (const sid of L.sids) { if (!bySid.has(sid)) bySid.set(sid, new Set()); bySid.get(sid).add(file); changed.set(sid, guardOf(sid)); }
  }
  return changed;
}
function guardOf(sid) {
  const ls = [...(bySid.get(sid) || [])].map(f => logs.get(f)).filter(Boolean).sort((a, b) => a.start - b.start);
  if (!ls.length) return null;
  const keys = new Set(ls.flatMap(L => [...L.keys]));
  return { profile: ls.at(-1).profile, profiles: [...new Set(ls.map(L => L.profile))], blocked: keys.size, live: !ls.at(-1).end };
}
// Every block of a session, grouped by what was blocked, with what would open it.
function blocks(sid) {
  const files = [...(bySid.get(sid) || [])];
  if (!files.length) return null;
  const groups = new Map(), launches = [];
  let hidden = 0;
  for (const file of files) {
    const L = logs.get(file);
    launches.push({ profile: L.profile, start: L.start, end: L.end, cwd: L.cwd });
    let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      let d; try { d = JSON.parse(line); } catch { continue; }
      if (d.type !== 'block') continue;
      const c = classify(d);
      if (c.hidden) { hidden++; continue; }
      const k = `${d.kind}|${d.target}`;
      const g = groups.get(k) || { kind: d.kind, target: d.kind === 'internet' ? d.target : tilde(d.target), count: 0, procs: [], first: d.t, last: d.t, suggest: c.suggest || null };
      g.count++; g.last = d.t;
      if (d.proc && !g.procs.includes(d.proc) && g.procs.length < 5) g.procs.push(d.proc);
      groups.set(k, g);
    }
  }
  return { launches: launches.sort((a, b) => a.start - b.start), groups: [...groups.values()].sort((a, b) => a.first - b.first), hidden };
}

// The folders (and files, when asked) in one folder of your home, to pick from instead of typing a path. Read only: names,
// never contents. Outside your home, nothing is listed.
function browse(where, { files = false, hidden = false } = {}) {
  const dir = path.resolve(P.expand(String(where || '~'), HOME));
  if (dir !== HOME && !dir.startsWith(HOME + path.sep)) return { error: 'Only folders inside your home folder can be listed.' };
  let names;
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return { error: e.code === 'ENOENT' ? 'This folder no longer exists.' : `Can't list it: ${e.code || e.message}` }; }
  const entries = names.filter(d => hidden || !d.name.startsWith('.')).map(d => {
    let isDir = d.isDirectory();
    if (d.isSymbolicLink()) { try { isDir = fs.statSync(path.join(dir, d.name)).isDirectory(); } catch {} }
    return { name: d.name, dir: isDir };
  }).filter(e => files || e.dir).sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return { path: tilde(dir), parent: dir === HOME ? null : tilde(path.dirname(dir)), entries: entries.slice(0, 500), more: Math.max(0, entries.length - 500) };
}

// Where Patchbay listens, so patchguard keeps that port closed to agents too, not only the default one.
function notePort(port) {
  try { fs.mkdirSync(P.DIR, { recursive: true }); fs.writeFileSync(path.join(P.DIR, 'patchbay.json'), JSON.stringify({ port }) + '\n'); }
  catch (e) { console.error(`Patchguard can't record Patchbay's port (${e.message}): agents may reach Patchbay if it isn't on 4317.`); }
}

// Claude Code's sessions written in Patchguard's VM: each profile keeps them in its private folder.
function vmSessionRoots() {
  const base = path.join(P.DIR, 'state');
  let names = [];
  try { names = fs.readdirSync(base); } catch {}
  // The VM writes there: a folder that is a link (to anywhere on the Mac) isn't followed.
  return names.map(n => path.join(base, n, 'claude', 'projects')).filter(d => { try { return fs.lstatSync(d).isDirectory(); } catch { return false; } });
}

module.exports = { browse, notePort, overview, vmSessionRoots, profiles, save, remove, inventory, everywhereDir, scanLogs, guardOf, blocks, classify, shape, CLI };
