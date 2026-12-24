#!/usr/bin/env node
'use strict';
// patchguard: run an agent, or any command, inside a profile you composed in Patchbay.
// The profile is read once, here, before the agent starts: nothing the agent does can change it for this run.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn, exec } = require('child_process');
const P = require('./profile');

const REGISTRY = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(P.HOME, '.claude'), 'sessions');
const USAGE = `Usage:
  patchguard <command> [args...] --profile <name>   Run a command, such as claude, inside a profile
  patchguard list                                List your profiles
  patchguard show <name>                         Show what a profile opens

Profiles live in ${P.PROFILES}. Compose them in Patchbay, under Patchguard.`;

const fail = msg => { console.error(`patchguard: ${msg}`); process.exit(2); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const quote = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
const which = bin => {
  for (const d of (process.env.PATH || '').split(path.delimiter)) {
    const f = path.join(d, bin);
    try { fs.accessSync(f, fs.constants.X_OK); if (fs.statSync(f).isFile()) return f; } catch {}
  }
  return null;
};
const real = f => { try { return fs.realpathSync(f); } catch { return f; } };
// Every copy of a program on this computer: on your PATH, in the usual places, where links lead, and the copy behind
// Apple's /usr/bin stand-ins (git, python3…), which hand over to Xcode's.
// The keychain gatekeeper: a socket only the sandbox can reach, and a stand-in for /usr/bin/security on the agent's PATH. The
// stand-in sends its arguments (and its input, for -i); patchguard checks them (P.keychainCheck) and runs the real one, outside.
// Its folder is readable inside, not writable.
function keychainGate() {
  const dir = real(fs.mkdtempSync(path.join(os.tmpdir(), 'patchguard-keychain-'))), sock = path.join(dir, 'k.sock');
  fs.copyFileSync(path.join(__dirname, 'security.zsh'), path.join(dir, 'security'));
  fs.chmodSync(path.join(dir, 'security'), 0o755);
  const server = require('net').createServer(c => {
    let buf = Buffer.alloc(0), done = false;
    const reply = (code, out, err) => { const o = Buffer.from(out), e = Buffer.from(err); c.end(Buffer.concat([Buffer.from(`${code}\n${o.length}\n${e.length}\n`), o, e])); };
    c.on('error', () => {});
    c.on('data', d => {
      if (done) return;
      buf = Buffer.concat([buf, d]);
      if (buf.length > 1e6) { done = true; return reply(1, '', 'patchguard: request too long\n'); }
      // Count, arguments, input length, each ended by a NUL byte; then the input.
      const parts = []; let at = 0;
      const next = () => { const j = buf.indexOf(0, at); if (j < 0) return null; const v = buf.subarray(at, j).toString(); at = j + 1; return v; };
      const n = next(); if (n === null) return;
      for (let k = 0; k < +n; k++) { const a = next(); if (a === null) return; parts.push(a); }
      const len = next(); if (len === null || buf.length - at < +len) return;
      done = true;
      const input = buf.subarray(at, at + +len).toString(), why = P.keychainCheck(parts, input);
      if (why) return reply(1, '', `patchguard: ${why}.\n`);
      const p = spawn('/usr/bin/security', parts, { stdio: ['pipe', 'pipe', 'pipe'] });
      const out = [], err = [];
      p.stdout.on('data', x => out.push(x)); p.stderr.on('data', x => err.push(x));
      p.on('close', code => reply(code ?? 1, Buffer.concat(out), Buffer.concat(err)));
      p.stdin.end(input);
    });
  });
  server.listen(sock);
  return { dir, sock, close: () => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

function programPaths(bin) {
  const out = new Set(), dirs = [...(process.env.PATH || '').split(path.delimiter), '/usr/bin', '/bin', '/usr/local/bin', '/opt/homebrew/bin', '/opt/local/bin'];
  for (const d of dirs) {
    if (!d) continue;
    const f = path.join(d, bin);
    try { if (fs.statSync(f).isFile()) { out.add(f); out.add(real(f)); } } catch {}
  }
  if (process.platform === 'darwin' && out.has(`/usr/bin/${bin}`)) {
    try { const x = execFileSync('/usr/bin/xcrun', ['-f', bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim(); if (x) { out.add(x); out.add(real(x)); } } catch {}
    const clt = `/Library/Developer/CommandLineTools/usr/bin/${bin}`;
    if (fs.existsSync(clt)) { out.add(clt); out.add(real(clt)); }
  }
  return [...out];
}
// A script tool runs through an interpreter that stays allowed (npm through Node): the package it comes in can't be read
// either, so it can't be started that way. A Node package (inside a node_modules folder) or a Homebrew formula's folder.
function packageOf(file) {
  const f = real(file), brew = /^(\/opt\/homebrew|\/usr\/local)\/Cellar\/[^/]+/.exec(f);
  if (brew) return brew[0];
  for (let d = path.dirname(f); d.includes(`${path.sep}node_modules${path.sep}`); d = path.dirname(d)) if (fs.existsSync(path.join(d, 'package.json'))) return d;
  return null;
}
// What a script runs on, from its first line ("#!/usr/bin/env python3", "#!/opt/.../python"): an allowed tool keeps it.
function runsOn(file, depth = 0) {
  if (depth > 3) return [];
  let head = '';
  try { const fd = fs.openSync(file, 'r'), b = Buffer.alloc(256); fs.readSync(fd, b, 0, 256, 0); fs.closeSync(fd); head = b.toString('utf8'); } catch { return []; }
  if (!head.startsWith('#!')) return [];
  const words = head.slice(2).split('\n')[0].trim().split(/\s+/);
  const it = path.basename(words[0]) === 'env' ? which(words.find((w, i) => i > 0 && !w.startsWith('-')) || '') : words[0];
  return it ? [it, real(it), ...runsOn(real(it), depth + 1)] : [];
}

function load(name) {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name || '')) fail(`"${name}" isn't a profile name. See: patchguard list`);
  const f = path.join(P.PROFILES, name + '.json');
  let raw;
  try { raw = JSON.parse(fs.readFileSync(f, 'utf8')); }
  catch (e) { fail(e.code === 'ENOENT' ? `No profile named "${name}". See: patchguard list` : `Can't read ${f}: ${e.message}`); }
  const { profile, errors } = P.validate({ ...raw, name });
  if (errors.length) fail(`The profile "${name}" has problems:\n  ${errors.join('\n  ')}`);
  return profile;
}

function list() {
  let names = [];
  try { names = fs.readdirSync(P.PROFILES).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).sort(); } catch {}
  if (!names.length) return console.log(`No profile yet. Compose one in Patchbay, under Patchguard (they are saved in ${P.PROFILES}).`);
  for (const n of names) console.log(n);
}

function show(name) {
  const p = load(name);
  console.log(`${name}\n${P.explain(p).map(l => `  ${l}`).join('\n')}`);
  const args = P.claudeArgs(p);
  console.log(`\nWith claude, patchguard adds: ${args.map(a => /^[\w./,=-]+$/.test(a) ? a : quote(a)).join(' ')}`);
  if (p.claude.extras === 'chosen') console.log('At launch, it also closes the MCP servers, skills and plugins Claude Code has in that folder that this profile doesn\'t list.');
  console.log(`Sandbox settings:\n${JSON.stringify(P.toSrt(p, { cwd: process.cwd(), agent: 'claude', tmp: '<a temporary folder>' }), null, 2)}`);
}

// Every process started below `root`, from the process table.
function descendants(root) {
  const kids = new Map();
  try {
    for (const line of execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).split('\n')) {
      const [pid, ppid] = line.trim().split(/\s+/).map(Number);
      if (pid) { if (!kids.has(ppid)) kids.set(ppid, []); kids.get(ppid).push(pid); }
    }
  } catch { return []; }
  const out = [], todo = [root];
  while (todo.length) for (const k of kids.get(todo.pop()) || []) { out.push(k); todo.push(k); }
  return out;
}

// What Claude Code has in this folder: from the cache while nothing that decides it changed, else asked again, from inside
// the sandbox, so a project's MCP servers never start outside its walls just to be listed. No model is called.
// claude.ai connectors aren't in any local file: a profile that uses one asks every time.
async function inventory(SandboxManager, base, rules, cwd, bin, env, profile, home) {
  const file = path.join(P.DIR, 'cache', require('crypto').createHash('sha256').update(cwd).digest('hex').slice(0, 24) + '.json');
  const key = P.inventoryKey(cwd, bin, home), connectors = profile.claude.mcp.some(m => /^claude\.ai /.test(m.name));
  if (!connectors) {
    try { const c = JSON.parse(fs.readFileSync(file, 'utf8')); if (c.key === key && Date.now() - c.at < 24 * 3600e3) return c.inv; } catch {}
  }
  process.stderr.write('patchguard: checking what Claude Code has in this folder…\n');
  const cmd = [bin, '-p', '/cost', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--settings', '{"disableAllHooks":true}'].map(quote).join(' ');
  // In the same walls as the agent: its forbidden tools and Patchbay's ports closed too (its MCP servers start here).
  const wrapped = P.addRules(await SandboxManager.wrapWithSandbox(cmd + ' < /dev/null', undefined, base), rules);
  if (!wrapped) return null;
  const out = await new Promise(ok => exec(wrapped, { cwd, env, timeout: 90000, maxBuffer: 32 << 20 }, (err, stdout) => ok(String(stdout || ''))));
  let init = null;
  for (const l of out.split('\n')) { try { const d = JSON.parse(l); if (d.type === 'system' && d.subtype === 'init') { init = d; break; } } catch {} }
  if (!init) return null;
  const inv = P.inventoryShape(init, cwd, home);
  try { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, JSON.stringify({ key, at: Date.now(), inv }), { mode: 0o600 }); } catch {}
  return inv;
}

async function run(argv) {
  const at = argv.findIndex(a => a === '--profile' || a.startsWith('--profile='));
  if (at < 0) fail(`Which profile? Add --profile <name>.\n\n${USAGE}`);
  const name = argv[at].includes('=') ? argv[at].split('=')[1] : argv[at + 1];
  const rest = argv.filter((_, i) => i !== at && (argv[at].includes('=') || i !== at + 1));
  const [command, ...args] = rest;
  if (!command) fail(USAGE);
  const profile = load(name);
  // The VM engine: the agent runs in its own Linux VM, where only what the profile shares exists. Never replaced silently:
  // without it, patchguard says what is missing and stops. The native sandbox (what follows) only when asked for.
  if (process.env.PATCHGUARD_ENGINE !== 'native') {
    const engine = path.join(__dirname, 'engine');
    const weaker = 'Or set PATCHGUARD_ENGINE=native to use the native sandbox on this computer, knowing its walls are weaker.';
    if (process.platform !== 'darwin' || process.arch !== 'arm64') fail(`The VM engine needs a Mac with Apple silicon. ${weaker}`);
    const missing = ['target/release/pg-vm', 'target/initrd.cpio', 'kernel/out/Image', 'image/out/rootfs.squashfs', 'image/out/bins.txt'].filter(f => !fs.existsSync(path.join(engine, f)));
    if (missing.length) fail(`The VM engine isn't set up (missing: ${missing.join(', ')}). Run ${path.join(engine, 'setup.sh')} once.\n${weaker}`);
    // Ready-made files from another version than this code (it moved on without setup.sh): said, never run mismatched.
    const read = f => { try { return fs.readFileSync(path.join(engine, f), 'utf8'); } catch { return ''; } };
    const release = /^sha256 (\S+)$/m.exec(read('release.txt'))?.[1], installed = read('target/installed').trim();
    if (release && installed.startsWith('release ') && installed !== `release ${release}`) fail(`The VM engine's files are from another version than this code. Run ${path.join(engine, 'setup.sh')} again.`);
    // What you keep out but git already holds stays readable through git (git is the agent's): said before it starts.
    const copy = P.inHistory(profile, real(process.cwd()), (c, a) => require('child_process').spawnSync(c, a, { encoding: 'utf8', timeout: 5000 }));
    if (copy) process.stderr.write(copy.startsWith('not checked') ? 'patchguard: couldn\'t check this project\'s git history for a file you keep out (git took too long): the agent can read what git holds.\n' : `patchguard: a file you keep out is in this project's git history (${copy}): the agent can read that copy through git.\n`);
    // Claude Code in the VM: the same version as this Mac's, as its Linux build (claude-code.js).
    const vmEnv = { ...process.env };
    if (path.basename(command) === 'claude') {
      const show = process.stderr.isTTY ? m => process.stderr.write(`\r  ${m}   `) : undefined;
      try { vmEnv.PATCHGUARD_CLAUDE_CODE = await require('./claude-code').ensure(path.join(P.DIR, 'claude-code'), which('claude'), { log: m => process.stderr.write(`patchguard: ${m}\n`), show }); }
      catch (e) { fail(e.message); }
      if (show) process.stderr.write('\r\x1b[K');
    }
    const r = require('child_process').spawnSync(path.join(engine, 'target', 'release', 'pg-vm'), ['run', '--profile', name, '--', command, ...args], { stdio: 'inherit', env: vmEnv });
    process.exit(r.status ?? 1);
  }
  process.stderr.write('patchguard: native sandbox (PATCHGUARD_ENGINE=native): its walls are weaker than the VM engine\'s.\n');
  const cwd = process.cwd(), home = P.HOME;
  if (cwd === '/' || cwd === home || cwd === path.dirname(home) || [P.DIR, path.join(home, '.claude')].some(g => cwd === g || cwd.startsWith(g + path.sep)))
    fail(`Run patchguard from a project folder: here, the agent would get ${cwd === '/' || cwd === path.dirname(home) ? 'every' : 'your whole home'} folder, or its own settings.`);
  const bin = which(command) || (fs.existsSync(command) ? path.resolve(command) : null);
  if (!bin) fail(`Can't find "${command}" on your PATH.`);
  const agent = path.basename(command) === 'claude' ? 'claude' : 'other';
  // The program's own folder, wherever it is installed (and Node's, for a program written in JavaScript).
  const programRead = [path.dirname(bin), path.dirname(real(bin))];
  if (/\.[cm]?js$/.test(real(bin)) && which('node')) programRead.push(path.dirname(real(which('node'))));
  const claudeRead = [];
  if (agent === 'claude') {
    // Your skills folder may hold links to skills stored elsewhere: Claude Code reads them where they really are.
    const skills = path.join(home, '.claude', 'skills');
    try { for (const s of fs.readdirSync(skills)) { const r = real(path.join(skills, s)); if (!r.startsWith(skills)) claudeRead.push(r); } } catch {}
    // Claude Code asks before it works in a folder you haven't trusted, and it can't save your answer from inside the sandbox.
    const interactive = !args.some(a => a === '-p' || a === '--print');
    if (interactive) {
      if (!P.isTrusted(cwd, P.claudeProjects(home))) fail('Claude Code hasn\'t been told to trust this folder yet, and it can\'t save that from inside the sandbox.\nRun claude here once without patchguard, choose "Yes, I trust this folder", quit, then run patchguard again.');
    }
  }

  let SandboxManager;
  try { ({ SandboxManager } = require('@anthropic-ai/sandbox-runtime')); }
  catch { fail(`sandbox-runtime isn't installed. Run: npm install --prefix ${quote(__dirname)}`); }

  const tmp = real(fs.mkdtempSync(path.join(os.tmpdir(), 'patchguard-'))); // its real path: the sandbox's rules compare real paths
  process.env.CLAUDE_CODE_TMPDIR = tmp; // sandbox-runtime gives the agent this TMPDIR (else /tmp/claude, shared and hidden)
  fs.mkdirSync(P.LOGS, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
  const logFile = path.join(P.LOGS, `${stamp}-${process.pid}.jsonl`);
  const log = o => { try { fs.appendFileSync(logFile, JSON.stringify({ t: Date.now(), ...o }) + '\n', { mode: 0o600 }); } catch {} };
  log({ type: 'start', profile: name, command: path.basename(command), cwd, pid: process.pid });

  // Started from inside another Claude Code session, the agent would inherit that session's ids and messaging token.
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|MESSAGING_\w+|SESSION_\w+|CHILD_\w+|STARTER_\w+))$/.test(k)));
  const { env, removed } = P.envFor(profile, inherited);
  if (removed.length) process.stderr.write(`patchguard: kept from the agent: ${removed.join(', ')}.\n`);
  // Its own temp folder, for every program: the shared ones stay hidden with folders you choose.
  Object.assign(env, { PATCHGUARD_PROFILE: name, CLAUDE_CODE_TMPDIR: tmp, TMPDIR: tmp + '/' });
  const copy = P.inHistory(profile, cwd, (c, a) => require('child_process').spawnSync(c, a, { encoding: 'utf8', timeout: 5000 }));
  if (copy) process.stderr.write(copy.startsWith('not checked') ? 'patchguard: couldn\'t check this project\'s git history for a file you keep out (git took too long): the agent can read what git holds.\n' : `patchguard: a file you keep out is in this project's git history (${copy}): the agent can read that copy through git.\n`);
  if (agent === 'claude') env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'; // no update checks or telemetry: they would only show up as blocks

  // The session's id, known before it starts: its own records get opened, and Patchbay knows which session the blocks are on.
  // A new session gets one from patchguard; resuming keeps the id given, or the last session here with -c.
  const resumes = args.some(a => /^(-r|-c|--resume|--continue|--session-id|--fork-session)(=|$)/.test(a));
  let sid = null;
  if (agent === 'claude' && !args.includes('--fork-session')) {
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const val = f => { const i = args.findIndex(a => a === f || a.startsWith(f + '=')); return i < 0 ? null : args[i].includes('=') ? args[i].split('=')[1] : args[i + 1]; };
    sid = ['-r', '--resume', '--session-id'].map(val).find(v => UUID.test(v || '')) || null;
    if (!sid && args.some(a => a === '-c' || a === '--continue')) {
      const dir = path.join(home, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
      try { sid = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).map(f => [f, fs.statSync(path.join(dir, f)).mtimeMs]).sort((a, b) => b[1] - a[1])[0]?.[0].slice(0, -6) || null; } catch {}
    }
    if (!resumes) sid = require('crypto').randomUUID();
  }
  // The keychain gatekeeper, when the profile chooses its tools (macOS): see keychainGated in profile.js.
  let gate = null;
  if (process.platform === 'darwin' && profile.cliAccess === 'chosen') {
    if (P.keychainGated(profile)) gate = keychainGate();
    else process.stderr.write('patchguard: the keychain stays open: the GitHub CLI reads its login there itself.\n');
  }
  if (gate) Object.assign(env, { PATH: `${gate.dir}${path.delimiter}${env.PATH || ''}`, PATCHGUARD_KEYCHAIN: gate.sock });
  const ctx = { cwd, home, tmp, tmpRoot: real(os.tmpdir()), sid, gate, agent, programRead, claudeRead, pathDirs: (process.env.PATH || '').split(path.delimiter).filter(Boolean) };
  const base = P.toSrt(profile, ctx);
  // Every site, minus this computer: see allowSite. This computer's addresses are read once, at start.
  const ownAddresses = Object.values(os.networkInterfaces()).flat().map(i => i.address);
  await SandboxManager.initialize(base, async ({ host }) => P.allowSite(profile, host, ownAddresses), true);
  // The tools that may not run: every copy of them, and the package a script tool comes in, unreadable and unable to start.
  // What an allowed tool runs on stays allowed (Homebrew's aws is a Python script: forbidding Python would forbid it too),
  // and patchguard says so.
  const keep = new Set(P.allowedBins(profile).flatMap(programPaths).flatMap(f => [f, real(f), ...runsOn(f)]));
  const blockedPaths = [...new Set(P.blockedBins(profile).flatMap(programPaths))].filter(q => !keep.has(q) && !keep.has(real(q)));
  const packages = [...new Set(blockedPaths.map(packageOf))].filter(r => r && ![...keep].some(k => k === r || k.startsWith(r + path.sep)));
  const execDeny = [...blockedPaths, ...packages, ...(gate ? ['/usr/bin/security'] : [])];
  const blockedNames = [];
  for (const b of P.blockedBins(profile)) if (programPaths(b).some(q => keep.has(q) || keep.has(real(q)))) process.stderr.write(`patchguard: ${b} stays allowed: a tool you allowed runs on it.\n`);
    else blockedNames.push(b);
  const rules = [...P.programRules(execDeny, blockedNames), ...(process.platform === 'darwin' ? P.localRules(profile, P.patchbayPorts()) : [])];
  // With "only the ones I choose", what Claude Code has here and wasn't chosen gets closed, added-later things included.
  let plan = {};
  if (agent === 'claude' && profile.claude.extras === 'chosen') {
    const inv = await inventory(SandboxManager, P.toSrt(profile, { ...ctx, execDeny }), rules, cwd, bin, env, profile, home);
    if (!inv) fail('Couldn\'t read what Claude Code has in this folder, so what you didn\'t choose couldn\'t be closed. Nothing was started.\nCheck that claude runs here, then try again.');
    plan = P.launchPlan(profile, inv, cwd, P.projectExtras(cwd, home));
  }
  const config = P.toSrt(profile, { ...ctx, skillDeny: plan.skillDeny, execDeny });
  // Blocks: the store keeps only its latest entries, so new ones are counted from its running total.
  // Counting starts now: what the list's check ran into above isn't the agent's doing.
  const store = SandboxManager.getSandboxViolationStore();
  let seen = store.getTotalCount(), logged = 0;
  store.subscribe(all => {
    const fresh = Math.min(store.getTotalCount() - seen, all.length);
    seen = store.getTotalCount();
    for (const v of all.slice(all.length - fresh)) {
      const b = P.parseBlock(v.line);
      if (logged++ < 20000) log({ type: 'block', ...b });
    }
  });
  // macOS needs a moment to start streaming its sandbox log: without it, the first blocks would go unrecorded.
  if (process.platform === 'darwin') await sleep(1000);

  const extra = agent === 'claude' ? P.claudeArgs(profile, plan) : [];
  // Your own --append-system-prompt keeps its text: the sandbox note goes in front of it, in the same flag.
  const own = agent === 'claude' ? args.findIndex(a => a === '--append-system-prompt' || a.startsWith('--append-system-prompt=')) : -1;
  if (own >= 0) {
    const note = extra.splice(extra.indexOf('--append-system-prompt'), 2)[1];
    if (args[own].includes('=')) args[own] = `--append-system-prompt=${note}\n\n${args[own].slice(args[own].indexOf('=') + 1)}`;
    else if (own + 1 < args.length) args[own + 1] = `${note}\n\n${args[own + 1]}`;
  }
  // Name the session up front, so Patchbay knows for sure which session these blocks belong to. Resuming keeps the session's own id.
  if (agent === 'claude' && !resumes) {
    extra.push('--session-id', sid);
    log({ type: 'session', sid });
  }
  const line = [command, ...extra, ...args].map(quote).join(' ');
  const wrapped = P.addRules(await SandboxManager.wrapWithSandbox(line, undefined, config), rules);
  if (!wrapped) fail('Couldn\'t forbid the command-line tools this profile leaves unticked, so nothing was started. Forbidding tools works on macOS only for now.');
  const child = spawn(wrapped, { shell: true, stdio: 'inherit', env });

  // Ctrl-C belongs to the agent (it stops a turn): the terminal sends it there directly.
  process.on('SIGINT', () => {});
  for (const sig of ['SIGTERM', 'SIGHUP']) process.on(sig, () => child.kill(sig));
  // Which Claude Code session runs in here, from its own list of running sessions, so Patchbay can show the blocks on it.
  const sessions = new Set(extra.includes('--session-id') ? [extra[extra.indexOf('--session-id') + 1]] : []);
  const watch = setInterval(() => {
    for (const pid of descendants(child.pid)) {
      try {
        const sid = JSON.parse(fs.readFileSync(path.join(REGISTRY, `${pid}.json`), 'utf8')).sessionId;
        if (sid && !sessions.has(sid)) { sessions.add(sid); log({ type: 'session', sid }); }
      } catch {}
    }
  }, 1000);
  child.on('exit', (code, signal) => setTimeout(async () => {
    clearInterval(watch);
    log({ type: 'end', code, signal });
    try { await SandboxManager.reset(); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
    if (gate) gate.close();
    process.exit(code ?? (signal ? 128 + (os.constants.signals[signal] || 0) : 1));
  }, 1200)); // the last blocks reach the log a moment after the process ends
}

const [cmd, ...more] = process.argv.slice(2);
if (!cmd || cmd === '-h' || cmd === '--help') console.log(USAGE);
else if (cmd === 'list' && !more.length) list();
else if (cmd === 'show' && more.length === 1) show(more[0]);
else run(process.argv.slice(2)).catch(e => fail(e.message));
