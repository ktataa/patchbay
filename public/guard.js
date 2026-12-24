'use strict';
// Patchguard in Patchbay: compose what an agent may touch, and see what a guarded session got blocked from.
// You write the rules: this page only shows them and saves what you composed. The patchguard command applies them.

// Loaded before app.js: it only defines things here. app.js calls initGuard() once its own state exists.
function initGuard() {
  // ev: what Claude Code has everywhere. invs: what it has in each project, by folder. added: the projects you follow here.
  S.g = { data: null, loading: false, error: '', name: null, draft: null, orig: '', q: '', msg: '', errors: [], confirmDelete: false, allTools: false,
    ev: null, invs: new Map(), added: JSON.parse(localStorage.pgProjects || '[]'),
    // mode: 'view' shows a saved profile's summary, 'edit' walks through the steps. sec: the section open in step 2.
    mode: 'view', step: 1, sec: 'files' };
  S.gb = null; // the open session's blocks
  const el = $('#guard');
  el.addEventListener('input', guardInput);
  el.addEventListener('change', guardChange);
  el.addEventListener('submit', guardSubmit);
}

const gBlank = () => ({ name: '', folderAccess: 'all', project: 'write', folders: [], keepOut: [], secrets: [], internetAccess: 'all', internet: [], localAccess: 'all', localPorts: [], cliAccess: 'all', cli: [], commands: [],
  claude: { extras: 'all', mcp: [], skills: [], plugins: [], builtinSkills: true, toolsOff: [], hooks: false } });
const gClone = o => JSON.parse(JSON.stringify(o));
const gDirty = () => S.g.draft && JSON.stringify(S.g.draft) !== S.g.orig;
const ICON_FOLDER = '<svg viewBox="0 0 16 16"><path d="M2.5 4.5h4l1.5 1.5h5.5v6.5h-11z"/></svg>';
const ICON_SHIELD = '<svg viewBox="0 0 16 16"><path d="M8 2l5 2v3.6c0 3-2.1 5.3-5 6.4-2.9-1.1-5-3.4-5-6.4V4z"/></svg>';

async function postJSON(url, body) {
  let r;
  try { r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body == null ? '' : JSON.stringify(body) }); }
  catch { throw new Error('Cannot reach Patchbay. Check that it is still running.'); }
  const o = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error((o.errors || [o.error || r.statusText]).join(' ')), { errors: o.errors });
  return o;
}

function showGuard() {
  open(null, 'guard');
  if (!S.g.data && !S.g.loading) loadGuard();
  if (!S.g.ev) loadEverywhere(false);
  S.g.added.forEach(p => S.g.invs.has(p) || loadProject(p, false));
  // What your agents used, to show next to each skill and MCP server.
  if (!S.pat?.data && !S.pat?.loading) loadPatterns(false);
  $('#guard').scrollTop = 0;
}
async function loadGuard(keep) {
  S.g.loading = true; invalidate('guard');
  try {
    S.g.data = await getJSON('/api/guard'); S.g.error = '';
    const names = S.g.data.profiles.map(p => p.name);
    if (!keep) { if (S.g.name && names.includes(S.g.name)) pickProfile(S.g.name); else if (names.length && !S.g.draft) pickProfile(names[0]); }
  } catch (e) { S.g.error = e.message; }
  S.g.loading = false; invalidate('guard', 'top');
}
function pickProfile(name) {
  const p = S.g.data?.profiles.find(x => x.name === name);
  S.g.name = name; S.g.draft = gClone(p?.profile || { ...gBlank(), name });
  if (!S.g.draft.claude.extras) S.g.draft.claude = gBlank().claude; // saved before "all / only the ones I choose": starts over, closed
  S.g.orig = JSON.stringify(S.g.draft);
  S.g.errors = p?.errors || []; S.g.msg = ''; S.g.confirmDelete = false; S.g.mode = 'view';
  invalidate('guard');
}
function newProfile() {
  S.g.name = null; S.g.draft = gBlank(); S.g.orig = ''; S.g.errors = []; S.g.msg = ''; S.g.confirmDelete = false; S.g.mode = 'edit'; S.g.step = 1; S.g.sec = 'files';
  invalidate('guard');
  requestAnimationFrame(() => $('#guard [data-g="name"]')?.focus());
}
// Claude Code's list, asked from an empty folder (what follows you everywhere) or from a project (plus what it adds).
async function askClaude(query, set) {
  set({ loading: true });
  try { const r = await getJSON(`/api/guard/inventory?${query}`); set(r.data ? { data: r.data, at: r.at } : { error: r.error }); }
  catch (e) { set({ error: e.message }); }
}
function loadEverywhere(fresh) {
  return askClaude(`everywhere=1${fresh ? '&fresh=1' : ''}`, v => { S.g.ev = { ...(v.loading ? { data: S.g.ev?.data, at: S.g.ev?.at } : {}), ...v }; invalidate('guard'); });
}
function loadProject(dir, fresh) {
  return askClaude(`cwd=${encodeURIComponent(dir)}${fresh ? '&fresh=1' : ''}`, v => { const old = S.g.invs.get(dir); S.g.invs.set(dir, { ...(v.loading ? { data: old?.data, at: old?.at } : {}), ...v }); invalidate('guard'); });
}
function followProject(dir, on) {
  S.g.added = on ? [...new Set([...S.g.added, dir])] : S.g.added.filter(p => p !== dir);
  localStorage.pgProjects = JSON.stringify(S.g.added);
  if (on && !S.g.invs.has(dir)) loadProject(dir, false);
  invalidate('guard');
}
// Every list read so far, to find a skill's folders or an MCP server's name wherever it was listed.
const gLists = () => [S.g.ev?.data, ...[...S.g.invs.values()].map(v => v.data)].filter(Boolean);

async function saveProfile() {
  const d = S.g.draft, old = S.g.name;
  if (!d) return;
  const why = nameProblem(d);
  if (why) { S.g.step = 1; S.g.errors = []; return invalidate('guard'); }
  S.g.errors = []; S.g.msg = 'Saving…'; invalidate('guard');
  try {
    const r = await postJSON(`/api/guard/profiles/${encodeURIComponent(d.name)}`, d);
    // Saved under a new name: the old file goes, so the profile is renamed rather than copied.
    if (old && old !== d.name) await postJSON(`/api/guard/profiles/${encodeURIComponent(old)}/delete`).catch(() => {});
    S.g.name = d.name; S.g.draft = r.profile; S.g.orig = JSON.stringify(r.profile);
    S.g.msg = ''; S.g.mode = 'view'; toast(`Saved ${d.name} to ${S.g.data.dir}/${d.name}.json.`);
    await loadGuard(true);
  } catch (e) { S.g.errors = e.errors || [e.message]; S.g.msg = ''; }
  invalidate('guard');
}
async function deleteProfile() {
  if (!S.g.name) { newProfile(); return; }
  if (!S.g.confirmDelete) { S.g.confirmDelete = true; return invalidate('guard'); }
  try { await postJSON(`/api/guard/profiles/${encodeURIComponent(S.g.name)}/delete`); toast(`Deleted ${S.g.name}.`); S.g.name = null; S.g.draft = null; await loadGuard(); }
  catch (e) { S.g.errors = [e.message]; }
  S.g.confirmDelete = false; invalidate('guard');
}

// ---------- what each part opens ----------
const recipeOf = id => S.g.data?.recipes.find(r => r.id === id);
function opensOf(r) {
  return [...(r.read || []), ...(r.write || []).map(w => S.g.data?.vm ? `${w} (its writes stay in the VM)` : `${w} (write)`), ...(r.domains || []), ...(r.ports || []).map(n => `port ${n} on this computer`), ...(r.sockets || [])];
}

