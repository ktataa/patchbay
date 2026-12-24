'use strict';
// A Patchguard profile: what one agent may touch. You write it (in Patchbay or by hand); the patchguard command applies it.
// No dependencies: Patchbay reads and saves profiles with this file, and only the command itself needs sandbox-runtime.
const fs = require('fs');
const os = require('os');
const path = require('path');
const RECIPES = require('./recipes');

const HOME = os.homedir();
const DIR = process.env.PATCHGUARD_HOME || path.join(HOME, '.patchguard');
const PROFILES = path.join(DIR, 'profiles');
const LOGS = path.join(DIR, 'logs');
const BY_ID = new Map(RECIPES.map(r => [r.id, r]));

// Like Claude Code out of the box: every folder in your home, every site, and every MCP server, skill and plugin, unless you
// narrow them. folderAccess: 'all', 'project' (only the folder you run patchguard in) or 'chosen' (that folder and the ones
// listed). internetAccess / cliAccess: 'all' or 'chosen' (the sites
// listed; the command-line tools ticked, the others in the list unable to run).
const blank = name => ({
  // commands: programs you added to the list yourself, each allowed (on) or not, like the tools the list already holds.
  // keepOut: files and folders kept out even inside what is open, hidden ('hide') or read only ('read'); secrets: ready-made groups.
  name, folderAccess: 'all', project: 'write', folders: [], keepOut: [], secrets: [], internetAccess: 'all', internet: [], localAccess: 'all', localPorts: [], cliAccess: 'all', cli: [], commands: [],
  // extras: 'all' (every MCP server, skill and plugin Claude Code has, now and later) or 'chosen' (only those listed here).
  // An item that only exists in one project carries that project's folder in dir; '' means any folder.
  claude: { extras: 'all', mcp: [], skills: [], plugins: [], builtinSkills: true, toolsOff: [], hooks: false },
});

