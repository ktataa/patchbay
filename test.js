// Self-check for transcript parsing and patterns. Run: npm test
'use strict';
const assert = require('assert');
// Claude Code's list of running sessions is read from a temp folder (set before server.js reads its config).
const regHome = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'pb-reg-'));
process.env.CLAUDE_CONFIG_DIR = regHome;
const usage = require('./usage');
{ // CPU and RAM: a session counts its own processes and the commands that ended, not a session started inside it
  const read = s => usage.parse(s.replace(/^\d.*\d$/gm, '$& 1 Mon Dec 28 10:00:00 2026'), 1);
  const p1 = read('10 1 100 5000 0 1024000\n11 10 110 1000 0 512000\n12 11 120 300 0 0\n20 11 200 9000 0 716800\n21 20 210 700 0 0\n30 1 300 -\nnoise');
  assert.deepEqual(p1.get(10), { ppid: 1, start: '100', own: 5000, kids: 0, kb: 1000, times: 1, date: 'Mon Dec 28 10:00:00 2026' });
  const roots = new Map([[10, 'c:a'], [20, 'c:b'], [99, 'c:gone']]);
  // 12 ended after 50 ms more, and 11 also ran a 400 ms command never seen; 21 ended in the other session; 13 is new
  const p2 = read('10 1 100 5100 0 1024000\n11 10 110 1000 750 512000\n13 11 130 25 0 102400\n20 11 200 9000 710 716800');
  assert.deepEqual([...usage.measure(p1, p2, roots)], [['c:a', { cpu: 575, kb: 1600, n: 3 }], ['c:b', { cpu: 10, kb: 700, n: 1 }]]);
  // one session, two processes
  assert.deepEqual([...usage.measure(p1, p2, new Map([[10, 'c:a'], [20, 'c:a']]))], [['c:a', { cpu: 585, kb: 2300, n: 4 }]]);
  // the inner session ends: its hours of CPU are not the outer one's
  const p3 = read('10 1 100 5100 0 0\n11 10 110 1000 10470 0\n13 11 130 25 0 0');
  assert.equal(usage.measure(p2, p3, new Map([[10, 'c:a']])).get('c:a').cpu, 10);
  // over but not collected yet, then a number used again by another process
  assert.equal(usage.measure(p2, read('10 1 100 5100 0 0\n11 10 110 1000 750 0\n13 11 -\n20 11 200 9000 710 0'), roots).get('c:a').cpu, 0);
  assert.equal(usage.measure(read('10 1 100 5000 0 0'), read('10 1 999 40 0 0'), new Map([[10, 'c:a']])).get('c:a').cpu, 40);
  const only = new Map([[10, 'c:a']]), cpu = (...reads) => { const [a, ...rest] = reads.map(read); let q = a; usage.measure(a, a, only); return rest.map(c => { const u = usage.measure(q, c, only).get('c:a').cpu; q = c; return u; }); };
  // a tree killed at once: 12's 60 s went to no one, and are not taken off the session
  assert.deepEqual(cpu('10 1 100 0 0 0\n11 10 110 5 0 0\n12 11 120 60000 0 0', '10 1 100 100 6 0', '10 1 100 300 6 0'), [100, 200]);
  // 11 ends and leaves 12 to launchd (1): still the session's, and so is what 12 starts
  assert.deepEqual(cpu('10 1 100 0 0 0\n11 10 110 5 0 0\n12 11 120 1000 0 0', '10 1 100 0 5 0\n12 1 120 3000 0 0', '10 1 100 0 5 0\n12 1 120 4000 0 0\n13 12 130 50 0 0'), [2000, 1050]);
  // 11 is over when read, its parent's count already has it: put off to the next reading, counted once
  assert.deepEqual(cpu('10 1 100 0 0 0\n11 10 110 1000 0 0', '10 1 100 0 1200 0\n11 10 -', '10 1 100 0 1200 0'), [0, 200]);
  // that part is marked late, so that it is saved even when the session is idle by then; a command never collected isn't late each time
  const late = (...reads) => { const [a, ...rest] = reads.map(read); let q = a; usage.measure(a, a, only); return rest.map(c => { const u = usage.measure(q, c, only).get('c:a'); q = c; return !!u.late; }); };
  assert.deepEqual(late('10 1 100 0 0 0\n11 10 110 1000 0 0', '10 1 100 0 1200 0\n11 10 -', '10 1 100 0 1200 0', '10 1 100 0 1200 0'), [false, true, false]);
  assert.deepEqual(late('10 1 100 0 0 0\n11 10 110 1000 0 0', '10 1 100 0 0 0\n11 10 -', '10 1 100 0 0 0\n11 10 -', '10 1 100 0 1200 0'), [false, false, true]);
  // over and never collected: the session's other commands still count
  assert.deepEqual(cpu('10 1 100 0 0 0\n11 10 110 1000 0 0', '10 1 100 0 0 0\n11 10 -', '10 1 100 0 70 0\n11 10 -', '10 1 100 0 90 0\n11 10 -'), [0, 70, 20]);
  // another user's program (sudo) ends after minutes nobody could read: not shown as one burst
  assert.deepEqual(cpu('10 1 100 0 0 0\n11 10 x', '10 1 100 10 600000 0', '10 1 100 20 600050 0'), [10, 60]);
  // a parent that ignores SIGCHLD: macOS counts its 1.1 s child twice
  const twice = s => usage.parse(s, 1);
  assert.equal(usage.measure(twice('10 1 100 0 0 0 2 d\n11 10 110 1000 0 0 1 d'), twice('10 1 100 0 2200 0 2 d'), only).get('c:a').cpu, 100);
}
const { parseClaude, parseCodex, ensureAgent, agents, readRegistry, pickFolder, report, serverLabel, readNew, runTimes } = require('./server');