// ---------- the editor: a few steps, then a summary ----------
// A new profile: 1. its name, 2. what every project gets, 3. a look at your projects, then Finish.
// A saved profile opens on its summary; Edit goes back through the same steps.
const COMPUTER = [['files', 'Folders'], ['internet', 'Internet'], ['cli', 'Command-line tools']];
const CLAUDE = [['mcp', 'MCP servers'], ['skills', 'Skills'], ['plugins', 'Plugins'], ['tools', 'Built-in tools'], ['hooks', 'Hooks']];
const STEPS = ['Name', 'The computer', 'Claude Code'];
const KINDS = { mcp: ['MCP servers', 'an MCP server'], skills: ['Skills', 'a skill'], plugins: ['Plugins', 'a plugin'] };
const TOOL_GROUP = [[/^(Read|Write|Edit|MultiEdit|NotebookEdit|Glob|Grep|LS)$/, 'Files'], [/^(Bash|PowerShell|Monitor|KillShell|BashOutput)$/, 'Commands'],
  [/^Web/, 'Web'], [/^(Task|Agent|SendMessage|ListAgents|TaskStop|Workflow|TeamCreate)/, 'Helpers and other sessions'],
  [/^(Cron|ScheduleWakeup|RemoteTrigger|PushNotification)/, 'Scheduling and notifications'], [/^(Skill|ToolSearch|LSP|.*Mcp)/, 'Skills, search and MCP plumbing']];
const toolGroup = t => (TOOL_GROUP.find(([re]) => re.test(t)) || [, 'Other'])[1];
const TOOL_ORDER = [...TOOL_GROUP.map(([, g]) => g), 'Other'];
const MCP_STATUS = { 'needs-auth': 'needs sign-in', failed: 'failed to start', pending: 'starting', disabled: 'disabled' };
const gMatch = (...s) => !S.g.q || s.join(' ').toLowerCase().includes(S.g.q.toLowerCase());
// A card, for what needs a sentence; a line, for long lists; a pill, for short names.
const check = (attrs, on, label, sub = '', extra = '') => `<label class="g-check${on ? ' on' : ''}"${extra}><input type="checkbox" ${attrs}${on ? ' checked' : ''}><span class="g-cl">${label}</span>${sub ? `<span class="g-cs">${sub}</span>` : ''}</label>`;
const line = (attrs, on, label, sub = '', title = '', bad = false) => `<label class="g-line${on ? ' on' : ''}"${title ? ` title="${esc(title)}"` : ''}><input type="checkbox" ${attrs}${on ? ' checked' : ''}><span class="g-ln">${label}</span>${sub ? `<span class="g-ls${bad ? ' bad' : ''}">${sub}</span>` : ''}</label>`;
const pill = (attrs, on, label) => `<label class="g-pill${on ? ' on' : ''}"><input type="checkbox" ${attrs}${on ? ' checked' : ''}>${label}</label>`;
// A group of lines, with how many are on and a switch for all of them. A long group shows its first lines until you ask
// for all (a search shows every match); the rest stay on the page, hidden, so "All on / All off" still reaches every line.
const LONG = 24;
function group(title, rows, { note = '', on = null, all = false, cls = 'g-lines', key = title } = {}) {
  if (!rows.length) return '';
  const cut = rows.length > LONG + 6 && !S.g.q && !S.g.open?.has(key);
  const count = on == null ? `<span class="n">${rows.length}</span>` : `<span class="n">${on} of ${rows.length} on</span>`;
  const sw = all ? `<span class="grow"></span><button class="ghost g-all" data-act="g-all" data-on="1">All on</button><button class="ghost g-all" data-act="g-all" data-on="0">All off</button>` : '';
  return `<div class="g-group"><h4>${title}${count}${sw}</h4>${note ? `<p class="g-note">${note}</p>` : ''}<div class="${cls}${cut ? ' g-cut' : ''}">${rows.join('')}</div>${cut ? `<button class="ghost g-more" data-act="g-show" data-key="${esc(key)}">Show all ${rows.length}</button>` : ''}</div>`;
}
const search = () => `<input class="g-search" type="search" data-g="q" value="${esc(S.g.q)}" placeholder="Find by name" autocomplete="off" aria-label="Find in this list">`;
const path_parent = p => p.replace(/\/[^/]+\/?$/, '') || '/';
const gTilde = p => S.g.data?.home && (p === S.g.data.home || p.startsWith(S.g.data.home + '/')) ? '~' + p.slice(S.g.data.home.length) : p;
const projLabel = p => `${base(p)}, in ${gTilde(path_parent(p))}`;
const cmdBox = (c, ok = true) => `<div class="g-cmd"><code>${esc(c)}</code><button class="ghost" data-act="g-copy" data-cmd="${esc(c)}"${ok ? '' : ' disabled'}>Copy</button></div>`;
// Two choices side by side: all, or only the ones you choose.
const choice = (key, value, opts) => `<div class="g-choice" role="radiogroup">${opts.map(([v, t, sub]) => `<label class="g-opt${value === v ? ' on' : ''}"><input type="radio" name="${key}" data-g="${key}" value="${v}"${value === v ? ' checked' : ''}><b>${t}</b><span>${sub}</span></label>`).join('')}</div>`;
const where = dir => dir ? `Only in ${base(dir)}` : 'Everywhere';
const itemName = (kind, x) => kind === 'skills' ? skillKey(x.name) : kind === 'plugins' ? x.name : x.name.replace(/^claude\.ai /, '');

// What each part holds right now, in two or three words.
function gValue(area, d) {
  const c = d.claude, E = S.g.ev?.data;
  const names = (l, f) => l.length ? l.slice(0, 2).map(f).join(', ') + (l.length > 2 ? ` + ${l.length - 2}` : '') : 'None';
  if (area === 'files') { const out = d.keepOut.length + d.secrets.length;
    return (d.folderAccess === 'all' ? 'All folders' : `This project${d.project === 'read' ? ', read only' : ''}${d.folderAccess === 'chosen' && d.folders.length ? ` + ${d.folders.length} more` : d.folderAccess === 'project' ? ' only' : ''}`) + (out ? `, ${out} kept out` : ''); }
  if (area === 'internet') return (d.internetAccess === 'all' ? 'All sites' : d.internet.length ? plural(d.internet.length, 'site') : 'Anthropic only')
    + (d.localAccess === 'all' ? '' : d.localPorts.length ? `, ${d.localPorts.length === 1 ? 'port' : 'ports'} ${d.localPorts.join(', ')}` : ', not this computer');
  // Short names, so two tools read as two: "git, npm", not "git, npm and npx".
  if (area === 'cli') return d.cliAccess === 'all' ? 'All tools' : names([...d.cli.map(id => recipeOf(id)?.name.split(/ \(| and |, /)[0] || id), ...d.commands.filter(c => c.on).map(c => c.name)], x => x);
  if (area === 'mcp') return c.extras === 'all' ? 'All, now and later' : names(c.mcp, m => itemName('mcp', m));
  if (area === 'skills') return !c.builtinSkills ? 'None' : c.extras === 'all' ? 'All, now and later' : c.skills.length ? names(c.skills, k => skillKey(k.name)) : 'Built-in only';
  if (area === 'plugins') return c.extras === 'all' ? 'All, now and later' : names(c.plugins, id => E?.plugins.find(x => x.id === id)?.name || id.split('@')[0]);
  if (area === 'tools') return c.toolsOff.length ? `All but ${c.toolsOff.length}` : 'All';
  if (area === 'hooks') return c.hooks ? 'On' : 'Off';
  return '';
}
const nameProblem = d => !d.name ? 'Give it a name.' : !/^[a-z0-9][a-z0-9-]{0,39}$/.test(d.name) ? 'Start with a letter or a digit, then letters, digits and dashes.'
  : d.name !== S.g.name && S.g.data?.profiles.some(p => p.name === d.name) ? `A profile named ${d.name} already exists.` : '';

function renderGuard() {
  dirty.guard = false;
  if (S.view !== 'guard') return;
  const G = S.g, D = G.data, d = G.draft;
  let html = `<header class="pt-head"><div><h1>Patchguard</h1><p>Choose what an agent may touch, then run it in your terminal. What you don't open stays closed.</p></div></header>`;
  if (G.error) html += `<p class="pt-error">${esc(G.error)}</p>`;
  if (!D) { html += G.loading ? '<p class="pt-wait"><span class="lamp" data-status="working"></span>Reading your profiles…</p>' : ''; return paint(html); }
  if (D.platform !== 'darwin' && D.platform !== 'linux') html += `<p class="pt-error">Patchguard runs on macOS and Linux. This computer runs ${esc(D.platform)}.</p>`;
  if (!D.ready) html += `<div class="g-setup"><b>One-time setup</b><span>The patchguard command needs Anthropic's sandbox runtime. In a terminal:</span><pre class="cmd">cd ${esc(D.cli.replace(/\/cli\.js$/, ''))} &amp;&amp; npm install &amp;&amp; npm link</pre></div>`;
  const editing = G.mode === 'edit' && d;
  html += `<nav class="g-tabs" aria-label="Profiles">${D.profiles.map(p => `<button class="g-tab${p.name === G.name && !(editing && !G.name) ? ' on' : ''}" data-act="g-pick" data-name="${esc(p.name)}"${p.errors.length ? ' title="This profile has problems"' : ''}>${ICON_SHIELD}${esc(p.name)}${p.errors.length ? ' <span class="bad">!</span>' : ''}</button>`).join('')}
    <button class="g-tab g-new${editing && !G.name ? ' on' : ''}" data-act="g-new">+ New profile</button></nav>`;
  if (!d) {
    html += `<div class="g-empty"><h2>No profile yet</h2><p>A profile says what an agent may touch. It takes three steps: a name, what every project gets, and a look at your projects.</p><button class="primary" data-act="g-new">Create a profile</button></div>`;
    return paint(html);
  }
  html += editing ? gWizard(d) : gSummaryPage(d);
  paint(html);
  // After a suggestion: show where it landed.
  const f = G.flash; G.flash = null;
  const el = f && (f.recipe ? $(`#guard [data-g="cli"][value="${CSS.escape(f.recipe)}"]`)?.closest('.g-check')
    : [...document.querySelectorAll(f.domain ? '#guard .g-chip' : '#guard .g-row code')].find(x => x.textContent.startsWith(f.domain || f.folder)));
  if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('g-flash'); }
}
function paint(html) { const el = $('#guard'); if (el._html !== html) { const a = document.activeElement, id = a?.dataset?.g, v = a?.value, at = a?.selectionStart; el.innerHTML = el._html = html;
  // The name's cleanup swaps characters one for one, so the cursor position still holds.
  if (id) { const b = el.querySelector(`[data-g="${id}"]`); if (b && b.tagName === 'INPUT' && b.type !== 'checkbox' && b.type !== 'radio') { b.focus(); const k = Math.min(at ?? b.value.length, b.value.length); b.setSelectionRange(k, k); } } } }