// What Claude Code runs, named by its path in its settings (its status line, its hooks) and in ~/.claude.json (your MCP
// servers): a script changed there would run at your next claude outside the sandbox. Files only (a folder named there is
// one an MCP server works in, not a program).
function settingsScripts(home, dirs, files) {
  const json = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
  const cmds = [];
  for (const s of dirs.flatMap(d => ['settings.json', 'settings.local.json'].map(f => json(path.join(d, f)))))
    cmds.push(s?.statusLine?.command, ...Object.values(s?.hooks || {}).flat().flatMap(h => (h?.hooks || []).map(x => x?.command)));
  for (const cfg of files.map(json))
    for (const servers of [cfg.mcpServers, ...Object.values(cfg.projects || {}).map(p => p?.mcpServers)])
      for (const m of Object.values(servers || {})) cmds.push(m?.command, ...(Array.isArray(m?.args) ? m.args : []));
  const words = cmds.filter(c => typeof c === 'string').flatMap(c => c.split(/\s+/))
    .map(w => w.replace(/^["']|["']$/g, '').replace(/^(~|\$HOME|\$\{HOME\})(?=\/)/, home));
  return [...new Set(words.filter(w => { try { return w.startsWith(home + path.sep) && fs.statSync(w).isFile(); } catch { return false; } }))];
}
// Claude Code's own folder and file: yours, and the ones CLAUDE_CONFIG_DIR names (the agent gets that variable too).
function claudeConfig(home, env = process.env) {
  const alt = env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : null;
  return { dirs: [path.join(home, '.claude'), ...(alt ? [alt] : [])], files: [path.join(home, '.claude.json'), ...(alt ? [path.join(alt, '.claude.json')] : [])] };
}
// Where a path really is: a link followed, or, for one not made yet, the deepest folder above it that exists. macOS's sandbox
// checks that real place, so a rule on a link (dotfiles kept elsewhere) must be on its target too.
function resolved(q) {
  if (q.includes('*')) return null;
  for (let base = q, rest = []; ; rest.unshift(path.basename(base)), base = path.dirname(base)) {
    try { return path.join(fs.realpathSync(base), ...rest); } catch {}
    if (base === path.dirname(base)) return null;
  }
}
// Where the programs of your PATH's folders in your home lead (a tool nvm installed is a link into its package).
function pathTargets(dirs, home) {
  const out = [];
  for (const d of dirs) {
    let names = [];
    try { names = fs.readdirSync(d); } catch {}
    for (const n of names) { try { const f = path.join(d, n); if (fs.lstatSync(f).isSymbolicLink()) { const t = fs.realpathSync(f); if (t.startsWith(home + path.sep)) out.push(t); } } catch {} }
  }
  return out;
}

// Ready-made groups of secrets to keep out. "**/" covers every folder below your home, and below the project.
const SECRETS = {
  env: { name: '.env files', paths: ['**/.env', '**/.env.*'], git: true },
  keys: { name: 'Private keys', paths: ['**/*.pem', '**/*.key', '**/id_rsa', '**/id_ed25519', '**/id_ecdsa'], git: true },
  ssh: { name: 'SSH keys and settings', paths: ['~/.ssh'], env: /^SSH_(AUTH_SOCK|AGENT_PID)$/ },
  aws: { name: 'AWS keys', paths: ['~/.aws'], env: /^AWS_/ },
  cloud: { name: 'Google Cloud, Kubernetes and Docker logins', paths: ['~/.config/gcloud', '~/.kube', '~/.docker/config.json'], env: /^(CLOUDSDK_|GOOGLE_APPLICATION_CREDENTIALS$|GOOGLE_CLOUD_|GCLOUD_|KUBECONFIG$|DOCKER_(CONFIG|AUTH_CONFIG)$)/ },
  gnupg: { name: 'GPG keys', paths: ['~/.gnupg'], env: /^(GPG_AGENT_INFO|GNUPGHOME)$/ },
};
// What Claude Code can't start without: kept out, it would fail before doing anything.
const NEEDED = ['~/.claude', '~/.claude.json', '~/.local/share/claude', '~/.local/state/claude', '~/Library/Keychains'];
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const DOMAIN = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d{1,5})?$/i;
const IP = /^\d+\.\d+\.\d+\.\d+(:\d+)?$|^\[/;
const expand = (p, home = HOME) => p === '~' ? home : p.startsWith('~/') ? path.join(home, p.slice(2)) : p;
const under = (child, parent) => child === parent || child.startsWith(parent + path.sep);
// Patchguard's own program (this folder): changed, it would run changed at your next patchguard, outside any sandbox.
const PROGRAM = (() => { try { return fs.realpathSync(__dirname); } catch { return __dirname; } })();
// Writing there would let the agent change its own rules, or add a hook or MCP server that runs outside the sandbox later.
const guarded = home => [DIR, path.join(home, '.claude'), path.join(home, '.claude.json')];

// Returns { profile, errors }: the profile with known fields only, and what is wrong in plain words.
function validate(input, home = HOME) {
  const errors = [], p = blank(String(input?.name || ''));
  const list = (v, max) => Array.isArray(v) ? v.slice(0, max) : [];
  if (!NAME.test(p.name)) errors.push('The name takes lowercase letters, digits and dashes, up to 40 characters.');
  p.folderAccess = ['project', 'chosen'].includes(input?.folderAccess) ? input.folderAccess : 'all';
  for (const k of list(input?.keepOut, 100)) {
    const raw = String(k?.path || '').trim().replace(/\/+$/, ''), abs = path.resolve(expand(raw, home));
    if (!/^(~$|~\/|\/)/.test(raw) || raw.split('/').includes('..')) { errors.push(`"${raw}": write it from / or from ~/.`); continue; }
    if (abs === '/' || abs === home || abs === path.dirname(home)) { errors.push(`"${raw}" is too broad: choose "Only the ones I choose" for folders instead.`); continue; }
    if (NEEDED.some(n => { const e = expand(n, home); return under(e, abs) || under(abs, e); })) { errors.push(`"${raw}" can't be kept out: Claude Code needs it to start.`); continue; }
    if (!p.keepOut.some(x => x.path === raw)) p.keepOut.push({ path: raw, mode: k?.mode === 'read' ? 'read' : 'hide' });
  }
  p.secrets = [...new Set(list(input?.secrets, 20).filter(id => SECRETS[id]))];
  p.internetAccess = input?.internetAccess === 'chosen' ? 'chosen' : 'all';
  // This computer's services (a dev server, a local database): all of them but Patchbay, or the ports listed.
  p.localAccess = input?.localAccess === 'chosen' ? 'chosen' : 'all';
  for (const n of list(input?.localPorts, 50)) {
    const v = Number(n);
    if (!Number.isInteger(v) || v < 1 || v > 65535) { errors.push(`"${n}" isn't a port: use a number from 1 to 65535.`); continue; }
    if (patchbayPorts().includes(v)) { errors.push(`${v} is Patchbay's port: it stays closed to agents.`); continue; }
    if (!p.localPorts.includes(v)) p.localPorts.push(v);
  }
  p.cliAccess = input?.cliAccess === 'chosen' ? 'chosen' : 'all';
  p.project = input?.project === 'read' ? 'read' : 'write';
  for (const f of list(input?.folders, 50)) {
    const raw = String(f?.path || '').trim(), abs = path.resolve(expand(raw, home));
    if (!/^(~|~\/|\/)/.test(raw) || raw.split(/[\\/]/).includes('..')) { errors.push(`Folder "${raw}": write it from / or from ~/.`); continue; }
    if (abs === '/' || abs === home || abs === path.dirname(home)) { errors.push(`Folder "${raw}" is too broad: pick a folder inside it.`); continue; }
    const write = f?.write === true;
    if (write && guarded(home).some(g => under(g, abs) || under(abs, g))) { errors.push(`Folder "${raw}" can't be writable: it holds Claude Code's or Patchguard's settings.`); continue; }
    p.folders.push({ path: raw, write });
  }
  for (const d of list(input?.internet, 100)) {
    const s = String(d || '').trim().toLowerCase();
    if (/(^|\.)localhost(:\d+)?$/.test(s)) { errors.push('This computer (localhost) can\'t be opened: Patchbay and your other local services live there.'); continue; }
    if (!DOMAIN.test(s) || IP.test(s)) { errors.push(`"${s}" isn't a domain, like github.com or *.example.com.`); continue; }
    if (!p.internet.includes(s)) p.internet.push(s);
  }
  // What Claude Code needs (git, Node) always runs and isn't ticked: a profile saved with it ticked loses nothing.
  for (const id of list(input?.cli ?? [], 100)) if (BY_ID.get(id)?.always) continue; else if (BY_ID.has(id) && !p.cli.includes(id)) p.cli.push(id); else if (!BY_ID.has(id)) errors.push(`Unknown tool "${id}".`);
  for (const c of list(input?.commands, 100)) {
    const name = String(c?.name || '').trim();
    // A program's name, as you would type it: no folder, no spaces.
    if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(name)) { errors.push(`"${name}" isn't a command name, like make or terraform-docs.`); continue; }
    if (!p.commands.some(x => x.name === name)) p.commands.push({ name, on: c?.on !== false });
  }
  const c = input?.claude || {}, C = p.claude;
  const dir = d => { const s = String(d || ''); return s === '' || (path.isAbsolute(s) && s !== '/') ? s : null; };
  const abs = x => path.isAbsolute(x) && x !== '/';
  C.extras = c.extras === 'chosen' ? 'chosen' : 'all';
  C.mcp = list(c.mcp, 500).map(m => ({ name: String(m?.name || '').slice(0, 200), dir: dir(m?.dir) })).filter(m => m.name && m.dir !== null);
  C.skills = list(c.skills, 2000).map(k => ({ name: String(k?.name || '').slice(0, 200), dir: dir(k?.dir), paths: list(k?.paths, 4).map(String).filter(abs) }))
    .filter(k => k.name && k.dir !== null && k.paths.length);
  C.plugins = [...new Set(list(c.plugins, 200).map(String).filter(x => /^[\w.@:/-]{1,200}$/.test(x)))];
  C.builtinSkills = c.builtinSkills !== false;
  C.toolsOff = list(c.toolsOff, 100).map(String).filter(t => /^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(t));
  C.hooks = c.hooks === true;
  return { profile: p, errors };
}

// Claude Code names an MCP server's tools mcp__<server>__<tool>, with every other character turned into "_".
const mcpPrefix = name => 'mcp__' + String(name).replace(/[^A-Za-z0-9_-]/g, '_');

// The sandbox-runtime settings for a profile. ctx: { cwd, home, tmp, agent, programRead, claudeRead, platform }.
function toSrt(p, ctx) {
  const home = ctx.home || HOME, x = s => expand(s, home);
  const all = p.folderAccess === 'all';
  const read = new Set([ctx.cwd]), write = new Set(all ? [home] : []), domains = new Set(), ports = new Set(), sockets = new Set();
  // With every folder open, nothing in your home is hidden; else the home folders (yours and others') are, but for what is listed.
  const denyRead = new Set(all ? [] : [path.dirname(home)]);
  // For writes, the deny list wins over the allow list, so these hold even inside an allowed folder.
  // Claude Code keeps its sessions in ~/.claude, so the folder itself stays writable where needed, but never what runs code or sets rules.
  // Nothing of the project's own: git (its settings and hooks) and the project's files stay the agent's to work with.
  const cc = claudeConfig(home, ctx.env);
  const denyWrite = new Set([DIR, PROGRAM, ...cc.files,
    ...cc.dirs.flatMap(d => ['settings.json', 'settings.local.json', 'keybindings.json', 'plugins', 'skills', 'agents', 'commands', 'hooks', 'output-styles', 'rules', 'CLAUDE.md'].map(f => path.join(d, f))),
    ...settingsScripts(home, cc.dirs, cc.files),
    // What runs on its own later, outside the sandbox: shell startup files, login items, the programs on your PATH.
    ...['.bashrc', '.bash_profile', '.bash_login', '.profile', '.zshrc', '.zprofile', '.zshenv', '.zlogin', '.zlogout', '.config/fish',
      '.ssh', '.gnupg', 'Library/LaunchAgents', '.config/autostart', '.config/systemd', '.local/bin', '.local/share/claude'].map(f => path.join(home, f)),
    ...(ctx.pathDirs || []).filter(d => d.startsWith(home + path.sep)),
    ...pathTargets((ctx.pathDirs || []).filter(d => d.startsWith(home + path.sep)), home)]);
  // A folder you chose as writable is yours to open: this list gives way inside it, but for Patchguard's own folder and
  // Claude Code's settings, which decide the agent's rules (a link's target included).
  const own = [DIR, PROGRAM, ...cc.files, ...cc.dirs];
  const fixed = new Set([...denyWrite].filter(q => own.some(f => under(q, f))).flatMap(q => [q, resolved(q)]).filter(Boolean));
  for (const q of [...denyWrite]) { const r = resolved(q); if (r && r !== q) denyWrite.add(r); }
  const mine = p.folderAccess === 'chosen' ? p.folders.filter(f => f.write).flatMap(f => [x(f.path), resolved(x(f.path))]).filter(Boolean) : [];
  for (const q of [...denyWrite]) if (mine.some(m => under(q, m)) && !fixed.has(q)) denyWrite.delete(q);
  const builtin = new Set(denyWrite);
  if (all || p.project === 'write') write.add(ctx.cwd);
  // Its own temp folder, sockets included (Claude Code talks to itself through one there).
  if (ctx.tmp) { read.add(ctx.tmp); write.add(ctx.tmp); sockets.add(ctx.tmp); }
  if (ctx.gate) { read.add(ctx.gate.dir); sockets.add(ctx.gate.sock); }
  // Other apps' temporary files and your external drives stay hidden too, with folders you choose: the agent gets its own temp folder.
  if (!all) ['/private/tmp', '/Volumes', ctx.tmpRoot].filter(Boolean).forEach(q => denyRead.add(q));
  (ctx.programRead || []).forEach(s => read.add(s));
  // Your language and region settings, which most programs read at start. The rest of ~/Library/Preferences stays hidden.
  ['.GlobalPreferences.plist', '.GlobalPreferences_m.plist', 'ByHost/.GlobalPreferences.*.plist'].forEach(f => read.add(x('~/Library/Preferences/' + f)));
  // "Only this project" leaves the folders you listed aside: they come back if you choose them again.
  if (p.folderAccess === 'chosen') for (const f of p.folders) { read.add(x(f.path)); if (f.write) write.add(x(f.path)); }
  // Every site is decided per request by allowSite (no "*": with it, the proxy would dial this computer for an address written
  // out, or for localhost). Chosen sites are listed.
  if (p.internetAccess === 'chosen') for (const d of p.internet) domains.add(d);
  // A tool you tick gets what it needs: its settings and logins, sites, ports, sockets. With "all tools", every program may run
  // and gets its installation (Node in ~/.nvm…), nothing more: logins, sites and servers only come with a tick.
  for (const r of RECIPES) {
    const ticked = r.always || (p.cliAccess === 'chosen' && p.cli.includes(r.id));
    if (p.cliAccess === 'all' || ticked) (r.run || []).forEach(s => read.add(x(s)));
    if (!ticked) continue;
    (r.read || []).forEach(s => read.add(x(s)));
    (r.write || []).forEach(s => { read.add(x(s)); write.add(x(s)); });
    (r.domains || []).forEach(d => domains.add(d));
    (r.ports || []).forEach(n => ports.add(n));
    (r.sockets || []).forEach(s => sockets.add(x(s)));
  }
  if (ctx.agent === 'claude') {
    // What Claude Code itself needs, found by running it in the sandbox and reading what got blocked.
    ['~/.claude', '~/.claude.json', '~/.local/state/claude', '~/Library/Keychains'].forEach(s => read.add(x(s)));
    (ctx.claudeRead || []).forEach(s => read.add(s));
    const c = f => path.join(home, '.claude', f), key = ctx.cwd.replace(/[^A-Za-z0-9]/g, '-');
    const records = ['projects', 'file-history', 'session-env', 'todos', 'debug', 'paste-cache', 'tasks', 'backups'];
    ['sessions', 'shell-snapshots', 'statsig', 'plans', 'telemetry'].forEach(d => write.add(c(d)));
    // With folders you choose, Claude Code's records of your other projects and sessions stay hidden (transcripts, prompt
    // history, file backups, pastes): it reads and writes this project's transcripts and this session's files, and may add to
    // the rest without reading it. shortcut: plans stay readable (their names don't say which session wrote them), and a path
    // Claude Code shortens (over 200 characters) keeps every record open.
    if (all || key.length > 200) records.forEach(d => write.add(c(d)));
    else {
      // As patterns (folder/*): sandbox-runtime lets a more specific allow reopen a pattern, not a plain folder inside ~/.claude.
      records.forEach(d => denyRead.add(c(d) + '/*'));
      denyRead.add(c('history.jsonl'));
      ['todos', 'debug', 'paste-cache', 'backups'].forEach(d => write.add(c(d)));
      [`projects/${key}`, ...(ctx.sid ? [`file-history/${ctx.sid}`, `session-env/${ctx.sid}`, `tasks/${ctx.sid}`] : [])].forEach(d => { read.add(c(d)); write.add(c(d)); });
    }
    [read, write].forEach(l => l.add(x('~/Library/Caches/claude-cli-nodejs')));
    write.add(path.join(home, '.claude.json.lock'));
    write.add(path.join(home, '.local', 'state', 'claude'));
    domains.add('api.anthropic.com');
    // The claude.ai connectors all go through one Anthropic host: it opens when at least one connector may be used.
    if (p.claude.extras === 'all' || p.claude.mcp.some(m => /^claude\.ai /.test(m.name))) domains.add('mcp-proxy.anthropic.com');
    // The skills you didn't choose, found at launch: unreadable, so Claude Code can't load them.
    (ctx.skillDeny || []).forEach(q => denyRead.add(q));
  }
  // A tool that may not run can't be read either, so the agent can't copy it elsewhere and run the copy.
  (ctx.execDeny || []).forEach(q => denyRead.add(q));
  // Kept out: hidden (no reading, no writing) or read only, even inside an open folder. A pattern starting with **/ covers
  // your home, and the project when it lives elsewhere.
  const elsewhere = [ctx.cwd, ...(p.folderAccess === 'chosen' ? p.folders.map(f => x(f.path)) : [])].filter(f => !under(f, home));
  const outPaths = q => q.startsWith('**/') ? [path.join(home, q), ...elsewhere.map(f => path.join(f, q))] : [x(q)];
  const hidden = [...p.keepOut.filter(k => k.mode === 'hide').flatMap(k => outPaths(k.path)), ...p.secrets.flatMap(id => SECRETS[id].paths.flatMap(outPaths))];
  hidden.forEach(q => { denyRead.add(q); denyWrite.add(q); });
  p.keepOut.filter(k => k.mode === 'read').flatMap(k => outPaths(k.path)).forEach(q => denyWrite.add(q));
  // What you keep out, closed where its links lead too (the list above already is).
  for (const q of [...denyWrite]) { if (builtin.has(q)) continue; const r = resolved(q); if (r && r !== q) denyWrite.add(r); }
  // A folder opened for reading (by a tool you ticked) inside something hidden would win over it: what you keep out wins.
  for (const q of [...read]) if (hidden.some(h => !h.includes('*') && under(q, h))) read.delete(q);
  // ~/Library exists on macOS only: elsewhere, such entries would name folders that aren't there.
  const here = list => [...list].filter(f => (ctx.platform || process.platform) === 'darwin' || !f.includes(`${path.sep}Library${path.sep}`));
  const network = { allowedDomains: [...domains], deniedDomains: [] };
  // shortcut: on Linux this computer's services stay closed (untested with bubblewrap there), until someone checks it.
  if (p.localAccess === 'all' && (ctx.platform || process.platform) === 'darwin') network.allowLocalBinding = true;
  else p.localPorts.forEach(n => ports.add(n));
  // When /etc/ssl/cert.pem lacks a site's root (example.com's, for one), Apple's curl asks macOS's own roots through this
  // service. It can fetch certificate data itself, outside the proxy: so only when every site is open anyway.
  if (p.internetAccess === 'all' && (ctx.platform || process.platform) === 'darwin') network.allowMachLookup = ['com.apple.TrustEvaluationAgent'];
  if (ports.size) network.allowLocalPorts = [...ports];
  if (sockets.size) network.allowUnixSockets = [...sockets];
  return { network, filesystem: { denyRead: here(denyRead), allowRead: here(read), allowWrite: here(write), denyWrite: here(denyWrite) }, allowPty: true };
}

// The tools in the list that may not run: with "only the ones I choose", every one not ticked.
const blockedTools = p => p.cliAccess === 'chosen' ? [...RECIPES.filter(r => !r.always && r.bins.length && !p.cli.includes(r.id)),
  ...p.commands.filter(c => !c.on).map(c => ({ id: `command:${c.name}`, name: c.name, bins: [c.name] }))] : [];

// Programs, by name: those allowed (ticked tools, your commands that are on), and those that may not run. Two tools can
// share a program ("git" and "GitHub" both run git): allowed in one, it runs.
const allowedBins = p => p.cliAccess === 'chosen' ? [...new Set([...RECIPES.filter(r => r.always).flatMap(r => r.bins), ...p.cli.flatMap(id => BY_ID.get(id)?.bins || []), ...p.commands.filter(c => c.on).map(c => c.name)])] : [];
function blockedBins(p) {
  const ok = new Set(allowedBins(p));
  return [...new Set(blockedTools(p).flatMap(t => t.bins))].filter(b => !ok.has(b));
}

// Forbids running programs, by adding rules at the end of the macOS sandbox profile inside a command sandbox-runtime wrapped
// (macOS applies the last rule that matches, so they come after its general "may run programs"). sandbox-runtime has no
// option for it. Returns null when the profile isn't where expected, so the caller can refuse to start rather than run unguarded.
// "Every site", request by request: anything but this computer. A name goes on to sandbox-runtime's own check of where it
// leads (loopback, this computer's addresses, metadata services); an address written out skips that check, so it is judged
// here: loopback, unspecified, link-local (cloud metadata), multicast and broadcast, and this computer's own addresses, in
// every spelling (IPv4-mapped IPv6 included). own: this computer's addresses.
function allowSite(p, host, own = []) {
  if (p.internetAccess !== 'all') return false;
  let h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '').replace(/\.$/, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost')) return false;
  const mapped = /^(?:0*:)*:?ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(h);
  if (mapped) h = mapped[1] || [parseInt(mapped[2], 16) >> 8, parseInt(mapped[2], 16) & 255, parseInt(mapped[3], 16) >> 8, parseInt(mapped[3], 16) & 255].join('.');
  // inet_aton shorthands (127.1, 2130706433, 0x7f.1, 0177.1) dial the address they spell.
  if (!require('net').isIP(h) && /^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+)){0,3}$/.test(h)) {
    const parts = h.split('.').map(n => /^0x/.test(n) ? parseInt(n, 16) : /^0\d/.test(n) ? parseInt(n, 8) : Number(n));
    const last = parts.pop(), bytes = parts.concat([...Array(4 - parts.length)].map((_, i, r) => Math.floor(last / 256 ** (r.length - 1 - i)) % 256));
    if (bytes.every(n => Number.isInteger(n) && n >= 0 && n < 256)) h = bytes.join('.');
  }
  const v = require('net').isIP(h);
  if (!v) return true;
  if (own.map(a => String(a).toLowerCase().replace(/%.*$/, '')).includes(h)) return false;
  if (v === 4) { const [a, b] = h.split('.').map(Number); return !(a === 0 || a === 127 || (a === 169 && b === 254) || a >= 224); }
  // IPv6: only global unicast (2000::/3); the rest is this computer, link-local, private or special.
  const g = parseInt(h.split(':')[0] || '0', 16);
  return g >= 0x2000 && g <= 0x3fff;
}