// Claude transcript: prompt -> tool call -> result -> final answer
const a = ensureAgent('c:s1', { sid: 's1' });
const ts = '2026-12-17T10:00:00.000Z';
parseClaude(a, { type: 'user', timestamp: ts, cwd: '/tmp/p', entrypoint: 'cli', message: { role: 'user', content: 'Fix the tests' } });
assert.equal(a.status, 'working');
assert.equal(a.title, 'Fix the tests');
assert.equal(a.cwd, '/tmp/p');
assert.equal(a.origin, 'cli');
parseClaude(a, { type: 'assistant', timestamp: ts, message: { id: 'm1', model: 'claude-opus-5-5', stop_reason: 'tool_use', usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 5 },
  content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] } });
assert.equal(a.activity, 'Bash: npm test');
assert.equal(a.tools, 1);
assert.equal(a.ctx, 100);
parseClaude(a, { type: 'assistant', timestamp: ts, message: { id: 'm1', usage: { output_tokens: 8 }, content: [] } });
assert.equal(a.out, 8, 'output tokens of one message are not double counted');
parseClaude(a, { type: 'user', timestamp: ts, message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok', is_error: false }] } });
parseClaude(a, { type: 'assistant', timestamp: ts, message: { id: 'm2', stop_reason: 'end_turn', content: [{ type: 'text', text: 'All green.' }] } });
assert.equal(a.status, 'idle');
assert.equal(a.lastText, 'All green.');
assert.deepEqual(a.events.map(e => e.k), ['user', 'tool', 'tres', 'text']);
parseClaude(a, { type: 'ai-title', aiTitle: 'Test fixing' });
assert.equal(a.title, 'Test fixing');

// Shell calls show the agent's own description, the command stays as detail
parseClaude(a, { type: 'assistant', timestamp: ts, message: { id: 'm4', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'npm run lint', description: 'Check code style' } }] } });
assert.equal(a.activity, 'Bash: Check code style');
assert.equal(a.activityDesc, true);
assert.equal(a.events.at(-1).d, 'npm run lint');

// A question to the user means the agent is waiting on you; a refusal still ends the turn
parseClaude(a, { type: 'assistant', timestamp: ts, message: { id: 'm5', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't3', name: 'AskUserQuestion', input: {} }] } });
assert.equal(a.status, 'waiting');
parseClaude(a, { type: 'assistant', timestamp: ts, message: { id: 'm6', stop_reason: 'refusal', content: [{ type: 'text', text: 'No.' }] } });
assert.equal(a.status, 'idle');

// Helpers finish as "done", and nest under the agent whose tool call started them
const sub = ensureAgent('c:s1/x', { kind: 'subagent', parentId: 'c:s1', status: 'working' });
parseClaude(sub, { type: 'assistant', timestamp: ts, message: { id: 'm3', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } });
assert.equal(sub.status, 'done');

// A helper that handed its result back is done, even if lines follow
const sub2 = ensureAgent('c:s1/y', { kind: 'subagent', parentId: 'c:s1', status: 'working' });
parseClaude(sub2, { type: 'assistant', timestamp: ts, message: { id: 'm7', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't9', name: 'SubagentHandback', input: {} }] } });
parseClaude(sub2, { type: 'user', timestamp: ts, message: { content: [{ type: 'tool_result', tool_use_id: 't9', content: 'ok' }] } });
assert.equal(sub2.status, 'done');

// Codex rollout
const x = ensureAgent('x:c1', { engine: 'codex' });
parseCodex(x, { type: 'session_meta', timestamp: ts, payload: { id: 'c1', cwd: '/tmp/q' } });
parseCodex(x, { type: 'event_msg', timestamp: ts, payload: { type: 'user_message', message: 'List files' } });
parseCodex(x, { type: 'response_item', timestamp: ts, payload: { type: 'function_call', name: 'shell', call_id: 'k1', arguments: '{"command":["ls","-la"]}' } });
assert.equal(x.activity, 'shell: ls -la');
const cmd = 'echo ' + 'a'.repeat(200);
parseCodex(x, { type: 'response_item', timestamp: ts, payload: { type: 'function_call', name: 'exec_command', call_id: 'k2', arguments: JSON.stringify({ cmd }) } });
assert.equal(x.events.at(-1).d, cmd);
assert(x.activity.endsWith('…'));
parseCodex(x, { type: 'event_msg', timestamp: ts, payload: { type: 'task_complete', last_agent_message: 'Here.' } });
assert.equal(x.status, 'idle');

// Background commands: tracked from launch to their notice (written twice, counted once); a stopped one is over
{
  const b = ensureAgent('c:bg', {});
  parseClaude(b, { type: 'assistant', timestamp: ts, message: { id: 'b1', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'u1', name: 'Bash', input: { command: 'npm test', description: 'Run the tests', run_in_background: true } }] } });
  parseClaude(b, { type: 'user', timestamp: ts, toolUseResult: { backgroundTaskId: 'k1' }, message: { content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'Command running in background with ID: k1.' }] } });
  assert.equal(b.background.u1.task, 'k1');
  const notice = '<task-notification>\n<task-id>k1</task-id>\n<tool-use-id>u1</tool-use-id>\n<status>completed</status>\n<summary>done (exit code 0)</summary>\n</task-notification>';
  parseClaude(b, { type: 'queue-operation', operation: 'enqueue', timestamp: ts, content: notice });
  parseClaude(b, { type: 'user', timestamp: ts, message: { content: notice } });
  assert.deepEqual(b.background, {});
  assert.equal(b.events.filter(e => e.k === 'bgend').length, 1);
  parseClaude(b, { type: 'assistant', timestamp: ts, message: { id: 'b2', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'u2', name: 'Monitor', input: { command: 'tail -f log', description: 'Watch the log' } }] } });
  parseClaude(b, { type: 'user', timestamp: ts, toolUseResult: { taskId: 'k2' }, message: { content: [{ type: 'tool_result', tool_use_id: 'u2', content: 'Monitor started (task k2, expires in 25m)' }] } });
  parseClaude(b, { type: 'assistant', timestamp: ts, message: { id: 'b3', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'u3', name: 'TaskStop', input: { task_id: 'k2' } }] } });
  assert.equal(b.background.u2.s, 'Watch the log');
  parseClaude(b, { type: 'user', timestamp: ts, message: { content: [{ type: 'tool_result', tool_use_id: 'u3', content: 'Stopped' }] } });
  assert.deepEqual(b.background, {});
}