// ---------- a saved profile: what it opens, and how to run it ----------
function gSummaryPage(d) {
  const G = S.g, row = ([k, label]) => `<div class="g-val"><dt>${label}</dt><dd>${k === 'cli' && d.cli.some(id => recipeOf(id)?.warn) ? '<i class="g-dot" title="Opens something risky"></i>' : ''}${esc(gValue(k, d))}</dd></div>`;
  const projects = G.added.map(dir => { const v = G.invs.get(dir), n = v?.data && gCounts(d.claude, v.data, G.ev?.data, dir), x = ([on, all]) => on === all ? `all ${all}` : `${on} of ${all}`;
    return `<li><b>${esc(base(dir))}</b><span class="g-dim">${v?.error ? esc(v.error) : !n ? 'Asking Claude Code…' : `${x(n.tools)} built-in tools, ${x(n.mcp)} MCP servers, ${x(n.skills)} skills`}</span></li>`; }).join('');
  return `<div class="g-sum2"><div class="g-sumhead"><h2>${esc(d.name)}</h2><span class="grow"></span><button class="primary" data-act="g-edit">Edit</button>
      <button class="ghost danger" data-act="g-delete">${G.confirmDelete ? 'Click again to delete' : 'Delete'}</button></div>
    ${G.errors.length ? `<p class="g-errs">${G.errors.map(esc).join(' ')}</p>` : ''}
    <div class="g-sumgrid"><dl class="g-vals"><p class="g-navh">The computer</p>${COMPUTER.map(row).join('')}<p class="g-navh">Claude Code</p>${CLAUDE.map(row).join('')}</dl>
      <div><h3 class="g-h3">Run it</h3><p class="g-dim">In any project: open a terminal in its folder and run:</p>${cmdBox(`patchguard claude --profile ${d.name}`)}
      <p class="g-dim">Any command works the same way: <code>patchguard bash --profile ${esc(d.name)}</code> opens a guarded shell.</p>
      ${projects ? `<h3 class="g-h3">In your projects</h3><ul class="g-plist">${projects}</ul>` : ''}</div></div></div>`;
}