// The environment the agent gets: without the variables that carry an unticked tool's access (AWS_*, GH_TOKEN…), unless a
// ticked tool needs the same one, and without those of a secret group you keep out, whatever is ticked.
function envFor(p, env) {
  const tools = p.cliAccess === 'chosen' ? RECIPES.filter(r => r.env) : [];
  const off = [...tools.filter(r => !p.cli.includes(r.id)).map(r => r.env)], on = tools.filter(r => p.cli.includes(r.id)).map(r => r.env);
  const out = p.secrets.map(id => SECRETS[id].env).filter(Boolean);
  const removed = Object.keys(env).filter(k => out.some(re => re.test(k)) || (off.some(re => re.test(k)) && !on.some(re => re.test(k))));
  return { env: Object.fromEntries(Object.entries(env).filter(([k]) => !removed.includes(k))), removed };
}

// The kept-out files this project's git history (or its index: staged) holds anyway: kept out on disk, they stay readable
// through git. The commit that has one, or "staged".
function inHistory(p, cwd, run) {
  // In any letter case, as the guard compares names (.ENV is a .env).
  const specs = [...p.secrets.filter(id => SECRETS[id].git).flatMap(id => SECRETS[id].paths.map(q => `:(glob,icase)${q}`)),
    ...p.keepOut.map(k => expand(k.path)).filter(q => q.startsWith(cwd + path.sep)).map(q => `:(literal,icase)${path.relative(cwd, q)}`)];
  if (!specs.length) return null;
  // Every branch, tag and stash, and what the reflog still holds (a commit reset away stays readable for months).
  // git runs here on the Mac, in a repository an agent may have set up: its settings that start a program (a file monitor, a
  // signature checker, a fetch of missing objects through a command of its choice) are turned off.
  const git = ['-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', '-c', 'protocol.allow=never', '--no-pager', '-C', cwd];
  const r = run('git', [...git, 'log', '--all', '--reflog', '-1', '--format=%h', '--', ...specs]);
  // Too slow to answer (a big repository): said, rather than taken for "nothing there".
  if (r.status === null && r.error) return 'not checked: git took too long';
  if (r.status === 0 && r.stdout.trim()) return `commit ${r.stdout.trim()}`;
  const staged = run('git', [...git, 'ls-files', '--cached', '--', ...specs]);
  return staged.status === 0 && staged.stdout.trim() ? 'staged' : null;
}