// Patterns across sessions: re-learning, corrections, repeated errors (permission refusals don't count)
{
  const fs = require('fs'), os = require('os'), path = require('path');
  const { scan, cmdKey } = require('./patterns.js');
  assert.equal(cmdKey('cd /x && FOO=1 npm test -- --watch'), 'npm test');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-')), dir = path.join(root, '-proj');
  fs.mkdirSync(dir);
  const at = (base, s) => new Date(base + s * 1000).toISOString();
  const L = o => JSON.stringify({ cwd: '/Users/x/proj', ...o });
  const user = (t, text) => L({ type: 'user', timestamp: t, message: { content: text } });
  const tool = (t, id, command) => L({ type: 'assistant', timestamp: t, message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
  const fail = (t, id, out) => L({ type: 'user', timestamp: t, message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: out }] } });
  const say = (t, text) => L({ type: 'assistant', timestamp: t, message: { content: [{ type: 'text', text }] } });
  for (let k = 0; k < 3; k++) {
    const b = Date.now() - (k + 1) * 3600e3;
    fs.writeFileSync(path.join(dir, `s${k}.jsonl`), [
      user(at(b, 0), 'I want you to scan the project and understand it'), say(at(b, 60), 'Done.'),
      user(at(b, 100), 'grep for the handler'), tool(at(b, 101), 'g' + k, `grep -rn foo --include=*.ts${k}`), fail(at(b, 102), 'g' + k, `Exit code 1\n(eval):1: no matches found: --include=*.ts${k}`),
      tool(at(b, 103), 'p' + k, 'git push'), fail(at(b, 104), 'p' + k, 'Permission for this action was denied by the Claude Code auto mode classifier.'),
      say(at(b, 105), 'I used the old API.'), user(at(b, 200), 'no, use the v2 API'), user(at(b, 300), "that's not right?"),
      // Toolbox: an MCP call that took 4 s, a skill, a Stop hook, a cost record, and what was installed.
      L({ type: 'assistant', timestamp: at(b, 310), message: { content: [{ type: 'tool_use', id: 'm' + k, name: 'mcp__4acea282-0849-4f66-88dc-8697d30265aa__ZohoMCP_executeTool', input: {} }, { type: 'tool_use', id: 'k' + k, name: 'Skill', input: { skill: 'plug:review' } }] } }),
      L({ type: 'user', timestamp: at(b, 314), message: { content: [{ type: 'tool_result', tool_use_id: 'm' + k, is_error: k === 0, content: 'x'.repeat(400) }] } }),
      L({ type: 'system', subtype: 'stop_hook_summary', timestamp: at(b, 315), hookInfos: [{ command: 'node /h/notify.js', durationMs: 50 }], hookErrors: [] }),
      L({ type: 'attachment', timestamp: at(b, 0), attachment: { type: 'skill_listing', names: ['plug:review', 'unused-one', 'typed-skill'] } }),
      L({ type: 'attachment', timestamp: at(b, 0), attachment: { type: 'deferred_tools_delta', addedNames: ['mcp__claude_ai_Box__search', 'mcp__4acea282-0849-4f66-88dc-8697d30265aa__ZohoMCP_executeTool'] } }),
      L({ type: 'cost-state', totalCostUSD: 1.5, startTime: 1 }),
      ...(k === 0 ? [user(at(b, 320), '<command-name>/typed-skill</command-name>')] : []),
    ].join('\n') + '\n');
  }
  const r = scan({ root, days: 1 });
  assert.equal(r.scanned.sessions, 3);
  assert.equal(r.relearn.length, 1); assert.equal(r.relearn[0].scans.length, 3); assert.equal(r.relearn[0].scans[0].min, 1);
  assert.equal(r.corrections.length, 1); assert.equal(r.corrections[0].total, 3); assert.equal(r.corrections[0].items[0].prev, 'I used the old API.');
  assert.equal(r.failures.length, 1, 'one repeated error; the permission refusals are not failures');
  assert.equal(r.failures[0].sessions, 3); assert.deepEqual(r.failures[0].cmds, ['grep']);
  const extra = require('./patterns').openCodeSession([{ id: 'extra', location: { directory: '/Users/x/proj' } }], [{ k: 'user', s: 'hello', t: 1 }]);
  const mixed = scan({ root, days: 1 }, [extra]);
  assert.equal(mixed.scanned.sessions, 4);
  for (const section of ['relearn', 'corrections', 'failures']) {
    assert.strictEqual(r[section][0].hasOpenCode, false);
    assert.strictEqual(mixed[section][0].hasOpenCode, true);
  }
  assert.deepEqual(mixed.claudeOnly.sources, r.sources);
  assert.deepEqual(mixed.claudeOnly.failures, r.failures);
  assert.deepEqual(mixed.toolbox, r.toolbox);
  const T = r.toolbox;
  assert.deepEqual(T.cost.top.map(s => s.sid).sort(), ['c:s0', 'c:s1', 'c:s2']);
  assert.equal(T.cost.total, 4.5); assert.equal(T.cost.projects[0].sessions, 3);
  assert.deepEqual(T.mcp.map(m => [m.label, m.calls, m.errors, m.medianMs]), [['ZohoMCP', 3, 1, 4000]]);
  assert.deepEqual(T.skills.map(x => [x.name, x.calls, x.sessions]), [['plug:review', 3, 3]]);
  assert.deepEqual(T.unusedSkills, ['unused-one'], 'a skill you typed as a slash command counts as used'); assert.deepEqual(T.unusedServers, ['Box']);
  assert.deepEqual(T.hooks.map(h => [h.name, h.runs]), [['Stop: notify.js', 3]]);
  fs.rmSync(root, { recursive: true });
}