// ---------- the steps ----------
function gWizard(d) {
  const G = S.g, step = G.step || 1, problem = nameProblem(d);
  const steps = `<ol class="g-steps">${STEPS.map((t, k) => { const n = k + 1, can = n === 1 || !problem;
    return `<li><button class="g-stepb${n === step ? ' on' : n < step ? ' done' : ''}" data-act="g-step" data-step="${n}"${can ? '' : ' disabled'}${n === step ? ' aria-current="step"' : ''}><span class="g-stepn">${n}</span>${t}</button></li>`; }).join('')}</ol>`;
  const body = step === 1 ? gStepName(d, problem) : step === 2 ? gStepComputer(d) : gStepClaude(d);
  const next = step < 3 ? `<button class="primary" data-act="g-next"${problem ? ' disabled' : ''}>Continue</button>` : `<button class="primary" data-act="g-save">${G.name ? 'Save' : 'Finish'}</button>`;
  return `<div class="g-wiz">${steps}<div class="g-wbody">${body}</div>
    <div class="g-wfoot">${G.errors.length ? `<span class="g-errs">${G.errors.map(esc).join(' ')}</span>` : `<button class="ghost" data-act="g-cancel">${G.name ? 'Cancel changes' : 'Cancel'}</button>`}<span class="grow"></span>
      ${step > 1 ? '<button class="ghost" data-act="g-back">Back</button>' : ''}${G.name && step < 3 && !problem ? '<button data-act="g-save">Save now</button>' : ''}${next}</div></div>`;
}
function gStepName(d, problem) {
  return `<h2>Name your profile</h2><p class="g-lead">You'll type it in the terminal, so keep it short: lowercase letters, digits and dashes.</p>
    <input class="g-bigname" data-g="name" value="${esc(d.name)}" placeholder="for example docs-only" maxlength="40" spellcheck="false" autocomplete="off" aria-label="Profile name">
    <p class="${problem && d.name ? 'g-ferr' : 'g-dim'}">${problem && d.name ? esc(problem) : `You'll run it with <code>patchguard claude --profile ${esc(d.name || '<name>')}</code>.`}</p>`;
}
// Step 2: the computer. One section open at a time; a closed section shows its value.
function gStepComputer(d) {
  const open = S.g.sec;
  return `<h2>The computer</h2><p class="g-lead">What the agent may touch outside Claude Code: folders, sites and command-line tools.</p>
    <div class="g-acc">${COMPUTER.map(([k, label]) => `<section class="g-sec2${k === open ? ' open' : ''}"><button class="g-sech" data-act="g-sec" data-sec="${k}" aria-expanded="${k === open}">
      <span class="g-an">${label}</span><span class="g-av">${k === 'cli' && d.cli.some(id => recipeOf(id)?.warn) ? '<i class="g-dot" title="Opens something risky"></i>' : ''}${esc(gValue(k, d))}</span><span class="chev" aria-hidden="true"></span></button>
      ${k === open ? `<div class="g-secb">${gSection(k, d)}</div>` : ''}</section>`).join('')}</div>`;
}
function gSection(area, d) {
  const D = S.g.data, c = d.claude, E = S.g.ev?.data;
  const lead = t => `<p class="g-lead">${t}</p>`;
  if (area === 'files') {
    const access = `<select data-g="%K" data-i="%I" aria-label="Access"><option value="read"%R>Read only</option><option value="write"%W>Read and write</option></select>`;
    let h = choice('folders', d.folderAccess, [['all', 'All folders', 'Read any file in your home folder. The agent changes only this project: what it writes anywhere else stays in its VM and is gone when it stops.'],
      ['project', 'Only this project', 'The folder where you run patchguard, and nothing else in your home folder.'],
      ['chosen', 'Only the ones I choose', 'The folder where you run patchguard, and the folders you add. The rest of your home folder stays hidden.']]);
    if (d.folderAccess !== 'all') h += `<div class="g-rows"><div class="g-row"><span class="g-what">This project <span class="g-dim">(where you run patchguard)</span></span><select data-g="project" aria-label="Access to this project"><option value="write"${d.project === 'write' ? ' selected' : ''}>Read and write</option><option value="read"${d.project === 'read' ? ' selected' : ''}>Read only</option></select><span class="g-x"></span></div>`;
    if (d.folderAccess === 'chosen') h += `${d.folders.map((f, i) => `<div class="g-row"><code>${esc(f.path)}</code>${access.replace('%K', 'folder-mode').replace('%I', i).replace('%R', f.write ? '' : ' selected').replace('%W', f.write ? ' selected' : '')}<button class="icon g-x" data-act="g-folder-rm" data-i="${i}" aria-label="Remove ${esc(f.path)}" title="Remove">×</button></div>`).join('')}</div>
      ${S.g.br?.for === 'folder' ? gBrowser() : '<button class="g-addbtn" data-act="g-br-open" data-for="folder">+ Add a folder</button>'}`;
    // Kept out, whatever is open: ready-made groups of secrets, and files or folders you pick.
    const needs = id => d.cli.filter(t => (recipeOf(t)?.read || []).some(r => (D.secrets.find(x => x.id === id)?.paths || []).some(q => r === q || r.startsWith(q + '/')))).map(t => recipeOf(t).name);
    h += `<div class="g-group g-keep"><h4>Keep out<span class="n">${d.secrets.length + d.keepOut.length}</span></h4><p class="g-note">Even inside what's open, the agent can't touch these.</p>
      <div class="g-checks">${D.secrets.map(x => { const n = d.secrets.includes(x.id) && d.cliAccess === 'chosen' ? needs(x.id) : [];
        return check(`data-g="secret" value="${esc(x.id)}"`, d.secrets.includes(x.id), esc(x.name), esc(x.paths.join(', ').replace(/\*\*\//g, ''))
          + (n.length ? `<span class="g-warn">${esc(n.join(', '))} needs these: it won't work.</span>` : '')); }).join('')}</div>
      ${d.keepOut.length ? `<div class="g-rows g-keeprows">${d.keepOut.map((k, i) => `<div class="g-row"><code>${esc(k.path)}</code><select data-g="keep-mode" data-i="${i}" aria-label="How ${esc(k.path)} is kept out"><option value="hide"${k.mode === 'hide' ? ' selected' : ''}>Hidden</option><option value="read"${k.mode === 'read' ? ' selected' : ''}>Read only</option></select><button class="icon g-x" data-act="g-keep-rm" data-i="${i}" aria-label="Remove ${esc(k.path)}" title="Remove">×</button></div>`).join('')}</div>` : ''}
      ${S.g.br?.for === 'keep' ? gBrowser() : '<button class="g-addbtn" data-act="g-br-open" data-for="keep">+ Keep out a file or folder</button>'}
      ${S.g.formErr?.keep ? `<p class="g-ferr" role="alert">${esc(S.g.formErr.keep)}</p>` : ''}</div>`;
    return h;
  }
  if (area === 'internet') {
    let h = choice('internet', d.internetAccess, [['all', 'All sites', 'Any website, like Claude Code out of the box.'],
      ['chosen', 'Only the ones I choose', 'Anthropic, the sites you add, and the sites of the command-line tools you tick.']]);
    if (d.internetAccess === 'chosen') h += (d.internet.length ? `<div class="g-chips">${d.internet.map((s, i) => `<span class="g-chip">${esc(s)}<button class="icon" data-act="g-net-rm" data-i="${i}" aria-label="Remove ${esc(s)}" title="Remove">×</button></span>`).join('')}</div>` : '')
      + `<form class="g-add" data-gform="net"><input name="host" value="${esc(S.g.formVal?.net || '')}" placeholder="Add a site, like docs.example.com or *.example.com" spellcheck="false" autocomplete="off" aria-label="Site to allow"><button>Allow</button></form>
      ${S.g.formErr?.net ? `<p class="g-ferr" role="alert">${esc(S.g.formErr.net)}</p>` : ''}`;
    // Servers on this computer (localhost): a dev server, a local database. Patchbay's own port never opens.
    h += `<div class="g-group g-keep"><h4>This computer</h4><p class="g-note">Servers running on this computer, on localhost. Patchbay always stays closed, so an agent can't change its own profile.</p>
      ${choice('local', d.localAccess, [['all', 'All its servers', 'The agent can reach every server on this computer (a dev server, a local database) at host.patchguard.internal. The servers it starts run in its own VM.'],
        ['chosen', 'Only the ports I choose', 'On each port, the agent reaches what runs on this computer, at localhost. Every other port stays closed.']])}`;
    if (d.localAccess === 'chosen') h += (d.localPorts.length ? `<div class="g-chips">${d.localPorts.map((n, i) => `<span class="g-chip">localhost:${n}<button class="icon" data-act="g-port-rm" data-i="${i}" aria-label="Remove port ${n}" title="Remove">×</button></span>`).join('')}</div>` : '')
      + `<form class="g-add" data-gform="port"><input name="port" inputmode="numeric" value="${esc(S.g.formVal?.port || '')}" placeholder="Add a port, like 3000" autocomplete="off" aria-label="Port to open"><button>Open</button></form>
      ${S.g.formErr?.port ? `<p class="g-ferr" role="alert">${esc(S.g.formErr.port)}</p>` : ''}`;
    return h + '</div>';
  }
  if (area === 'cli') {
    const head = choice('cliaccess', d.cliAccess, [['all', 'All tools', 'Every program of the agent\'s Linux environment can run, with the folders, sites and servers this profile opens. Tick a tool to give it its login and sites.'],
      ['chosen', 'Only the ones I choose', 'A tool in this list runs only when ticked, and gets what it needs. Unticked, it can\'t run at all, not even from a script. Programs that aren\'t in the list always run (bash, ls, grep, perl, awk…): the walls are the folders and sites, not this list.']]);
    if (d.cliAccess === 'all') return head;
    // What Claude Code needs (git, Node) always runs: not in the list.
    const listed = D.recipes.filter(r => !r.always);
    const shown = listed.filter(r => r.installed || S.g.allTools || d.cli.includes(r.id)), hidden = listed.length - shown.length, cats = new Map();
    for (const r of shown) { if (!cats.has(r.category)) cats.set(r.category, []); cats.get(r.category).push(r); }
    return head + [...cats].map(([cat, rs]) => group(esc(cat), rs.map(r => { const on = d.cli.includes(r.id);
        return check(`data-g="cli" value="${esc(r.id)}"`, on, esc(r.name) + (r.installed ? '' : ` <span class="g-dim">${D.vm ? 'not in the VM yet' : 'not on this computer'}</span>`),
          esc(r.what) + (r.warn ? `<span class="g-warn">${esc(r.warn)}</span>` : '') + (on && opensOf(r).length ? `<span class="g-on-note">Opens ${esc(opensOf(r).join(', '))}.${r.note ? ' ' + esc(r.note) : ''}</span>` : '')); }), { cls: 'g-list1' })).join('')
      + (hidden || S.g.allTools ? `<button class="ghost g-more" data-act="g-all-tools">${S.g.allTools ? `Hide the tools that aren't ${D.vm ? 'in the VM' : 'on this computer'}` : `Show ${plural(hidden, 'more tool')}, not ${D.vm ? 'in the VM yet' : 'on this computer'}`}</button>` : '')
      // Your own commands: ticked, they may run; unticked, they can't, like the tools above.
      + `<div class="g-group"><h4>Your commands<span class="n">${d.commands.length}</span></h4>
        ${d.commands.length ? `<div class="g-list1">${d.commands.map((c, i) => `<div class="g-cmdrow">${check(`data-g="command" value="${esc(c.name)}"`, c.on, `<code>${esc(c.name)}</code>`, c.on ? 'May run.' : 'Can\'t run.')}<button class="icon" data-act="g-cmd-rm" data-i="${i}" aria-label="Remove ${esc(c.name)}" title="Remove">×</button></div>`).join('')}</div>` : ''}
        <form class="g-add" data-gform="cmd"><input name="cmd" value="${esc(S.g.formVal?.cmd || '')}" placeholder="Add a command by its name, like make or terraform-docs" spellcheck="false" autocomplete="off" aria-label="Command to add"><button>Add</button></form>
        ${S.g.formErr?.cmd ? `<p class="g-ferr" role="alert">${esc(S.g.formErr.cmd)}</p>` : ''}</div>`;
  }
  return '';
}
// Picking a folder (or a file, to keep it out) by clicking through your home, instead of typing its path.
function gBrowser() {
  const B = S.g.br, D = S.g.data, files = B.for === 'keep';
  const parts = (B.data?.path || B.path).split('/'), crumbs = parts.map((x, i) => `<button class="g-crumb" data-act="g-br-go" data-path="${esc(parts.slice(0, i + 1).join('/'))}">${esc(x === '~' ? 'Home' : x)}</button>`).join('<span class="g-dim">/</span>');
  const quick = [...D.projects.slice(0, 6).map(p => [gTilde(p.path), base(p.path)]), ['~/Desktop', 'Desktop'], ['~/Documents', 'Documents'], ['~/Downloads', 'Downloads']];
  const here = B.data?.path || B.path;
  const list = B.loading && !B.data ? '<p class="g-dim">Reading…</p>' : B.data?.error ? `<p class="pt-error">${esc(B.data.error)}</p>`
    : `<ul class="g-cands g-tree">${B.data.entries.filter(e => !B.q || e.name.toLowerCase().includes(B.q.toLowerCase())).map(e => {
        const full = `${B.data.path}/${e.name}`;
        return `<li>${e.dir ? `<button class="g-entry" data-act="g-br-go" data-path="${esc(full)}"><span class="g-ico">${ICON_FOLDER}</span>${esc(e.name)}</button>` : `<span class="g-entry g-file"><span class="g-ico">${ICON.file}</span>${esc(e.name)}</span>`}
          <button class="ghost g-addone" data-act="g-br-pick" data-path="${esc(full)}">${files ? 'Keep out' : 'Add'}</button></li>`; }).join('') || `<li class="g-dim">${B.q ? 'Nothing matches.' : files ? 'Empty folder.' : 'No folder inside.'}</li>`}</ul>${B.data.more ? `<p class="g-dim">${B.data.more} more: type to find them.</p>` : ''}`;
  return `<div class="g-picker g-browser"><div class="g-pickhead"><nav class="g-crumbs" aria-label="Where you are">${crumbs}</nav><span class="grow"></span>
      <label class="g-hid"><input type="checkbox" data-g="br-hidden"${B.hidden ? ' checked' : ''}> Hidden ones</label><button data-act="g-br-close">Done</button></div>
    <div class="g-quick">${quick.map(([q, label]) => `<button class="g-qbtn" data-act="g-br-go" data-path="${esc(q)}">${esc(label)}</button>`).join('')}</div>
    <input class="g-search" type="search" data-g="brq" value="${esc(B.q || '')}" placeholder="Find in this folder" autocomplete="off" aria-label="Find in this folder">
    ${list}<div class="g-brfoot"><button class="primary" data-act="g-br-pick" data-path="${esc(here)}"${here === '~' ? ' disabled title="Your whole home folder: choose All folders instead"' : ''}>${files ? 'Keep out' : 'Add'} this folder: <code>${esc(here)}</code></button></div></div>`;
}
async function browseTo(where) {
  const B = S.g.br; if (!B) return;
  B.path = where; B.loading = true; B.q = ''; invalidate('guard');
  try { B.data = await getJSON(`/api/guard/browse?path=${encodeURIComponent(where)}${B.for === 'keep' ? '&files=1' : ''}${B.hidden ? '&hidden=1' : ''}`); }
  catch (e) { B.data = { error: e.message }; }
  B.loading = false; invalidate('guard');
}

// Step 3: Claude Code. All of them, or only the ones you choose: then what you chose, and + Add to pick more.
function gStepClaude(d) {
  const c = d.claude, E = S.g.ev?.data;
  const opts = [['chosen', 'Only the ones I choose', 'Anything you don\'t add stays off, including what you install later.'],
    ['all', 'All of them', 'Every MCP server, skill and plugin Claude Code has, now and later, your claude.ai connectors included.']];
  let h = `<h2>Claude Code</h2><p class="g-lead">Which MCP servers, skills and plugins the agent gets.</p>${choice('extras', c.extras, opts)}`;
  if (c.extras === 'chosen') h += !E ? (S.g.ev?.error ? `<p class="pt-error">${esc(S.g.ev.error)} <button class="ghost" data-act="g-again">Try again</button></p>`
    : '<p class="pt-wait"><span class="lamp" data-status="working"></span>Asking Claude Code what it has…</p>') : Object.keys(KINDS).map(k => gChosen(k, c, E)).join('');
  // Built-in tools, built-in skills and hooks: Claude Code itself, folded away.
  const more = S.g.moreOpen;
  h += `<button class="g-moreb" data-act="g-more" aria-expanded="${!!more}"><span class="chev" aria-hidden="true"></span>More: built-in tools, built-in skills, hooks</button>`;
  if (more) {
    const tg = new Map();
    for (const t of E?.tools || []) { const g = toolGroup(t); if (!tg.has(g)) tg.set(g, []); tg.get(g).push(t); }
    h += `<div class="g-morebody"><h3 class="g-h3">Built-in tools</h3><p class="g-dim">The tools Claude Code ships with. Click one to turn it off.</p>
      ${E ? `<div class="g-tlines">${[...tg].sort(([a], [b]) => TOOL_ORDER.indexOf(a) - TOOL_ORDER.indexOf(b)).map(([g, ts]) => `<div class="g-tline"><span class="g-tl">${esc(g)}</span><div class="g-pills">${ts.map(t => pill(`data-g="tool" value="${esc(t)}"`, !c.toolsOff.includes(t), esc(t))).join('')}</div></div>`).join('')}</div>` : ''}
      <h3 class="g-h3">Built-in skills and hooks</h3>
      ${check('data-g="builtin-skills"', c.builtinSkills, 'Skills and slash commands built into Claude Code', 'Turned off, Claude Code starts without any skill, the ones you chose included.')}
      ${check('data-g="hooks"', c.hooks, 'Run your hooks', 'They run commands at set moments, with only what this profile opens. A hook written for Node from nvm also needs that command-line tool.')}</div>`;
  }
  return h;
}
// What you chose of one kind, each with where it applies, then + Add.
function gChosen(kind, c, E) {
  const [title, one] = KINDS[kind];
  const rows = kind === 'plugins'
    ? c.plugins.map((id, i) => { const x = E.plugins.find(y => y.id === id);
        return `<li><span class="g-in">${esc(x?.name || id.split('@')[0])}</span><span class="g-dim">${esc(x ? brings(x, E) : id.split('@')[1] || '')}</span><button class="icon" data-act="g-rm-item" data-kind="plugins" data-i="${i}" aria-label="Remove" title="Remove">×</button></li>`; })
    : c[kind].map((m, i) => { const need = kind === 'mcp' && missingNeeds(m, E, S.g.draft);
        return `<li><span class="g-in">${esc(itemName(kind, m))}</span><span class="g-dim">${esc(where(m.dir))}</span><button class="icon" data-act="g-rm-item" data-kind="${kind}" data-i="${i}" aria-label="Remove" title="Remove">×</button></li>${need ? `<li class="g-need">${need}</li>` : ''}`; });
  const none = { mcp: 'None: Claude Code starts without MCP servers.', skills: 'None: only the skills built into Claude Code.', plugins: 'None.' }[kind];
  return `<section class="g-chosen"><h3 class="g-h3">${title}<span class="n">${c[kind].length}</span></h3>${rows.length ? `<ul class="g-items">${rows.join('')}</ul>` : `<p class="g-dim">${none}</p>`}
    ${S.g.picker === kind ? gPicker(kind, c, E) : `<button class="g-addbtn" data-act="g-pick-open" data-kind="${kind}">+ Add ${one}</button>`}</section>`;
}
// What a plugin brings, and what an MCP server needs that the profile doesn't open yet.
const ownerOf = n => (/^plugin:([^:]+)/.exec(n || '') || [])[1];
// A server is a plugin's only when Claude Code says so: a project's .mcp.json can name one "plugin:…" too.
const mcpOwner = m => m.source === 'plugin' ? ownerOf(m.name) : undefined;
function brings(p, E) {
  const sk = E.skills.filter(k => ownerOf(k.source) === p.name).length, mc = E.mcp.filter(m => mcpOwner(m) === p.name).length;
  return [sk && plural(sk, 'skill'), mc && plural(mc, 'MCP server')].filter(Boolean).join(', ') || p.id.split('@')[1] || '';
}
function missingNeeds(m, E, d) {
  const x = [E, ...[...S.g.invs.values()].map(v => v.data)].filter(Boolean).flatMap(l => l.mcp).find(y => y.name === m.name);
  const miss = (Array.isArray(x?.needs) ? x.needs : []).filter(id => !d.cli.includes(id));
  return miss.length ? `Runs with ${esc(x.runs)}: it needs ${miss.map(id => `<b>${esc((recipeOf(id)?.name || id).split(/ and |, /)[0])}</b>`).join(' and ')}, under The computer. <button class="ghost g-inline" data-act="g-need" data-ids="${esc(miss.join(','))}">Add ${miss.length > 1 ? 'them' : 'it'}</button>` : '';
}
// Everything you could add of one kind: what Claude Code has everywhere, then what each project you looked at adds of its own.
// A plugin's skills and servers aren't here: they come with their plugin.
function gCandidates(kind, E) {
  const own = x => kind === 'skills' ? ownerOf(x.source) : kind === 'mcp' ? mcpOwner(x) : null;
  const groups = [['Everywhere', (kind === 'skills' ? E.skills.filter(x => x.source !== 'builtin') : E[kind]).filter(x => !own(x)).map(x => ({ ...x, dir: '' }))]];
  if (kind !== 'plugins') for (const dir of S.g.added) { const I = S.g.invs.get(dir)?.data; groups.push([`Only in ${base(dir)}`, I ? gOnlyHere(E, I)[kind].map(x => ({ ...x, dir })) : null]); }
  return groups;
}
function gPicker(kind, c, E) {
  const q = (S.g.pq || '').toLowerCase(), match = x => !q || [x.name, x.description, x.source, x.id].join(' ').toLowerCase().includes(q);
  const chosen = x => kind === 'plugins' ? c.plugins.includes(x.id) : kind === 'mcp' ? c.mcp.some(m => m.name === x.name && m.dir === x.dir) : c.skills.some(k => k.paths.some(p => x.paths.includes(p)));
  const sub = x => kind === 'mcp' ? MCP_STATUS[x.status] || { 'claude.ai': 'claude.ai connector', plugin: 'from a plugin', yours: 'yours' }[x.source]
    : kind === 'skills' ? (x.source === 'claude.ai' ? 'synced from claude.ai' : x.description) : brings(x, E);
  const row = x => `<li><span class="g-in" title="${esc(x.description || x.name)}">${esc(itemName(kind, x))}</span><span class="g-dim">${esc(cut(sub(x) || '', 64))}</span>
    <button class="ghost g-addone" data-act="g-add-item" data-kind="${kind}" data-name="${esc(kind === 'plugins' ? x.id : x.name)}" data-dir="${esc(x.dir)}">Add</button></li>`;
  const body = gCandidates(kind, E).map(([t, xs]) => {
    if (!xs) return `<p class="g-dim">${esc(t)}: asking Claude Code…</p>`;
    const ys = xs.filter(x => !chosen(x) && match(x)), cap = q ? 200 : 30;
    return ys.length ? `<h4>${esc(t)}<span class="n">${ys.length}</span></h4><ul class="g-cands">${ys.slice(0, cap).map(row).join('')}</ul>${ys.length > cap ? `<p class="g-dim">${ys.length - cap} more: type to find them.</p>` : ''}` : '';
  }).join('') || `<p class="g-dim">${q ? 'Nothing matches.' : 'Nothing left to add.'}</p>`;
  const more = S.g.data.projects.filter(p => !S.g.added.includes(p.path));
  return `<div class="g-picker"><div class="g-pickhead"><input class="g-search" type="search" data-g="pq" value="${esc(S.g.pq || '')}" placeholder="Find ${one(kind)}" autocomplete="off" aria-label="Find ${one(kind)}"><span class="grow"></span><button data-act="g-pick-close">Done</button></div>
    ${kind !== 'plugins' ? `<p class="g-dim g-pnote">${kind === 'mcp' ? 'MCP servers' : 'Skills'} from plugins come with their plugin: add it under Plugins.</p>` : ''}${body}${kind !== 'plugins' && more.length ? `<label class="g-pickproj">Also a project's own ${kind === 'mcp' ? 'servers' : 'skills'}:<select data-g="addproj"><option value="">Pick a project</option>${more.map(p => `<option value="${esc(p.path)}">${esc(projLabel(p.path))}</option>`).join('')}</select></label>` : ''}</div>`;
}
const one = kind => KINDS[kind][1];

// ---------- shared with the tests (no page state in here) ----------
// What a project's list holds that the "everywhere" list doesn't: its own MCP servers and skills.
function gOnlyHere(ev, inv) {
  const mcp = new Set(ev.mcp.map(m => m.name)), skills = new Set(ev.skills.map(s => s.name));
  return { mcp: inv.mcp.filter(m => !mcp.has(m.name)), skills: inv.skills.filter(s => !skills.has(s.name)) };
}
// What the agent gets in a project, from that project's own list (inv): [on, of all] for each kind. ev is the "everywhere"
// list, to tell what the project adds itself; dir is its folder. A plugin that isn't on takes its skills and servers with it.
function gCounts(c, inv, ev, dir) {
  const only = ev ? gOnlyHere(ev, inv) : { mcp: [], skills: [] }, ownMcp = new Set(only.mcp.map(m => m.name));
  const all = c.extras === 'all', pluginOn = name => all || inv.plugins.some(p => p.name === name && c.plugins.includes(p.id));
  const owner = n => (/^plugin:([^:]+)/.exec(n) || [])[1];
  const mcp = inv.mcp.filter(s => mcpOwner(s) ? pluginOn(mcpOwner(s)) : all || c.mcp.some(m => m.name === s.name && (ownMcp.has(s.name) ? m.dir === dir : m.dir === ''))).length;
  const skills = !c.builtinSkills ? 0 : inv.skills.filter(k => k.source === 'builtin' || (owner(k.source) ? pluginOn(owner(k.source)) : all || c.skills.some(x => x.paths.some(q => k.paths?.includes(q))))).length;
  return { tools: [inv.tools.filter(t => !c.toolsOff.includes(t)).length, inv.tools.length], mcp: [mcp, inv.mcp.length], skills: [skills, inv.skills.length],
    plugins: [inv.plugins.filter(p => pluginOn(p.name)).length, inv.plugins.length] };
}
// The command to paste: into the project, then the agent inside the profile.
function gRunCmd(dir, name, home) {
  const short = home && (dir === home || dir.startsWith(home + '/')) ? '~' + dir.slice(home.length) : dir;
  const where = /^[\w~./-]+$/.test(short) ? short : `'${dir.replace(/'/g, `'\\''`)}'`;
  return `cd ${where} && patchguard claude --profile ${name || '<name>'}`;
}