// The keychain, with "only the ones I choose" for tools: /usr/bin/security can't run inside, and a stand-in asks patchguard,
// outside, which runs it for the items this profile opens: Claude Code's own (named "Claude Code…") and those a ticked tool
// names. A tool that runs /usr/bin/security by its full path itself (the GitHub CLI) can't go through it: ticked, it keeps
// the keychain open, and patchguard says so.
const keychainGated = p => p.cliAccess === 'chosen' && !p.cli.some(id => BY_ID.get(id)?.keychain);
const KC_COMMANDS = new Set(['find-generic-password', 'add-generic-password', 'delete-generic-password']);
const KC_WITH_VALUE = new Set(['-a', '-c', '-C', '-D', '-G', '-j', '-l', '-r', '-s', '-T', '-X']);
// Why a call is refused, or null. With -i, each line of the input is a call; a line is read the strict way (plain words or
// "quoted" ones, no backslash), so that the gatekeeper and security can't read it differently.
function keychainCheck(args, input = '', allowed = []) {
  let calls = [args];
  if (args[0] === '-i') {
    if (args.length !== 1) return 'only "security -i" alone is allowed';
    const lines = input.split('\n').map(l => l.trim()).filter(Boolean);
    if (!lines.length || lines.some(l => !/^(\s*("[^"\\]*"|[^\s"\\]+))+$/.test(l))) return 'a line the gatekeeper can\'t read for sure';
    calls = lines.map(l => [...l.matchAll(/"([^"]*)"|(\S+)/g)].map(m => m[1] ?? m[2]));
  }
  for (const w of calls) {
    if (!KC_COMMANDS.has(w[0])) return `only keychain items can be read or saved here, not "${w[0] || ''}"`;
    const services = [];
    for (let i = 1; i < w.length; i++) {
      if (w[i] === '-w' && w[0] === 'add-generic-password' && i + 1 < w.length) { i++; continue; }
      if (KC_WITH_VALUE.has(w[i]) && i + 1 < w.length) { if (w[i] === '-s') services.push(w[i + 1]); i++; continue; }
      if (['-w', '-g', '-U'].includes(w[i])) continue;
      return `"${w[i]}" isn't allowed here`;
    }
    if (services.length !== 1) return 'name one keychain item, once';
    if (!(services[0].startsWith('Claude Code') || allowed.includes(services[0]))) return `the keychain item "${services[0] ?? ''}" is closed by this profile`;
  }
  return null;
}