// Session numbers: tokens counted once per response, costs, compactions, hooks, skills, approvals, and the report built on them.
{
  const fs = require('fs'), path = require('path');
  const dir = path.join(regHome, 'projects', '-proj'); fs.mkdirSync(dir, { recursive: true });
  const T = s => new Date(Date.parse('2026-12-17T10:00:00Z') + s * 1000).toISOString();
  const use = { input_tokens: 10, cache_read_input_tokens: 900, cache_creation_input_tokens: 90, output_tokens: 20, cache_creation: { ephemeral_5m_input_tokens: 90 } };
  const lines = [
    { type: 'attachment', timestamp: T(0), attachment: { type: 'skill_listing', isInitial: true, skillCount: 3, content: 'x'.repeat(400) } },
    { type: 'attachment', timestamp: T(0), attachment: { type: 'hook_success', hookName: 'SessionStart:startup', durationMs: 900, exitCode: 0, command: 'hook.sh' } },
    { type: 'user', timestamp: T(1), cwd: '/tmp/p', message: { role: 'user', content: 'Ship it' } },
    { type: 'assistant', timestamp: T(2), message: { id: 'r1', model: 'claude-x', stop_reason: 'tool_use', usage: use, diagnostics: { cache_miss_reason: { type: 'model_changed', cache_missed_input_tokens: 500 } },
      content: [{ type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'npm test' } }] } },
    { type: 'assistant', timestamp: T(2), message: { id: 'r1', model: 'claude-x', stop_reason: 'tool_use', usage: use, content: [{ type: 'tool_use', id: 's1', name: 'Skill', input: { skill: 'plug:review' } }] } },
    { type: 'call-started', timestamp: T(7), toolUseId: 'b1', name: 'Bash', input: { command: 'npm test' } },
    { type: 'user', timestamp: T(12), permissionDecision: { decision: 'accept', source: 'user_temporary' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b1', content: 'ok '.repeat(100) }] } },
    { type: 'user', timestamp: T(12), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 's1', content: 'Launching skill: plug:review' }] } },
    { type: 'user', timestamp: T(12), isMeta: true, message: { role: 'user', content: [{ type: 'text', text: 'Base directory for this skill: /x/skills/review\n' + 'y'.repeat(796) }] } },
    { type: 'assistant', timestamp: T(13), message: { id: 'r2', model: 'claude-x', stop_reason: 'tool_use', usage: use, content: [{ type: 'tool_use', id: 'm1', name: 'mcp__0d45919f-baac-42b5-b889-069059b28900__ZohoMail_sendEmail', input: {} }] } },
    { type: 'user', timestamp: T(15), toolDenialKind: 'automode-blocked', permissionDecision: { decision: 'reject', reasonType: 'classifier', classifierCategory: 'unauthorized_access', source: 'config' },
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'm1', is_error: true, content: 'Permission denied' }] } },
    { type: 'system', subtype: 'compact_boundary', timestamp: T(16), compactMetadata: { trigger: 'auto', preTokens: 180000, postTokens: 30000, durationMs: 4000 } },
    { type: 'system', subtype: 'api_error', timestamp: T(17), error: { message: 'Connection error.' }, retryAttempt: 1, maxRetries: 10 },
    { type: 'pr-link', timestamp: T(18), prNumber: 7, prUrl: 'https://example.test/pr/7' },
    { type: 'pr-link', timestamp: T(19), prNumber: 7, prUrl: 'https://example.test/pr/7' },
    { type: 'user', timestamp: T(20), message: { role: 'user', content: '<command-name>/slashed</command-name>' } },
    { type: 'user', timestamp: T(20), isMeta: true, message: { role: 'user', content: 'Base directory for this skill: /x/skills/slashed\nbody' } },
    // Without your slash command or a Skill call before it, a skill's text does not say who loaded it: not counted.
    { type: 'user', timestamp: T(20), isMeta: true, message: { role: 'user', content: 'Base directory for this skill: /x/skills/unknown\nbody' } },
    { type: 'assistant', timestamp: T(21), message: { id: 'r3', model: 'claude-x', stop_reason: 'end_turn', usage: { ...use, output_tokens: 40 }, content: [{ type: 'text', text: 'Done' }] } },
    { type: 'system', subtype: 'stop_hook_summary', timestamp: T(22), hookInfos: [{ command: 'notify.sh', durationMs: 300 }], hookErrors: [] },
    { type: 'system', subtype: 'stop_hook_summary', timestamp: T(23), hookInfos: [{ command: 'notify.sh', durationMs: 200 }, { command: 'other.sh', durationMs: 100 }], hookErrors: ['boom'] },
    { type: 'assistant', timestamp: T(24), message: { id: 'r4', model: 'claude-x', stop_reason: 'tool_use', usage: use, content: [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: { questions: [] } }] } },
    { type: 'user', timestamp: T(30), permissionDecision: { decision: 'accept', source: 'user_temporary' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'q1', content: 'A' }] } },
    { type: 'cost-state', totalCostUSD: 2, startTime: 1, modelUsage: { 'claude-x': { costUSD: 2, inputTokens: 30, outputTokens: 80 } } },
  ];
  const f = path.join(dir, 'rep1.jsonl');
  fs.writeFileSync(f, lines.map(l => JSON.stringify({ sessionId: 'rep1', cwd: '/tmp/p', ...l })).join('\n') + '\n');
  readNew(f, true);
  const live = agents.get('c:rep1');
  assert.deepEqual(live.tok, { in: 40, cr: 3600, cw: 360, out: 100 }, 'usage counted once per response');
  assert.equal(live.cost, 2); assert.equal(live.ctxMax, 180000); assert.equal(live.compactions, 1); assert.equal(live.misses, 1);
  assert.equal(live.start.skills, 3);
  assert.ok(!live.events.some(e => e.k === 'use' || e.k === 'hook'), 'history-only kinds stay out of the live window');
  const r = report('c:rep1');
  assert.equal(r.runs.length, 1);
  assert.equal(r.cost.usd, 2); assert.equal(r.cost.responsesSince, 0, 'the record came after the last response');
  assert.equal(r.decisions.you, 1, 'the approved Bash call'); assert.equal(r.decisions.answered, 1, 'an answer is not an approval'); assert.equal(r.decisions.blocked.length, 1); assert.equal(r.decisions.blocked[0].cat, 'unauthorized_access');
  assert.deepEqual(r.extensions.skills.map(s => [s.name, s.calls, s.by]).sort(), [['plug:review', 1, 'agent'], ['slashed', 1, 'you']]);
  assert.equal(r.extensions.mcp[0].label, 'ZohoMail'); assert.equal(r.extensions.mcp[0].errors, 1);
  assert.equal(r.extensions.mcp[0].timedFrom, 'call', 'its start is not recorded, so it is timed from the call');
  assert.deepEqual(r.extensions.hooks.map(h => h.name).sort(), ['SessionStart:startup', 'Stop: notify.sh', 'Stop: other.sh']);
  assert.equal(r.results.prs.length, 1); assert.equal(r.retries, 1); assert.equal(r.cache.tokensMissed, 500);
  // Two Stop hooks and one error: the record does not say which one failed.
  const notify = r.extensions.hooks.find(h => h.name === 'Stop: notify.sh');
  assert.deepEqual([notify.runs, notify.failed, notify.failedUnknown], [2, 0, 1]);
  assert.equal(r.context.compactions[0].post, 30000);
  // Calls open from 2 s to 12 s (Bash, Skill) and 13 s to 15 s (the blocked call): 12 s.
  assert.equal(r.runs[0].time.toolCalls, 12000); assert.equal(r.runs[0].time.answers, 6000, 'the question, from 24 s to 30 s');
  // A run has the session's sections, limited to it: the startup hook ran before the prompt.
  const run = r.runs[0];
  assert.deepEqual(run.extensions.hooks.map(h => h.name).sort(), ['Stop: notify.sh', 'Stop: other.sh']);
  assert.equal(run.extensions.mcp[0].errors, 1); assert.equal(run.decisions.you, 1); assert.equal(run.decisions.blocked.length, 1);
  assert.equal(run.context.compactions.length, 1); assert.equal(run.results.prs.length, 1); assert.equal(run.retries, 1);
  assert.ok(!('cost' in run) && !('startup' in run), 'no cost or startup per run');
  assert.equal(serverLabel('claude_ai_Google_Drive', []), 'Google Drive');
  // A helper started in the background: its call returns at once, its own lines say it worked from 2 s to 5 s.
  assert.equal(runTimes([], 0, 10000, [[2000, 5000], [4000, 6000]]).helpers, 4000);
  assert.equal(serverLabel('4acea282-0849-4f66-88dc-8697d30265aa', ['update', 'guide']), 'Connector 4acea282');
}