// ---------- editing ----------
function gEdit(fn) { if (!S.g.draft) return; fn(S.g.draft, S.g.draft.claude); S.g.msg = ''; S.g.confirmDelete = false; S.g.formErr = {}; invalidate('guard'); }
function guardInput(e) {
  const t = e.target, k = t.dataset.g;
  if (k === 'name') gEdit(d => { d.name = t.value.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 40); });
  else if (k === 'q') { S.g.q = t.value; invalidate('guard'); }
  else if (k === 'pq') { S.g.pq = t.value; invalidate('guard'); }
  else if (k === 'brq') { S.g.br.q = t.value; invalidate('guard'); }
}
// One tick, applied to the draft. Shared by single ticks and by "All on / All off".
function applyCheck(k, v, on) {
  const d = S.g.draft, c = d.claude;
  const toggle = (list, x, off) => { const i = list.indexOf(x); if (off && i < 0) list.push(x); if (!off && i >= 0) list.splice(i, 1); };
  if (k === 'cli') toggle(d.cli, v, on);
  else if (k === 'tool') toggle(c.toolsOff, v, !on);
  else if (k === 'hooks') c.hooks = on;
  else if (k === 'builtin-skills') c.builtinSkills = on;
  else if (k === 'command') { const x = d.commands.find(y => y.name === v); if (x) x.on = on; }
  else if (k === 'secret') toggle(d.secrets, v, on);
}
// + Add: the item as listed where you found it. A plugin's server or skill needs its plugin, which comes along.
function addItem(kind, name, dir) {
  const c = S.g.draft.claude, E = S.g.ev?.data;
  if (!E) return;
  if (kind === 'plugins') { if (!c.plugins.includes(name)) c.plugins.push(name); return; }
  const list = dir ? gOnlyHere(E, S.g.invs.get(dir)?.data || { mcp: [], skills: [] })[kind] : kind === 'mcp' ? E.mcp : E.skills, x = list.find(y => y.name === name);
  if (!x) return;
  if (kind === 'mcp') c.mcp.push({ name, dir });
  else c.skills.push({ name, dir, paths: x.paths });
}
function guardChange(e) {
  const t = e.target, k = t.dataset.g, v = t.value;
  if (k === 'br-hidden') { S.g.br.hidden = t.checked; return browseTo(S.g.br.data?.path || S.g.br.path); }
  if (t.type === 'checkbox') return gEdit(() => applyCheck(k, v, t.checked));
  if (k === 'keep-mode') return gEdit(d => { d.keepOut[+t.dataset.i].mode = v; });
  if (k === 'project') gEdit(d => { d.project = v; });
  else if (k === 'folder-mode') gEdit(d => { d.folders[+t.dataset.i].write = v === 'write'; });
  else if (k === 'extras') gEdit((d, c) => { c.extras = v; });
  else if (k === 'folders') gEdit(d => { d.folderAccess = v; });
  else if (k === 'internet') gEdit(d => { d.internetAccess = v; });
  else if (k === 'cliaccess') gEdit(d => { d.cliAccess = v; });
  else if (k === 'local') gEdit(d => { d.localAccess = v; });
  else if (k === 'addproj' && v) followProject(v, true);
}
function guardSubmit(e) {
  e.preventDefault();
  const f = e.target, kind = f.dataset.gform;
  // The same rules the server applies on save, checked here so a mistake shows next to the field.
  S.g.formErr = {}; S.g.formVal = {};
  // A refused entry stays in its field, to be corrected.
  const refuse = (why, value) => { S.g.formErr[kind] = why; S.g.formVal[kind] = value; invalidate('guard'); requestAnimationFrame(() => $(`#guard [data-gform="${kind}"] input`)?.focus()); };
  if (kind === 'folder') {
    const p = f.path.value.trim().replace(/\/+$/, ''), write = f.mode.value === 'write'; if (!p) return;
    const why = !/^(~\/|\/)/.test(p) || p.split('/').includes('..') ? 'Write the folder from / or from ~/, like ~/datasets.'
      : /^(~|\/|\/Users|\/home|\/Users\/[^/]+|\/home\/[^/]+)$/.test(p) ? 'That opens too much: pick a folder inside it.'
      : write && /^~\/\.(claude|claude\.json|patchguard)(\/|$)/.test(p) ? 'That folder holds Claude Code\'s or Patchguard\'s settings, so it can only be read.' : '';
    if (why) return refuse(why, f.path.value);
    gEdit(d => { if (!d.folders.some(x => x.path === p)) d.folders.push({ path: p, write }); });
  } else if (kind === 'cmd') {
    const n = f.cmd.value.trim(); if (!n) return;
    const tool = S.g.data.recipes.find(r => r.bins.includes(n));
    const why = !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(n) ? 'Type the command\'s name only, like make: no folder, no spaces.'
      : tool ? `${n} is already in the list, as ${tool.name}: tick it there.` : S.g.draft.commands.some(c => c.name === n) ? `${n} is already in your commands.` : '';
    if (why) return refuse(why, f.cmd.value);
    gEdit(d => d.commands.push({ name: n, on: true }));
  } else if (kind === 'port') {
    const raw = f.port.value.trim().replace(/^(https?:\/\/)?(localhost|127\.0\.0\.1):/, ''), n = Number(raw); if (!raw) return;
    const why = !/^\d+$/.test(raw) || n < 1 || n > 65535 ? 'Type a port number from 1 to 65535, like 3000.'
      : S.g.data.patchbayPorts.includes(n) ? `${n} is Patchbay's port: it stays closed to agents.` : '';
    if (why) return refuse(why, f.port.value);
    gEdit(d => { if (!d.localPorts.includes(n)) d.localPorts.push(n); });
  } else if (kind === 'net') {
    const h = f.host.value.trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/\/.*$/, ''); if (!h) return;
    const why = /^(localhost|127\.|\[?::1|0\.0\.0\.0)|\.localhost(:|$)/.test(h) ? 'Servers on this computer go under This computer, below: open their port there.'
      : /^\d+\.\d+\.\d+\.\d+(:\d+)?$/.test(h) ? 'Use the site\'s name, not its address.'
      : !/^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d{1,5})?$/.test(h) ? 'That isn\'t a site name, like docs.example.com or *.example.com.' : '';
    if (why) return refuse(why, f.host.value);
    gEdit(d => { if (!d.internet.includes(h)) d.internet.push(h); });
  }
  requestAnimationFrame(() => $(`#guard [data-gform="${kind}"] input`)?.focus());
}
function guardAct(act, t) {
  if (act === 'g-pick') {
    if (gDirty() && !confirm('Leave this profile without saving your changes?')) return;
    pickProfile(t.closest('[data-name]').dataset.name);
  } else if (act === 'g-new') { if (gDirty() && !confirm('Leave this profile without saving your changes?')) return; newProfile(); }
  else if (act === 'g-open') showGuard();
  else if (act === 'g-save') saveProfile();
  else if (act === 'g-edit') { S.g.mode = 'edit'; S.g.step = 2; S.g.errors = []; S.g.confirmDelete = false; invalidate('guard'); }
  else if (act === 'g-step' || act === 'g-next' || act === 'g-back') { S.g.step = act === 'g-step' ? +t.closest('[data-step]').dataset.step : S.g.step + (act === 'g-next' ? 1 : -1); S.g.q = ''; S.g.errors = []; invalidate('guard'); $('#guard').scrollTop = 0; }
  else if (act === 'g-sec') { const k = t.closest('[data-sec]').dataset.sec; S.g.sec = S.g.sec === k ? null : k; S.g.q = ''; invalidate('guard'); requestAnimationFrame(() => $(`#guard [data-sec="${k}"]`)?.scrollIntoView({ block: 'nearest' })); }
  // Cancel: a new profile is dropped; a saved one goes back to what was saved.
  else if (act === 'g-cancel') { if (gDirty() && !confirm('Drop your changes?')) return true; if (S.g.name) pickProfile(S.g.name); else { S.g.draft = null; S.g.mode = 'view'; loadGuard(); } }
  else if (act === 'g-delete') deleteProfile();
  else if (act === 'g-all') { const on = t.dataset.on === '1', boxes = t.closest('.g-group').querySelectorAll('input[type="checkbox"]:not(:disabled)'); gEdit(() => boxes.forEach(b => applyCheck(b.dataset.g, b.value, on))); }
  else if (act === 'g-pick-open') { S.g.picker = t.closest('[data-kind]').dataset.kind; S.g.pq = ''; invalidate('guard'); requestAnimationFrame(() => $('#guard [data-g="pq"]')?.focus()); }
  else if (act === 'g-pick-close') { S.g.picker = null; S.g.pq = ''; invalidate('guard'); }
  else if (act === 'g-add-item') { const b = t.closest('[data-kind]'); gEdit(() => addItem(b.dataset.kind, b.dataset.name, b.dataset.dir)); }
  else if (act === 'g-rm-item') { const b = t.closest('[data-kind]'); gEdit((d, c) => c[b.dataset.kind].splice(+b.dataset.i, 1)); }
  else if (act === 'g-more') { S.g.moreOpen = !S.g.moreOpen; invalidate('guard'); }
  else if (act === 'g-need') gEdit(d => t.dataset.ids.split(',').forEach(id => { if (!d.cli.includes(id)) d.cli.push(id); }));
  else if (act === 'g-all-tools') { S.g.allTools = !S.g.allTools; invalidate('guard'); }
  else if (act === 'g-folder-rm') gEdit(d => d.folders.splice(+t.dataset.i, 1));
  else if (act === 'g-net-rm') gEdit(d => d.internet.splice(+t.dataset.i, 1));
  else if (act === 'g-port-rm') gEdit(d => d.localPorts.splice(+t.dataset.i, 1));
  else if (act === 'g-cmd-rm') gEdit(d => d.commands.splice(+t.dataset.i, 1));
  else if (act === 'g-keep-rm') gEdit(d => d.keepOut.splice(+t.dataset.i, 1));
  else if (act === 'g-br-open') { S.g.br = { for: t.closest('[data-for]').dataset.for, path: '~', hidden: false }; browseTo('~'); }
  else if (act === 'g-br-go') browseTo(t.closest('[data-path]').dataset.path);
  else if (act === 'g-br-close') { S.g.br = null; invalidate('guard'); }
  else if (act === 'g-br-pick') {
    // Same checks as the server makes on save, so a refusal shows right here.
    const q = t.closest('[data-path]').dataset.path, keep = S.g.br.for === 'keep';
    if (keep && /^~\/(\.claude|\.claude\.json|\.local\/(share|state)\/claude|Library\/Keychains)(\/|$)/.test(q)) { S.g.formErr = { keep: `${q} can't be kept out: Claude Code needs it to start.` }; return invalidate('guard'); }
    gEdit(d => { if (keep) { if (!d.keepOut.some(x => x.path === q)) d.keepOut.push({ path: q, mode: 'hide' }); } else if (!d.folders.some(x => x.path === q)) d.folders.push({ path: q, write: false }); });
    toast(keep ? `${q} is kept out: hidden. You can make it read only instead.` : `Added ${q}, read only. You can make it writable.`);
  }
  else if (act === 'g-again') { loadEverywhere(true); S.g.added.forEach(p => loadProject(p, true)); }
  else if (act === 'g-show') { (S.g.open ||= new Set()).add(t.dataset.key); invalidate('guard'); }
  else if (act === 'g-proj-rm') followProject(t.closest('[data-dir]').dataset.dir, false);
  else if (act === 'g-copy') navigator.clipboard.writeText(t.dataset.cmd).then(() => toast('Copied. Run it from the project\'s folder.'), () => toast('Your browser blocked the clipboard.'));
  else if (act === 'g-blocks') { S.node = S.node === 'guard' ? null : 'guard'; invalidate('canvas', 'panel'); }
  else if (act === 'g-suggest') suggest(t.closest('[data-sug]'));
  else return false;
  return true;
}