// Rules sandbox-runtime has no setting for, added at the end of its macOS profile, where they win over its own.
function addRules(wrapped, rules) {
  if (!rules.length) return wrapped;
  const start = wrapped.indexOf("/usr/bin/sandbox-exec -p '(version 1)\n");
  if (start < 0) return null;
  // The profile is one shell word, quoted the way sandbox-runtime quotes: '...' segments, and "'" for a quote inside.
  let i = start + "/usr/bin/sandbox-exec -p ".length, end = -1;
  while (i < wrapped.length && wrapped[i] !== ' ') {
    if (wrapped[i] === "'") { const j = wrapped.indexOf("'", i + 1); if (j < 0) return null; end = j; i = j + 1; }
    else if (wrapped[i] === '"') { const j = wrapped.indexOf('"', i + 1); if (j < 0) return null; i = j + 1; }
    else i++;
  }
  if (end < 0) return null;
  // The profile's own tag, so these refusals reach the block log like the others.
  const tag = (/\(with message "([^"]+)"\)/.exec(wrapped.slice(start, end)) || [])[1];
  return wrapped.slice(0, end) + '\n' + rules.map(r => tag && r.startsWith('(deny ') ? `${r.slice(0, -1)} (with message "${tag}"))` : r).join('\n') + wrapped.slice(end);
}
// A program that may not run: each copy found, by its path; and any file with its name (python3, python3.12…), wherever it
// is, so another version or a renamed copy doesn't run either. Such a file can't be read, so it can't be copied elsewhere.
const lit = q => '"' + q.replace(/[\\"]/g, c => '\\' + c) + '"';
const byName = n => `#"/${n.replace(/[.+]/g, '\\$&')}([.-]?[0-9][0-9.]*)?$"`;
// Python's real program is named Python, inside a Python.app of each Python installed: forbidden with python.
const PYTHON_APP = '#"/Python\\.app/Contents/MacOS/Python$"';
const programRules = (paths, names = []) => [...paths.filter(q => !q.includes("'")).map(q => `(deny process-exec* (literal ${lit(q)}))`),
  ...names.filter(n => /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(n)).flatMap(n => [`(deny process-exec* (regex ${byName(n)}))`,
    `(deny file-read-data (require-all (vnode-type REGULAR-FILE) (regex ${byName(n)})))`]),
  ...(names.some(n => /^python/.test(n)) ? [`(deny process-exec* (regex ${PYTHON_APP}))`, `(deny file-read-data (require-all (vnode-type REGULAR-FILE) (regex ${PYTHON_APP})))`] : [])];
// This computer: a server may start on a chosen port (reaching it is allowLocalPorts); Patchbay's ports stay closed whatever
// the profile says, so an agent can't use Patchbay to loosen its own profile.
const localRules = (p, closed) => [...(p.localAccess === 'chosen' ? p.localPorts.flatMap(n => [`(allow network-bind (local ip "*:${n}"))`, `(allow network-inbound (local ip "*:${n}"))`]) : []),
  ...closed.map(n => `(deny network-outbound (remote ip "localhost:${n}"))`)];
// Where Patchbay listens: its default port, and the one it recorded when it started.
function patchbayPorts() {
  let n; try { n = +JSON.parse(fs.readFileSync(path.join(DIR, 'patchbay.json'), 'utf8')).port; } catch {}
  return [...new Set([4317, n].filter(x => Number.isInteger(x) && x > 0 && x < 65536))];
}

// Told nothing, an agent takes a refusal for a broken machine (in one test it blamed macOS privacy settings) and may try to get around it.
const sandboxNote = name => `You are running inside the Patchguard sandbox profile "${name}". When a file, folder or site is refused ("Operation not permitted", a blocked connection), this sandbox refused it: don't try to get around it. Tell the user what was refused, so they can open it in the profile, in Patchbay under Patchguard.`;

// What Claude Code has in a folder, as it reports at start: its built-in tools, MCP servers, skills (with where each lives)
// and plugins. Patchbay shows it to choose from; patchguard reads it at launch to close what wasn't chosen.
const realOr = f => { try { return fs.realpathSync(f); } catch { return null; } };
// A file an agent may have written (a project's): read only if it's a small regular file, never a FIFO or a device, which
// would block Patchbay or never end.
function readSmall(f, max = 4e6) {
  let fd;
  try { fd = fs.openSync(f, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK); } catch { return null; }
  try { const st = fs.fstatSync(fd); return st.isFile() && st.size <= max ? fs.readFileSync(fd, 'utf8') : null; } catch { return null; } finally { fs.closeSync(fd); }
}
const asDict = o => o && typeof o === 'object' && !Array.isArray(o) ? o : {};
const firstLine = (f, max = 160) => {
  const m = /^description:\s*(.+)$/m.exec((readSmall(f) || '').slice(0, 4000)); return m ? m[1].replace(/^["']|["']$/g, '').slice(0, max) : '';
};
function inventoryShape(init, cwd, home = HOME) {
  const plugins = (init.plugins || []).map(p => ({ name: p.name, id: p.source || p.name, path: p.path }));
  const byPlugin = new Map(plugins.map(p => [p.name, p]));
  // Skills synced from claude.ai sit in one folder per account you signed in with.
  let synced = [];
  try { synced = fs.readdirSync(path.join(home, '.claude', 'skills', 'synced')).map(d => path.join(home, '.claude', 'skills', 'synced', d)); } catch {}
  const skills = (init.skills || []).map(name => {
    const [owner, short] = name.includes(':') ? name.split(':') : [null, name];
    const plugin = owner && byPlugin.get(owner);
    const dirs = plugin ? [path.join(plugin.path, 'skills', short)] : owner ? synced.map(d => path.join(d, short))
      : [path.join(cwd, '.claude', 'skills', name), path.join(home, '.claude', 'skills', name)];
    const found = dirs.filter(d => fs.existsSync(path.join(d, 'SKILL.md')));
    // Closed where it is listed and where it really is (your skills folder often holds links).
    const paths = [...new Set(found.flatMap(d => [d, realOr(d)]).filter(Boolean))];
    // Not found anywhere: it ships inside Claude Code itself.
    const source = plugin ? `plugin:${plugin.name}` : owner ? 'claude.ai' : !found.length ? 'builtin' : found[0].startsWith(cwd + path.sep) ? 'project' : 'yours';
    return { name, source, plugin: plugin?.id || null, paths, description: found.length ? firstLine(path.join(found[0], 'SKILL.md')) : '' };
  });
  const mcp = (init.mcp_servers || []).map(s => ({ name: s.name, status: s.status, prefix: mcpPrefix(s.name),
    source: /^claude\.ai /.test(s.name) ? 'claude.ai' : s.source === 'plugin' ? 'plugin' : 'yours' }));
  const tools = (init.tools || []).filter(t => !t.startsWith('mcp__')).sort();
  return { version: init.claude_code_version || '', tools, mcp, skills, plugins, agents: init.agents || [] };
}

// With "only the ones I choose": everything Claude Code has in this folder that the profile doesn't list is closed.
// inv: what it has here (inventoryShape). own: the MCP servers this folder adds itself (projectExtras), so a server chosen
// for one project isn't opened in another that has one of the same name.
// A chosen plugin brings its own skills and MCP servers along.
const pluginOf = n => (/^plugin:([^:]+)/.exec(n || '') || [])[1];
function launchPlan(p, inv, cwd, own = { mcp: [] }) {
  const c = p.claude, plan = { strict: false, mcpDeny: [], pluginsOff: [], skillDeny: [], noSkills: !c.builtinSkills };
  if (c.extras === 'all') return plan;
  const pluginOn = new Set(inv.plugins.filter(x => c.plugins.includes(x.id)).map(x => x.name));
  // Only a plugin's own server goes by its plugin (a project's .mcp.json can name one "plugin:…" too).
  const chosenMcp = s => s.source === 'plugin' && pluginOf(s.name) ? pluginOn.has(pluginOf(s.name)) : c.mcp.some(m => m.name === s.name && (own.mcp.includes(s.name) ? m.dir === cwd : m.dir === ''));
  // No MCP server at all, not even one a chosen plugin brings: none even starts.
  if (!inv.mcp.some(chosenMcp) && !c.mcp.length) plan.strict = true;
  else plan.mcpDeny = inv.mcp.filter(s => !chosenMcp(s)).map(s => s.prefix || mcpPrefix(s.name));
  plan.pluginsOff = inv.plugins.map(x => x.id).filter(id => !c.plugins.includes(id));
  const chosenSkill = k => pluginOf(k.source) ? pluginOn.has(pluginOf(k.source)) : c.skills.some(x => x.paths.some(q => k.paths.includes(q)));
  plan.skillDeny = [...new Set(inv.skills.filter(k => k.paths.length && !chosenSkill(k)).flatMap(k => k.paths))];
  return plan;
}

// Claude Code's own switches: built-in tools, MCP servers, plugins, skills, hooks, and the note that it runs in a sandbox.
function claudeArgs(p, plan = {}) {
  const c = p.claude, args = [], settings = {};
  if (!c.hooks) settings.disableAllHooks = true;
  if (plan.pluginsOff?.length) settings.enabledPlugins = Object.fromEntries(plan.pluginsOff.map(id => [id, false]));
  if (Object.keys(settings).length) args.push('--settings', JSON.stringify(settings));
  const deny = [...c.toolsOff, ...(plan.mcpDeny || [])];
  if (deny.length) args.push('--disallowedTools', deny.join(','));
  if (plan.strict) args.push('--strict-mcp-config');
  // The skills built into Claude Code can only go with all the others.
  if (!c.builtinSkills) args.push('--disable-slash-commands');
  args.push('--append-system-prompt', sandboxNote(p.name));
  return args;
}

// The profile in plain words, one line each.
function explain(p) {
  const lines = p.folderAccess === 'all' ? ['Every folder in your home: read and write. Claude Code\'s and Patchguard\'s own settings stay locked.']
    : [`This project's folder, where you run patchguard: ${p.project === 'write' ? 'read and write' : 'read only'}.`, ...(p.folderAccess === 'chosen' ? p.folders.map(f => `${f.path}: ${f.write ? 'read and write' : 'read only'}.`) : [])];
  const out = [...p.secrets.map(id => SECRETS[id].name), ...p.keepOut.map(k => `${k.path}${k.mode === 'read' ? ' (read only)' : ''}`)];
  if (out.length) lines.push(`Kept out: ${out.join(', ')}.`);
  const blocked = blockedTools(p);
  const allowed = [...p.cli.map(id => BY_ID.get(id).name), ...p.commands.filter(c => c.on).map(c => c.name)];
  if (p.cliAccess === 'chosen') lines.push(`Command-line tools: only ${allowed.length ? allowed.join(', ') : 'none from the list'}. These can't run at all: ${blocked.map(r => r.name).join(', ') || 'none'}.`);
  lines.push(p.localAccess === 'all' ? 'This computer: every service, and the agent can start its own servers. Patchbay stays closed.'
    : p.localPorts.length ? `This computer: ports ${p.localPorts.join(', ')} only.` : 'This computer: closed.');
  lines.push(p.internetAccess === 'all' ? 'Internet: every site.' : p.internet.length ? `Internet: ${p.internet.join(', ')}.` : 'Internet: none, apart from what the tools below need.');
  for (const id of p.cli) {
    const r = BY_ID.get(id), opens = [...(r.read || []), ...(r.write || []).map(w => `${w} (write)`), ...(r.domains || []), ...(r.ports || []).map(n => `local port ${n}`), ...(r.sockets || [])];
    lines.push(`${r.name}: ${opens.length ? opens.join(', ') : 'nothing more'}.${r.warn ? ` Warning: ${r.warn}` : ''}`);
  }
  const c = p.claude, names = l => l.length ? l.map(x => x.name || x).join(', ') : 'none';
  if (c.extras === 'all') lines.push('Claude Code: every MCP server, skill and plugin it has, now and later.');
  else lines.push(`Claude Code, only these: MCP servers: ${names(c.mcp)}. Skills: ${names(c.skills)}. Plugins: ${names(c.plugins)}. Anything else, added later included, stays off.`);
  lines.push(`Built-in tools: ${c.toolsOff.length ? `all but ${c.toolsOff.join(', ')}` : 'all'}. Built-in skills: ${c.builtinSkills ? 'on' : 'off, with every other skill'}. Hooks: ${c.hooks ? 'on' : 'off'}.`);
  lines.push(p.folderAccess === 'all' ? 'Nothing else can be reached.' : 'Everything else in your home folder stays hidden, and nothing else can be written or reached.');
  return lines;
}

// One sandbox block, as macOS logs it ("cat(123) deny(1) file-read-data /path") or as the proxy reports it.
function parseBlock(line) {
  const s = String(line || '');
  let m = /^deny network-outbound (\S+)/.exec(s);
  if (m) return { kind: 'internet', target: m[1].replace(/:443$/, ''), proc: '' };
  m = /^(.+?)\(\d+\) deny\(\d+\) (\S+)\s*(.*)$/.exec(s);
  if (!m) return { kind: 'other', target: s.slice(0, 300), proc: '' };
  const [, procRaw, op, target] = m, proc = /^\d+\.\d+\.\d+$/.test(procRaw) ? 'claude' : procRaw; // Claude Code's binary is named after its version
  const kind = op.startsWith('file-read') ? 'read' : op.startsWith('file-write') ? 'write' : /^network/.test(op) ? 'socket' : 'system';
  return { kind, target: (target || op).slice(0, 500), proc, op };
}

// Claude Code works in a folder once you said yes to trusting it, or a folder above it, and records that in ~/.claude.json.
function claudeProjects(home = HOME) {
  try { return JSON.parse(fs.readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR || home, '.claude.json'), 'utf8')).projects || {}; } catch { return {}; }
}
// The MCP servers a folder adds itself: its .mcp.json, and those added to Claude Code for that folder only.
// Its skills too: the folders of its .claude/skills that hold a SKILL.md.
function projectExtras(cwd, home = HOME) {
  let cfg = {}, file = {};
  try { cfg = JSON.parse(fs.readFileSync(path.join(process.env.CLAUDE_CONFIG_DIR || home, '.claude.json'), 'utf8')); } catch {}
  try { file = JSON.parse(readSmall(path.join(cwd, '.mcp.json')) ?? '{}'); } catch {}
  let skills = [];
  try { skills = fs.readdirSync(path.join(cwd, '.claude', 'skills')).slice(0, 500).filter(n => { try { return fs.statSync(path.join(cwd, '.claude', 'skills', n, 'SKILL.md')).isFile(); } catch { return false; } }); } catch {}
  return { mcp: [...new Set([...Object.keys(asDict(asDict(file).mcpServers)), ...Object.keys(asDict(cfg.projects?.[cwd]?.mcpServers))])], skills };
}
// Claude Code's list in a project's folder, without starting Claude Code there: an agent may have written that folder, its
// git settings included, and Claude Code runs git where it starts. Yours (asked from Patchbay's own empty folder), plus what
// the project adds, read from its files.
function withProject(data, cwd, home = HOME) {
  const extras = projectExtras(cwd, home), names = new Set(data.mcp.map(m => m.name));
  const skills = data.skills.map(k => ({ ...k, paths: [...k.paths] }));
  for (const name of extras.skills) {
    const d = path.join(cwd, '.claude', 'skills', name), paths = [d, realOr(d)].filter(Boolean);
    const k = skills.find(x => x.name === name && !x.plugin && x.source !== 'claude.ai');
    if (k) Object.assign(k, { paths: [...new Set([...paths, ...k.paths])], source: 'project', description: firstLine(path.join(d, 'SKILL.md')) || k.description });
    else skills.push({ name, source: 'project', plugin: null, paths: [...new Set(paths)], description: firstLine(path.join(d, 'SKILL.md')) });
  }
  return { ...data, skills, mcp: [...data.mcp.map(m => ({ ...m })), ...extras.mcp.filter(n => !names.has(n)).map(name => ({ name, status: 'not started', prefix: mcpPrefix(name), source: 'yours' }))] };
}

// What decides Claude Code's list in a folder, as one string: when it changes, the list is asked for again.
// claude.ai connectors aren't in any local file: a profile that uses one asks every time instead (see cli.js).
function inventoryKey(cwd, claudeBin, home = HOME) {
  const cfgDir = process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), cfgFile = path.join(process.env.CLAUDE_CONFIG_DIR || home, '.claude.json');
  const stat = f => { try { const s = fs.statSync(f); return `${s.size}:${s.mtimeMs}`; } catch { return '-'; } };
  const ls = d => { try { return fs.readdirSync(d).sort().map(n => `${n}=${stat(path.join(d, n))}`).join(','); } catch { return '-'; } };
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch {}
  const parts = [realOr(claudeBin) || claudeBin,
    ...['settings.json', 'settings.local.json', 'plugins/installed_plugins.json', 'plugins/known_marketplaces.json'].map(f => stat(path.join(cfgDir, f))),
    ls(path.join(cfgDir, 'skills')), ls(path.join(cfgDir, 'skills', 'synced')), ls(path.join(cfgDir, 'plugins', 'cache')),
    JSON.stringify(cfg.mcpServers || {}), JSON.stringify(cfg.projects?.[cwd]?.mcpServers || {}), JSON.stringify(cfg.projects?.[cwd]?.enabledMcpjsonServers || []),
    stat(path.join(cwd, '.mcp.json')), stat(path.join(cwd, '.claude', 'settings.json')), stat(path.join(cwd, '.claude', 'settings.local.json')), ls(path.join(cwd, '.claude', 'skills'))];
  return require('crypto').createHash('sha256').update(parts.join('\n')).digest('hex');
}
function isTrusted(dir, projects) {
  for (let d = dir; ; d = path.dirname(d)) {
    if (projects?.[d]?.hasTrustDialogAccepted === true) return true;
    if (d === path.dirname(d)) return false;
  }
}

module.exports = { HOME, DIR, PROGRAM, PROFILES, LOGS, RECIPES, SECRETS, blank, validate, toSrt, claudeArgs, sandboxNote, explain, parseBlock, mcpPrefix, expand, claudeProjects, isTrusted,
  projectExtras, withProject, readSmall, inventoryShape, launchPlan, inventoryKey, blockedTools, allowedBins, blockedBins, allowSite, envFor, inHistory, keychainGated, keychainCheck, addRules, programRules, localRules, patchbayPorts };