// Running sessions: a live entry sets the status; a file caught mid-write is not a close; a vanished entry is.
{
  const fs = require('fs'), path = require('path');
  const reg = path.join(regHome, 'sessions'); fs.mkdirSync(reg);
  const s = ensureAgent('c:live1', { sid: 'live1', status: 'working' }), f = path.join(reg, `${process.pid}.json`);
  fs.writeFileSync(f, JSON.stringify({ pid: process.pid, sessionId: 'live1', status: 'waiting', statusUpdatedAt: 1700000000000 }));
  readRegistry();
  assert.deepEqual(s.term, { status: 'waiting', since: 1700000000000 });
  fs.writeFileSync(f, '{"pid": ');
  readRegistry();
  assert.deepEqual(s.term, { status: 'waiting', since: 1700000000000 }, 'a half-written file must not close the session');
  fs.writeFileSync(path.join(reg, '999999.json'), JSON.stringify({ pid: 999999, sessionId: 'gone', status: 'busy' }));
  fs.writeFileSync(f, JSON.stringify({ pid: process.pid, sessionId: 'live1', status: 'busy' }));
  readRegistry();
  assert.deepEqual(s.term, { status: 'busy', since: 0 }, 'no status time recorded: unknown, not a guess');
  fs.rmSync(f);
  readRegistry();
  assert.equal(s.term, null);
  assert.ok(s.closedAt > 0);
  assert.equal(pickFolder(new Set(['main.js', 'a', 'b']), '/a/b/c'), '/a/b');
  assert.equal(pickFolder(new Set(['bc']), '/a/b'), null);
  fs.rmSync(regHome, { recursive: true });
}