// ---------- a guarded session: what it got blocked from ----------
async function loadBlocks(id) {
  const a = S.agents.get(id);
  S.gb = { id, loading: true, data: S.gb?.id === id ? S.gb.data : null, n: a?.guard?.blocked };
  invalidate('panel');
  try { const r = await getJSON(`/api/guard/blocks/${encodeURIComponent(id)}`); if (S.gb?.id === id) S.gb = { id, data: r, n: a?.guard?.blocked }; }
  catch (e) { if (S.gb?.id === id) S.gb = { id, error: e.message, n: a?.guard?.blocked }; } // n: no retry until the count changes
  invalidate('panel');
}
const KIND = { read: 'Read', write: 'Write', internet: 'Reach' };
function guardInfo() {
  const a = S.agents.get(S.sel), g = a?.guard;
  if (!g) return null;
  if (!S.g.data && !S.g.loading) loadGuard(true); // the profiles, to offer adding what got blocked
  if (S.gb?.id !== a.id || (!S.gb.loading && S.gb.n !== g.blocked)) loadBlocks(a.id);
  const B = S.gb?.data, profiles = g.profiles.join(', ');
  let body = `<p class="help">This session ran inside the Patchguard profile <b>${esc(profiles)}</b>. Below is everything it was refused, apart from Claude Code's own housekeeping. Blocks count for the whole session: macOS doesn't say which helper tried. When many come at once, macOS can skip a few reports, so this list may miss some.</p>`;
  if (S.gb?.error) body += `<p class="pt-error">${esc(S.gb.error)}</p>`;
  if (!B) return { title: 'Patchguard', body: body + '<p class="help">Reading…</p>' };
  const known = new Set((S.g.data?.profiles || []).map(p => p.name)), target = g.profile;
  if (!B.groups.length) body += `<p class="g-calm">Nothing was blocked${g.live ? ' so far' : ''}. The agent stayed within what ${esc(profiles)} opens.</p>`;
  // What would open each refusal, once each: several refusals often call for the same change.
  const sugs = new Map();
  for (const b of B.groups) if (b.suggest) { const k = JSON.stringify(b.suggest); sugs.set(k, (sugs.get(k) || 0) + 1); }
  const sugText = s => s.recipe ? `Tick ${S.g.data?.recipes.find(r => r.id === s.recipe)?.name || s.recipe}` : s.domain ? `Allow ${s.domain}` : `Add ${s.folder}${s.write ? ', writable' : ''}`;
  if (sugs.size && known.has(target)) body += `<h3>To open what was refused</h3><p class="help">Each one goes into ${esc(target)} as a change you review in Patchguard, then save.</p>
    <div class="g-sugs">${[...sugs].map(([k, n]) => `<button class="g-sug" data-act="g-suggest" data-sug="${esc(k)}" data-profile="${esc(target)}">${esc(sugText(JSON.parse(k)))}${n > 1 ? `<span class="g-dim">${n} refusals</span>` : ''}</button>`).join('')}</div>`;
  else if (sugs.size && S.g.data) body += `<p class="help">The profile ${esc(target)} is no longer saved, so Patchbay can't offer to change it.</p>`;
  if (B.groups.length) body += `<h3>Refused</h3><ul class="g-blocks">${B.groups.map(b => `<li><span class="g-k" data-kind="${esc(b.kind)}">${KIND[b.kind] || esc(b.kind)}</span><span class="g-bt"><code>${esc(b.target)}</code><span class="g-dim">${b.count > 1 ? `${b.count} times` : 'once'}${b.procs.length ? `, by ${esc(b.procs.join(', '))}` : ''}, ${clock(b.first)}</span></span></li>`).join('')}</ul>`;
  if (B.hidden) body += `<p class="help">${plural(B.hidden, 'more block')} came from Claude Code's own housekeeping (plugin caches, settings it refreshes) and from the system. They are kept out on purpose.</p>`;
  return { title: `Patchguard: ${profiles}`, body };
}
// A suggestion goes into the profile as an unsaved change: you review it in Patchguard, then save.
async function suggest(el) {
  const s = JSON.parse(el.dataset.sug), name = el.dataset.profile;
  if (!S.g.data) await loadGuard(true);
  if (gDirty() && S.g.name !== name && !confirm('Leave the profile you are editing without saving it?')) return;
  showGuard();
  if (S.g.name !== name || !S.g.draft) pickProfile(name);
  gEdit(d => {
    if (s.recipe && !d.cli.includes(s.recipe)) d.cli.push(s.recipe);
    if (s.domain && !d.internet.includes(s.domain)) d.internet.push(s.domain);
    if (s.folder && !d.folders.some(f => f.path === s.folder)) d.folders.push({ path: s.folder, write: !!s.write });
  });
  S.g.msg = ''; S.g.flash = s; S.g.mode = 'edit'; S.g.step = 2; S.g.sec = s.recipe ? 'cli' : s.domain ? 'internet' : 'files';
  toast('Added to the profile, not saved yet. Review it, then save.');
}

if (typeof module !== 'undefined') module.exports = { gOnlyHere, gCounts, gRunCmd };