async function testOpenCode() {
  const { events, buildAgent, parseOpenCode, readAgent, refreshPending, refreshOnce, available, eventSession } = require('./opencode');
  const { publishOpenCode, unavailableOpenCode, history, getPatterns, connectionChanged, loadSession } = require('./server');
  const { openCodeSession, analyze, scanOpenCode } = require('./patterns');
  const { runsOf, processInRun, helperEnd, readHistory, readLive } = require('./public/runs');

  const user = { type: 'user', time: { created: 1 }, text: 'Scan this project' };
  const session = { id: 'ses_a', parentID: 'ses_p', agent: 'general', title: 'Tests', location: { directory: '/project' }, time: { updated: 5 } };
  const helper = buildAgent(session);
  const fork = { ...session, id: 'fork', fork: {} };
  const shell = { type: 'tool', id: 'call', name: 'shell', time: { created: 3, completed: 4 } };
  const read = path => ({ type: 'tool', id: path, name: 'read', time: { created: 2 }, state: { status: 'running', input: { path } } });
  const reply = content => ({ type: 'assistant', time: { created: 2, completed: 5 }, content });

  // A failed or interrupted turn supersedes an earlier answer.
  {
    const idle = { type: 'idle', outcome: 'failed', time: { created: 6 }, error: { message: 'No credits' } };
    const read = () => readAgent(session, false, [], async () => ({ data: [idle, reply([{ type: 'text', text: 'Earlier answer' }])] }));
    assert.equal((await read()).status, 'error');
    assert.equal((await read()).lastError, 'No credits');
    idle.outcome = 'interrupted';
    assert.equal((await read()).activity, 'Interrupted');
    idle.outcome = 'succeeded';
    assert.equal((await read()).status, 'idle');
    assert.equal((await read()).lastError, '');
  }

  // Paginated history: a shell description is for display; Patterns needs the command.
  {
    const call = { ...shell, state: { status: 'completed', input: { command: 'npm test', description: 'Run tests' },
      metadata: { exit: 1 }, content: [{ type: 'text', text: 'Error: missing file' }] } };
    const message = reply([{ type: 'reasoning', text: 'private' }, { type: 'text', text: 'Failed' }, call, read('/project/a.js')]);
    const pages = [{ data: [message], cursor: { next: 'a+b' } }, { data: [user] }];
    const evs = await events('ses_a', [], async path => {
      if (pages.length === 1) assert(path.endsWith('cursor=a%2Bb'));
      return pages.shift();
    });
    assert.deepEqual(evs.map(e => e.k), ['user', 'tool', 'tool', 'tres', 'text']);
    assert.equal(evs[3].ok, false);
    assert.equal(evs[3].id, evs[2].id);
    assert.equal(evs[2].s, 'Run tests');
    assert.equal(evs[2].d, 'npm test');
    assert(parseOpenCode([{ ...user, text: 'x'.repeat(4001) }])[0].s.endsWith('…'));
    assert.equal(helper.parentId, 'o:ses_p');
    assert.equal(buildAgent(fork).kind, 'session');
    const s = openCodeSession([session], evs);
    assert.equal(s.runs[0].reads, 1);
    assert.equal(s.fails[0].cmd, 'npm test');
    const late = openCodeSession([session], [...evs.slice(0, 3), { k: 'user', s: 'Next', t: 4 }, { ...evs[3], t: 8 }]);
    const [item] = analyze(['a', 'b', 'c'].map(sid => ({ ...late, sid })), () => null).failures[0].items;
    assert.equal(item.runT, 1);
    assert.equal(item.t, 8);
    assert.equal(analyze([s, { ...s, sid: 'ses_b' }], () => null).relearn[0].scans[0].sid, 'o:ses_a');
  }

  // Late results extend the scan without moving subsequent work back into it.
  {
    const scans = ['tres', 'bgend'].map(k => openCodeSession([{ ...session, id: k }], [
      { k: 'user', t: 0, s: 'Scan project' }, { k: 'tool', n: 'Bash', id: 'a', t: 60000, s: 'ls' },
      { k: 'user', t: 120000, s: 'Next' }, { k, id: 'a', t: 180000, ok: true },
      { k: 'text', t: 190000, s: 'Working' }, { k: 'tool', n: 'Read', t: 200000, s: 'a.js' }
    ]));
    assert.equal(analyze(scans, () => null).relearn[0].minutes, 6);
    for (const s of scans) {
      assert.deepEqual(s.runs.map(r => r.busy), [180000, 80000]);
      assert.deepEqual(s.runs.map(r => r.actions), [1, 1]);
    }
  }

  // Two paths with identical display summaries still count as different files.
  {
    const dir = 'a'.repeat(170) + '/';
    const evs = parseOpenCode([user, reply(['a.js', 'b.js'].map(f => read('/project/' + dir + f)))]);
    assert.equal(evs[1].s, evs[2].s);
    assert.deepEqual([...openCodeSession([session], evs).runs[0].files], [dir + 'a.js', dir + 'b.js']);
  }

  // A background command starts in a tool call and ends in a synthetic message.
  {
    const message = reply([{ ...shell, state: { status: 'completed', input: { command: 'npm test', background: true }, metadata: { shellID: 'sh_1' } } }]);
    const job = { id: 'sh_1', shellID: 'sh_1', sessionID: session.id, kind: 'shell', status: 'running', time: { started: 3 } };
    const jobs = new Map(), live = parseOpenCode([message]);
    assert.equal(eventSession({ type: 'experimental.job.updated', data: { info: job } }, jobs), session.id);
    assert.equal(live.find(e => e.id === 'sh_1').bg, true);
    assert.equal(buildAgent(session, live, true, '', jobs.values()).background.sh_1.id, 'sh_1');
    const end = { type: 'synthetic', time: { created: 6 }, metadata: { shellID: 'sh_1', state: 'completed' } };
    assert.equal(parseOpenCode([message, end]).at(-1).k, 'bgend');
  }

  // A resumed helper and its child appear only where they did work.
  const lead = { ...session, id: 'ses_p', parentID: null }, child = { ...session, id: 'child', parentID: session.id };
  {
    const team = new Map([lead, session, child].map(s => ['o:' + s.id, buildAgent(s)]));
    const history = new Map([
      ['o:ses_p', [1, 10, 20].map(t => ({ k: 'user', t }))],
      [helper.id, [2, 10, 12].map(t => ({ k: 'tool', t }))],
      ['o:child', [{ k: 'tool', t: 13 }]],
    ]);
    const runs = runsOf('o:ses_p', team, history);
    assert.deepEqual(runs.map(r => r.actions), [1, 3, 0]);
    assert.deepEqual(runs[1].team, [helper.id, 'o:child']);
    assert.deepEqual(runs[1].steps.get(helper.id).map(e => e.t), [10, 12]);
    for (const t of [9, 10, 11]) {
      history.set(helper.id, [{ k: 'tool', id: 'a', t: 2 }, { k: 'tres', id: 'a', t }]);
      const [first, second] = runsOf('o:ses_p', team, history);
      assert.equal(first.steps.get(helper.id).at(-1).t, t);
      assert(!second.steps.has(helper.id));
    }
    history.set(helper.id, [{ k: 'tool', bg: true, id: 'job', t: 2 }, { k: 'err', t: 3 }, { k: 'tool', id: 'b', t: 12 },
      { k: 'bgend', id: 'job', t: 2000 }, { k: 'bgend', id: 'unknown', t: 2001 }]);
    const [first, second, third] = runsOf('o:ses_p', team, history);
    assert.equal(first.t1, 2000);
    assert.deepEqual(first.steps.get(helper.id).map(e => e.k), ['tool', 'err', 'bgend']);
    assert.equal(helperEnd(first.steps.get(helper.id), true), 3);
    assert.deepEqual(second.steps.get(helper.id).map(e => e.id), ['b']);
    assert.equal(third.steps.get(helper.id)[0].id, 'unknown');
    const running = { t0: 2, bg: true, status: 'running' };
    assert(processInRun(running, second, third.t0, true));
    assert(!processInRun({ ...running, status: 'done' }, second, third.t0, true));
    assert(!processInRun({ ...running, bg: false }, second, third.t0, true));
    assert(!processInRun({ ...running, t0: 10 }, first, second.t0, true));
    assert(processInRun({ ...running, t0: 10 }, first, second.t0, false));
    team.get(helper.id).engine = 'claude';
    const [original, later] = runsOf('o:ses_p', team, history);
    assert.deepEqual(original.steps.get(helper.id), history.get(helper.id));
    assert(!later.steps.has(helper.id));
  }

  // A broken session leaves the other projects, nested helpers and independent forks intact.
  {
    const seen = [];
    const { sessions, skipped } = await scanOpenCode(1, {
      sessions: async () => [child, session, lead, fork, { ...lead, id: 'bad' }, { ...lead, id: 'tmp', location: { directory: '/tmp/x' } }],
      events: async id => {
        seen.push(id);
        if (id === 'bad') throw Error('unreadable');
        return parseOpenCode([user, reply([read('/project/a.js')])]);
      },
    });
    assert.equal(skipped, 1);
    assert(!seen.includes('tmp'));
    assert.deepEqual(sessions.map(s => s.source.map(a => a.id)), [['ses_p', 'ses_a', 'child'], ['fork']]);
    assert.equal(sessions[0].runs[0].reads, 3);
  }

  // A live window cannot establish a session total, even after reconnecting.
  {
    const messages = Array.from({ length: 16 }, (_, i) => ({ type: 'shell', id: String(i), command: 'ls', time: { created: i + 2 } }));
    const request = async path => ({ data: path.includes('type=user') ? [user] : messages.slice(-16).reverse() });
    publishOpenCode(await readAgent(session, false, [], request));
    const a = agents.get(helper.id);
    assert.strictEqual(a.tools, null);
    messages.push({ type: 'idle', time: { created: 18 } });
    publishOpenCode(await readAgent(session, false, [], request));
    publishOpenCode(buildAgent(session), true);
    publishOpenCode(await readAgent(session, false, [], request));
    assert.equal(a.events.filter(e => e.k === 'tool').length, 15);
    assert.equal(a.events[0].s, user.text);
    assert.strictEqual(a.tools, null);
  }

  // The prompt survives the event cap, even when one message contains hundreds of tools.
  for (const n of [399, 400, 401]) {
    const evs = [{ k: 'user', s: 'prompt' }, ...Array.from({ length: n - 1 }, (_, id) => ({ k: 'tool', id }))];
    publishOpenCode(buildAgent(session, evs));
    const a = agents.get(helper.id);
    assert.equal(a.events.length, Math.min(n, 400));
    assert.equal(a.events[0].s, 'prompt');
    assert.equal(a.events.at(-1).id, n - 2);
  }

  // A slow read leaves two slots free, including on the next timer tick.
  {
    const running = new Set(), seen = [], pending = new Map(['a', 'b', 'c', 'd'].map(id => [id, 0]));
    let finish;
    const read = async id => {
      seen.push(id);
      if (id === 'a') await new Promise(resolve => { finish = resolve; });
    };
    const first = refreshPending(pending, read, assert.fail, 1, running);
    assert.deepEqual(seen, ['a', 'b', 'c']);
    pending.set('a', 0);
    await Promise.resolve();
    await refreshPending(pending, read, assert.fail, 2, running);
    assert.deepEqual(seen, ['a', 'b', 'c', 'd']);
    finish();
    await first;
    assert(pending.has('a'));
  }

  // Reconnect checks retained IDs absent from the listing without displacing active reads.
  {
    const initial = new Map([[session.id, session], [lead.id, lead]]), pending = new Map();
    require('./opencode').queueInitial(initial, pending, { [lead.id]: true }, [session.id, lead.id, 'older']);
    assert.deepEqual([...pending], [[lead.id, 0]]);
    assert.deepEqual([...initial], [[session.id, session], ['older', null]]);
  }

  // Late success and failure from a disconnected stream cannot change the new state.
  {
    const reads = new Map(), seen = [];
    let finish, fail;
    const old = refreshOnce(reads, 'a', () => new Promise(resolve => { finish = resolve; }), assert.fail);
    assert.equal(refreshOnce(reads, 'a', assert.fail, assert.fail), old);
    const failed = refreshOnce(reads, 'b', () => new Promise((_, reject) => { fail = reject; }), assert.fail);
    reads.clear();
    await refreshOnce(reads, 'a', async () => 'new', a => seen.push(a));
    finish('old');
    fail(Error('old'));
    await Promise.all([old, failed]);
    assert.deepEqual(seen, ['new']);
  }

  // Permission and question resolve; a failed idle refresh retries without another event.
  {
    const permission = [{}], form = [{ title: 'Which file?' }];
    const request = async path => ({ data: path.endsWith('/permission') ? permission : path.endsWith('/form') ? form : [] });
    const read = () => readAgent(session, true, [], request);
    const waiting = await read();
    assert.equal(waiting.status, 'waiting');
    assert.equal(waiting.activity, 'Waiting for permission');
    permission.pop();
    assert.equal((await read()).activity, 'Which file?');
    form.pop();
    publishOpenCode(await read());
    const a = agents.get(helper.id), pending = new Map([[session.id, 0]]);
    assert.equal(a.status, 'working');
    await refreshPending(pending, async () => { throw Error('offline'); }, unavailableOpenCode, 1);
    assert.equal(a.status, 'stalled');
    const recover = async () => publishOpenCode(await readAgent(session, false, [], request));
    await refreshPending(pending, recover, unavailableOpenCode, 2);
    assert.equal(a.status, 'stalled');
    await refreshPending(pending, recover, unavailableOpenCode, 5001);
    assert.equal(a.status, 'idle');
    pending.set(session.id, 0);
    await refreshPending(pending, async () => { throw { stderr: 'HTTP 404 Not Found', stdout: '{"_tag":"SessionNotFoundError"}' }; }, unavailableOpenCode);
    assert.equal(pending.size, 0);
    assert(!agents.has(helper.id));
  }

  // A deleted helper leaves a usable replay. Other failures must reach the caller.
  {
    const missing = { stderr: 'HTTP 404 Not Found', stdout: '{"_tag":"SessionNotFoundError"}' };
    const id = buildAgent(lead).id;
    publishOpenCode(buildAgent(lead));
    publishOpenCode(buildAgent(session));
    assert.equal(eventSession({ type: 'session.deleted', data: { sessionID: session.id } }), session.id);
    const reads = new Map();
    let finish;
    const delayed = refreshOnce(reads, session.id, () => new Promise(resolve => { finish = resolve; }), publishOpenCode);
    const provider = { connected: true, invalidate: sid => reads.delete(sid), history: async sid => {
      if (sid === session.id) throw missing;
      return [{ k: 'tool', child: 'older' }];
    }, session: async () => { throw missing; } };
    await assert.rejects(history(id, { ...provider, history: async sid => {
      if (sid === session.id) throw Error('offline');
      return [];
    } }), /offline/);
    assert(agents.has(helper.id));
    assert(reads.has(session.id));
    const replay = await history(id, provider);
    finish(buildAgent(session));
    await delayed;
    assert.deepEqual(replay.agents.map(a => a.id), [id]);
    assert.match(replay.warning, /deleted/);
    assert(!agents.has(helper.id));
    publishOpenCode(buildAgent(session));
    await assert.rejects(history(helper.id, provider), e => e === missing);
    assert(!agents.has(helper.id));
    unavailableOpenCode(lead.id, true);
    await getPatterns(true, async () => ({ sources: { [id]: [lead, session] }, at: Date.now() }));
    assert(await loadSession(id, { connected: true, refresh: async s => {
      if (s === session) throw missing;
      publishOpenCode(buildAgent(s));
    } }));
    assert(!agents.has(helper.id));
    assert(agents.has(id));
  }

  // Late responses cannot overwrite a newer replay or a different selection.
  {
    const state = { sel: helper.id }, data = { agents: [helper], events: { [helper.id]: [{ k: 'user', t: 1, s: 'new' }] } };
    let fail, finish;
    const old = readHistory(state, helper.id, () => new Promise(resolve => { finish = resolve; }));
    const failed = readHistory(state, helper.id, () => new Promise((resolve, reject) => { fail = reject; }));
    await readHistory(state, helper.id, async () => data);
    finish({ agents: [], events: {} });
    fail(Error('stale'));
    await Promise.all([old, failed]);
    assert.equal(state.hist.runs[0].prompt, 'new');
    assert(!state.hist.error);
    const leaving = readHistory(state, helper.id, async () => { throw Error('stale'); });
    state.sel = state.hist = null;
    await leaving;
    assert.equal(state.hist, null);
    const live = { agents: new Map([[helper.id, helper]]), events: new Map(), full: new Set() };
    const pending = readLive(live, helper.id, async () => ['old']);
    live.events.set(helper.id, ['new']);
    await pending;
    assert.deepEqual(live.events.get(helper.id), ['new']);
    const deleted = readLive(live, helper.id, async () => ['old']);
    live.agents.delete(helper.id);
    live.events.delete(helper.id);
    await deleted;
    assert(!live.events.has(helper.id));
  }

  // Provider churn leaves Claude results available to all waiters without caching stale data.
  {
    let scans = 0, finish;
    const scan = async () => ({ sources: {}, at: Date.now(), count: ++scans });
    assert.equal((await getPatterns(false, scan)).count, 1);
    assert.equal((await getPatterns(false, scan)).count, 1);
    const old = getPatterns(true, () => finish ? scan() : new Promise(resolve => { finish = resolve; }));
    connectionChanged(true);
    const next = getPatterns(false, scan);
    connectionChanged(false);
    connectionChanged(true);
    assert.equal(scans, 1);
    finish({ sources: { 'o:stale': [lead] }, count: 0, claudeOnly: { sources: {}, count: 42 } });
    assert.equal((await old).count, 42);
    assert.equal((await next).count, 42);
    assert.match((await next).warning, /Claude Code only/);
    assert.equal(await loadSession('o:stale', { connected: true, refresh: assert.fail }), false);
    assert.equal(scans, 1);
    assert.equal((await getPatterns(false, scan)).count, 2);
    connectionChanged(false);
    assert.equal((await getPatterns(false, scan)).count, 3);
  }

  // Discovery stays local and disabling it never runs the CLI.
  {
    const saved = process.env.PATCHBAY_OPENCODE;
    let calls = 0;
    const missing = async () => { calls++; throw Error('missing'); };
    process.env.PATCHBAY_OPENCODE = '0';
    assert.equal(await available(missing), false);
    assert.equal(calls, 0);
    process.env.PATCHBAY_OPENCODE = '1';
    assert.equal(await available(missing), false);
    assert.equal(calls, 1);
    assert.equal(await available(async () => ({ stdout: 'http://example.org:1234' })), false);
    if (saved === undefined) delete process.env.PATCHBAY_OPENCODE;
    else process.env.PATCHBAY_OPENCODE = saved;
  }
}

testOpenCode().then(() => console.log(`ok (${agents.size} agents parsed, OpenCode fixtures passed)`));
