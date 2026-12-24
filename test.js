// Self-check for transcript parsing and patterns. Run: npm test
'use strict';
const assert = require('assert');
// Claude Code's list of running sessions is read from a temp folder (set before server.js reads its config).
const regHome = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'pb-reg-'));
process.env.CLAUDE_CONFIG_DIR = regHome;
// Patchguard's profiles and block logs, in a temp folder too.
process.env.PATCHGUARD_HOME = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'pb-guard-'));
const { openLog, toJson, parseLine, parseClaude, parseCodex, ensureAgent, agents, readRegistry, pickFolder, report, serverLabel, readNew, runTimes } = require('./server');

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

// Patchguard: a profile is checked before it is saved or run, and becomes sandbox settings plus Claude Code switches.
{
  const fs = require('fs'), path = require('path'), os = require('os');
  const P = require('./patchguard/profile'), G = require('./guard');
  const home = '/Users/sam', cwd = '/Users/sam/code/app';
  // What can't be opened is refused with a reason; the rest is kept.
  let r = P.validate({ name: 'Docs', folders: [{ path: '~/.claude', write: true }, { path: '~' }, { path: 'rel/x' }, { path: '~/data/../..' }, { path: '~/data' }],
    internet: ['localhost:4317', '10.0.0.1', 'PyPI.org', 'pypi.org', 'not a domain'], cli: ['aws', 'nope'],
    claude: { extras: 'bogus', mcp: [{ name: 'db', dir: '' }, { name: 'x', dir: 'relative' }, { name: '' }], skills: [{ name: 's', dir: '', paths: ['rel'] }], plugins: ['ok@m', 'bad id!'] } }, home);
  assert.deepEqual(r.profile.folders, [{ path: '~/data', write: false }]);
  assert.deepEqual(r.profile.internet, ['pypi.org']);
  assert.deepEqual(r.profile.cli, ['aws']);
  // Unknown or broken Claude Code items are dropped: "only the ones I choose" with what is left.
  assert.deepEqual([r.profile.claude.extras, r.profile.claude.mcp, r.profile.claude.skills, r.profile.claude.plugins], ['all', [{ name: 'db', dir: '' }], [], ['ok@m']]);
  for (const re of [/name takes/, /can't be writable/, /too broad/, /from \/ or from ~/, /localhost/, /isn't a domain/, /Unknown tool "nope"/])
    assert.ok(r.errors.some(e => re.test(e)), re);
  // The claude.ai connectors' one address opens with "all", or when one connector is chosen.
  const proxy = cl => P.toSrt(P.validate({ name: 'a', internetAccess: 'chosen', claude: cl }).profile, { cwd, home, agent: 'claude' }).network.allowedDomains.includes('mcp-proxy.anthropic.com');
  assert.deepEqual([proxy({ extras: 'all' }), proxy({ extras: 'chosen', mcp: [{ name: 'claude.ai Canva', dir: '' }] }), proxy({ extras: 'chosen', mcp: [{ name: 'db', dir: '' }] })], [true, true, false]);

  // Sandbox settings: home hidden, the project and listed folders open, Claude Code's own needs added, its rules locked.
  // By default every folder in your home is open, read and write; Claude Code's and Patchguard's settings stay locked.
  const open = P.validate({ name: 'o' }, home).profile, oc = P.toSrt(open, { cwd, home, agent: 'claude' }).filesystem;
  assert.deepEqual([open.folderAccess, open.internetAccess, open.claude.extras], ['all', 'all', 'all']);
  assert.deepEqual([oc.denyRead, oc.allowWrite.includes(home)], [[], true]);
  // Every site, without "*": the proxy asks allowSite, which refuses this computer in every spelling.
  assert.ok(!P.toSrt(open, { cwd, home, agent: 'claude' }).network.allowedDomains.includes('*'));
  for (const h of ['localhost', 'a.localhost', '127.0.0.1', '127.1', '2130706433', '0x7f.1', '[::1]', '::ffff:127.0.0.1', '::ffff:7f00:1', '0.0.0.0', '169.254.169.254', 'fe80::1', '64:ff9b::7f00:1', '10.0.0.7'])
    assert.equal(P.allowSite(open, h, ['10.0.0.7']), false, h);
  for (const h of ['example.com', '8.8.8.8', '192.168.1.5', '2001:4860::8888']) assert.equal(P.allowSite(open, h, ['10.0.0.7']), true, h);
  assert.equal(P.allowSite(P.validate({ name: 'c', internetAccess: 'chosen' }).profile, 'example.com'), false);
  // "Only this project": the folder you run patchguard in, nothing else; folders listed for "the ones I choose" stay aside.
  const pr = P.toSrt(P.validate({ name: 'p', folderAccess: 'project', folders: [{ path: '~/data', write: true }] }, home).profile, { cwd, home, agent: 'claude' }).filesystem;
  assert.ok(pr.denyRead.includes('/Users') && pr.allowWrite.includes(cwd) && !pr.allowWrite.includes('/Users/sam/data') && !pr.allowRead.includes('/Users/sam/data'));
  assert.equal(P.validate({ name: 'p', folderAccess: 'weird' }).profile.folderAccess, 'all');
  // What would run on its own later, outside the sandbox, stays locked even with every folder open.
  const ocd = P.toSrt(open, { cwd, home, agent: 'claude', platform: 'darwin', pathDirs: ['/usr/bin', '/Users/sam/.nvm/versions/node/v22/bin'] }).filesystem.denyWrite;
  for (const w of [P.DIR, '/Users/sam/.claude.json', '/Users/sam/.claude/settings.json', '/Users/sam/.bashrc', '/Users/sam/.zshrc',
    '/Users/sam/Library/LaunchAgents', '/Users/sam/.local/bin', '/Users/sam/.nvm/versions/node/v22/bin']) assert.ok(ocd.includes(w), w);
  // The project, git included, stays the agent's to work with.
  for (const w of ['/usr/bin', `${cwd}/.mcp.json`, `${cwd}/.claude/settings.json`, '/Users/sam/**/.git/hooks', '/Users/sam/.gitconfig']) assert.ok(!ocd.includes(w), w);
  const p = P.validate({ name: 'x', folderAccess: 'chosen', internetAccess: 'chosen', cliAccess: 'chosen', folders: [{ path: '~/data', write: true }], internet: ['pypi.org'], cli: ['aws'], claude: { extras: 'chosen' } }, home).profile;
  const c = P.toSrt(p, { cwd, home, tmp: '/tmp/pg', agent: 'claude', skillDeny: ['/Users/sam/.agents/skills/s'] }), fsc = c.filesystem;
  // Hidden with chosen folders: the home folders, temp folders, drives, and Claude Code's records of other projects and sessions.
  for (const q of ['/Users', '/Users/sam/.agents/skills/s', '/private/tmp', '/Volumes', '/Users/sam/.claude/projects/*', '/Users/sam/.claude/history.jsonl', '/Users/sam/.claude/file-history/*'])
    assert.ok(fsc.denyRead.includes(q), q);
  const key = cwd.replace(/[^A-Za-z0-9]/g, '-');
  for (const w of [cwd, '/Users/sam/data', '/tmp/pg', `/Users/sam/.claude/projects/${key}`, '/Users/sam/.claude/sessions', '/Users/sam/.aws/sso/cache']) assert.ok(fsc.allowWrite.includes(w), w);
  assert.ok(!fsc.allowWrite.includes('/Users/sam/.claude/projects') && fsc.allowRead.includes(`/Users/sam/.claude/projects/${key}`));
  // This session's own records, when its id is known.
  const s1 = P.toSrt(p, { cwd, home, agent: 'claude', sid: 'abc' }).filesystem;
  assert.ok(s1.allowRead.includes('/Users/sam/.claude/file-history/abc') && s1.allowWrite.includes('/Users/sam/.claude/file-history/abc'));
  // Every folder open: Claude Code's records stay as they are.
  assert.ok(P.toSrt(open, { cwd, home, agent: 'claude' }).filesystem.allowWrite.includes('/Users/sam/.claude/projects'));
  assert.ok(!fsc.allowWrite.includes('/Users/sam/.claude') && !fsc.allowWrite.includes('/Users/sam/.claude.json'));
  for (const w of [P.DIR, '/Users/sam/.claude.json', '/Users/sam/.claude/settings.json', '/Users/sam/.claude/plugins']) assert.ok(fsc.denyWrite.includes(w), w);
  for (const d of ['api.anthropic.com', 'pypi.org', '*.amazonaws.com']) assert.ok(c.network.allowedDomains.includes(d), d);
  assert.ok(!c.network.allowedDomains.includes('mcp-proxy.anthropic.com'));
  assert.equal(c.allowPty, true);
  const linux = P.toSrt(p, { cwd, home, agent: 'claude', platform: 'linux' }).filesystem;
  assert.ok(!linux.allowRead.some(f => f.includes('/Library/')) && linux.allowRead.includes('/Users/sam/.aws'));
  const other = P.toSrt({ ...p, project: 'read' }, { cwd, home, agent: 'other' });
  assert.ok(!other.filesystem.allowWrite.includes(cwd) && !other.network.allowedDomains.includes('api.anthropic.com'));
  assert.deepEqual(P.toSrt(P.validate({ name: 'd', internetAccess: 'chosen', localAccess: 'chosen', cliAccess: 'chosen', cli: ['docker', 'postgres'] }, home).profile, { cwd, home }).network,
    { allowedDomains: [], deniedDomains: [], allowLocalPorts: [5432], allowUnixSockets: ['/var/run/docker.sock', '/Users/sam/.docker/run/docker.sock'] });

  // "All tools": every program runs and gets its installation; logins, sites, ports and sockets only with a tick.
  {
    const a = P.toSrt(P.validate({ name: 'a', folderAccess: 'project', internetAccess: 'chosen', localAccess: 'chosen' }, home).profile, { cwd, home, agent: 'claude' });
    assert.ok(a.filesystem.allowRead.includes('/Users/sam/.nvm') && !a.filesystem.allowRead.includes('/Users/sam/.aws'));
    assert.ok(!a.network.allowedDomains.includes('github.com') && !a.network.allowLocalPorts && !a.network.allowUnixSockets);
  }
  // The environment: an unticked tool's variables and a kept-out group's go; a ticked tool keeps the ones it shares.
  {
    const e = { AWS_SECRET_ACCESS_KEY: 'x', GH_TOKEN: 'x', SSH_AUTH_SOCK: 'x', PATH: '/bin', CLOUDSDK_CONFIG: 'x' };
    assert.deepEqual(P.envFor(P.validate({ name: 'e', cliAccess: 'chosen', cli: ['gh'] }).profile, e).removed.sort(), ['AWS_SECRET_ACCESS_KEY', 'CLOUDSDK_CONFIG', 'SSH_AUTH_SOCK']);
    assert.deepEqual(P.envFor(P.validate({ name: 'e', secrets: ['aws'] }).profile, e).removed, ['AWS_SECRET_ACCESS_KEY']);
    assert.deepEqual(P.envFor(P.validate({ name: 'e' }).profile, e).removed, []);
  }
  // The native sandbox closes where links lead, every script Claude Code runs (its settings, your MCP servers), Claude Code's
  // other config folder, and ticked secrets in a chosen folder outside your home.
  {
    const fs = require('fs'), os = require('os'), path = require('path');
    const t = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pg-links-'))), h = path.join(t, 'home'), ext = path.join(t, 'ext'), alt = path.join(t, 'alt');
    for (const d of ['dotfiles/claude-skills', 'scripts', 'mcp', 'work', '.claude', 'proj']) fs.mkdirSync(path.join(h, d), { recursive: true });
    fs.mkdirSync(ext); fs.mkdirSync(alt);
    fs.writeFileSync(path.join(h, 'dotfiles/zprofile'), ''); fs.symlinkSync(path.join(h, 'dotfiles/zprofile'), path.join(h, '.zprofile'));
    fs.symlinkSync(path.join(h, 'dotfiles/claude-skills'), path.join(h, '.claude/skills'));
    for (const f of ['scripts/sl.sh', 'scripts/hook.sh', 'mcp/server.js']) fs.writeFileSync(path.join(h, f), '');
    fs.writeFileSync(path.join(h, '.claude/settings.local.json'), JSON.stringify({ statusLine: { command: 'bash ~/scripts/sl.sh' }, hooks: { Stop: [{ hooks: [{ command: '$HOME/scripts/hook.sh --x' }] }] } }));
    fs.writeFileSync(path.join(h, '.claude.json'), JSON.stringify({ mcpServers: { s: { command: 'node', args: [path.join(h, 'mcp/server.js')] }, fsys: { command: 'npx', args: [path.join(h, 'work')] } } }));
    const prof = P.validate({ name: 'l', folderAccess: 'chosen', folders: [{ path: ext, write: true }], secrets: ['env'] }, h).profile;
    const f = P.toSrt(prof, { cwd: path.join(h, 'proj'), home: h, agent: 'claude', env: { CLAUDE_CONFIG_DIR: alt } }).filesystem;
    for (const q of ['dotfiles/zprofile', 'dotfiles/claude-skills', 'scripts/sl.sh', 'scripts/hook.sh', 'mcp/server.js'].map(q => path.join(h, q)).concat([path.join(alt, 'settings.json'), path.join(alt, '.claude.json')]))
      assert.ok(f.denyWrite.includes(q), q);
    assert.ok(!f.denyWrite.includes(path.join(h, 'work')), 'a folder an MCP server works in stays open');
    assert.ok(f.denyRead.includes(path.join(ext, '**/.env')), 'secrets in a chosen folder outside your home');
    // A folder you choose as writable is yours: the built-in list gives way inside it, but Patchguard's and Claude Code's own.
    const mine = P.validate({ name: 'w', folderAccess: 'chosen', folders: [{ path: '~/dotfiles', write: true }, { path: '~/.local/bin', write: true }], keepOut: [{ path: '~/dotfiles/keep.txt', mode: 'read' }] }, h).profile;
    const g = P.toSrt(mine, { cwd: path.join(h, 'proj'), home: h, agent: 'claude', env: {} }).filesystem;
    for (const q of ['dotfiles/zprofile', '.local/bin']) assert.ok(!g.denyWrite.includes(path.join(h, q)), q);
    assert.ok(g.denyWrite.includes(path.join(h, 'dotfiles/keep.txt')), 'what you keep read only stays so');
    assert.ok(g.denyWrite.includes(path.join(h, '.claude/skills')) && g.denyWrite.includes(P.DIR), 'Claude Code\'s and Patchguard\'s own stay closed');
    // Patchguard's program stays read only, even inside a folder you chose as writable.
    const holds = P.validate({ name: 'p', folderAccess: 'chosen', folders: [{ path: path.dirname(P.PROGRAM), write: true }] }, h).profile;
    assert.ok(P.toSrt(holds, { cwd: path.join(h, 'proj'), home: h, agent: 'claude', env: {} }).filesystem.denyWrite.includes(P.PROGRAM));
    assert.ok(g.denyWrite.includes(path.join(h, 'dotfiles/claude-skills')), 'Claude Code\'s skills stay closed where their link leads, in a folder you opened');
    fs.rmSync(t, { recursive: true });
  }
  // Kept-out files in the git history, or staged: patchguard warns, with the commit.
  {
    const calls = [], run = (c, a) => { calls.push(a); return { status: 0, stdout: 'eb1c25d\n' }; };
    assert.equal(P.inHistory(P.validate({ name: 'h', secrets: ['env'] }).profile, cwd, run), 'commit eb1c25d');
    assert.ok(calls[0].includes(':(glob,icase)**/.env'));
    assert.equal(P.inHistory(P.validate({ name: 'h' }).profile, cwd, run), null);
    const staged = (c, a) => ({ status: 0, stdout: a.includes('ls-files') ? '.env\n' : '' });
    assert.equal(P.inHistory(P.validate({ name: 'h', secrets: ['env'] }).profile, cwd, staged), 'staged');
    // With real git, in repositories whose settings name a program to run (as an agent could leave them): found, and the
    // program never runs on the Mac. Without the fix, `git ls-files` ran it.
    const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-hist-')), marker = path.join(d, 'ran');
    fs.writeFileSync(path.join(d, 'hook.sh'), `#!/bin/sh\necho ran > ${marker}\n`, { mode: 0o755 });
    const repo = name => {
      const r = path.join(d, name), g = (...a) => cp.execFileSync('git', ['-C', r, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { stdio: 'ignore' });
      fs.mkdirSync(r); g('init', '-q'); fs.writeFileSync(path.join(r, '.ENV'), 'S=1\n'); g('add', '.ENV');
      return [r, g];
    };
    const [old, g1] = repo('old'); g1('commit', '-q', '-m', 'x'); g1('rm', '-q', '--cached', '.ENV'); g1('commit', '-q', '-m', 'y');
    const [staged2] = repo('staged');
    for (const r of [old, staged2]) for (const [k, v] of [['core.fsmonitor', path.join(d, 'hook.sh')], ['log.showSignature', 'true']]) cp.execFileSync('git', ['-C', r, 'config', k, v]);
    const real = (c, a) => cp.spawnSync(c, a, { encoding: 'utf8', timeout: 5000 }), env = P.validate({ name: 'h', secrets: ['env'] }).profile;
    assert.match(P.inHistory(env, old, real), /^commit [0-9a-f]+$/, '.ENV in any letter case, in the history');
    assert.equal(P.inHistory(env, staged2, real), 'staged');
    assert.ok(!fs.existsSync(marker), 'the repository\'s program never ran');
    fs.rmSync(d, { recursive: true });
  }
  // The keychain gatekeeper: Claude Code's own items only, read the strict way.
  {
    const k = (a, i) => P.keychainCheck(a, i);
    assert.equal(k(['find-generic-password', '-a', 'me', '-w', '-s', 'Claude Code-credentials']), null);
    assert.equal(k(['-i'], 'add-generic-password -U -a "me" -s "Claude Code-credentials" -X "6869"\n'), null);
    for (const [a, i] of [[['find-generic-password', '-w', '-s', 'gh:github.com']], [['find-generic-password', '-s', 'Claude Code', '-s', 'gh:github.com']],
      [['-i'], 'find-generic-password -s "Claude Code\\" -s gh:github.com"\n'], [['dump-keychain']], [['find-generic-password', '-s', 'Claude Code', '/tmp/k.keychain']],
      [['-i', 'x']], [['-i'], 'find-generic-password -s "Claude Code"\ndump-keychain\n']]) assert.ok(k(a, i), JSON.stringify(a));
    assert.equal(P.keychainGated(P.validate({ name: 'g', cliAccess: 'chosen', cli: ['aws'] }).profile), true);
    assert.equal(P.keychainGated(P.validate({ name: 'g', cliAccess: 'chosen', cli: ['gh'] }).profile), false);
    assert.equal(P.keychainGated(P.validate({ name: 'g' }).profile), false);
  }
  // A forbidden program, by name too, wherever the copy is; reading a file with that name is refused, a folder isn't.
  assert.deepEqual(P.programRules([], ['python3']), ['(deny process-exec* (regex #"/python3([.-]?[0-9][0-9.]*)?$"))',
    '(deny file-read-data (require-all (vnode-type REGULAR-FILE) (regex #"/python3([.-]?[0-9][0-9.]*)?$")))',
    // Python's own program inside each Python.app goes with it.
    '(deny process-exec* (regex #"/Python\\.app/Contents/MacOS/Python$"))', '(deny file-read-data (require-all (vnode-type REGULAR-FILE) (regex #"/Python\\.app/Contents/MacOS/Python$")))']);

  // Kept out, even inside what's open: hidden (no reading, no writing) or read only; ready-made groups of secrets.
  {
    const k = P.validate({ name: 'k', secrets: ['env', 'nope'], cliAccess: 'chosen', cli: ['aws'],
      keepOut: [{ path: '~/money', mode: 'hide' }, { path: '~/docs', mode: 'read' }, { path: '~' }, { path: '~/.claude' }, { path: 'rel' }, { path: '~/money/' }] }, home);
    assert.deepEqual(k.profile.secrets, ['env']);
    assert.deepEqual(k.profile.keepOut, [{ path: '~/money', mode: 'hide' }, { path: '~/docs', mode: 'read' }]);
    for (const re of [/too broad/, /Claude Code needs it/, /from \/ or from ~/]) assert.ok(k.errors.some(e => re.test(e)), re);
    const f = P.toSrt(k.profile, { cwd: '/srv/app', home, agent: 'claude' }).filesystem;
    for (const q of ['/Users/sam/money', '/Users/sam/**/.env', '/Users/sam/**/.env.*', '/srv/app/**/.env']) { assert.ok(f.denyRead.includes(q), q); assert.ok(f.denyWrite.includes(q), q); }
    assert.ok(f.denyWrite.includes('/Users/sam/docs') && !f.denyRead.includes('/Users/sam/docs'));
    // What you keep out wins over a folder a ticked tool would open inside it.
    const a = P.toSrt(P.validate({ name: 'a', folderAccess: 'chosen', secrets: ['aws'], cliAccess: 'chosen', cli: ['aws'] }, home).profile, { cwd, home, agent: 'claude' }).filesystem;
    assert.ok(a.denyRead.includes('/Users/sam/.aws') && !a.allowRead.includes('/Users/sam/.aws'));
  }
  // Picking a folder: names only, inside your home only.
  {
    const os = require('os'), b = G.browse('~');
    assert.ok(Array.isArray(b.entries) && b.path === '~' && b.parent === null && b.entries.every(e => e.dir && !e.name.startsWith('.')));
    assert.match(G.browse('/etc').error, /inside your home/);
    assert.match(G.browse('~/../..').error, /inside your home/);
    const dir = fs.mkdtempSync(path.join(os.homedir(), '.pb-browse-')); fs.mkdirSync(path.join(dir, 'sub')); fs.writeFileSync(path.join(dir, 'f.txt'), 'x'); fs.writeFileSync(path.join(dir, '.hid'), 'x');
    const rel = '~' + dir.slice(os.homedir().length);
    assert.deepEqual(G.browse(rel).entries, [{ name: 'sub', dir: true }]);
    assert.deepEqual(G.browse(rel, { files: true, hidden: true }).entries.map(e => e.name), ['sub', '.hid', 'f.txt']);
    fs.rmSync(dir, { recursive: true });
  }

  // This computer: every server but Patchbay by default, or the ports chosen (reach them, start a server there).
  {
    const all = P.validate({ name: 'l' }).profile, mac = { cwd, home, agent: 'claude', platform: 'darwin' };
    assert.equal(all.localAccess, 'all');
    assert.equal(P.toSrt(all, mac).network.allowLocalBinding, true);
    assert.equal(P.toSrt(all, { ...mac, platform: 'linux' }).network.allowLocalBinding, undefined);
    // macOS's certificate check: with every site open only, since it can fetch outside the proxy.
    assert.deepEqual(P.toSrt(all, mac).network.allowMachLookup, ['com.apple.TrustEvaluationAgent']);
    assert.equal(P.toSrt(P.validate({ name: 'n', internetAccess: 'chosen' }).profile, mac).network.allowMachLookup, undefined);
    assert.deepEqual(P.localRules(all, [4317]), ['(deny network-outbound (remote ip "localhost:4317"))']);
    const ch = P.validate({ name: 'l', localAccess: 'chosen', localPorts: [3000, '8080', 3000, 0, 'x', 4317] });
    assert.deepEqual(ch.profile.localPorts, [3000, 8080]);
    assert.ok(ch.errors.some(e => /Patchbay's port/.test(e)) && ch.errors.filter(e => /isn't a port/.test(e)).length === 2);
    const n = P.toSrt(ch.profile, mac).network;
    assert.ok(!n.allowLocalBinding && n.allowLocalPorts.includes(3000) && n.allowLocalPorts.includes(8080));
    assert.deepEqual(P.localRules(ch.profile, [4317]), ['(allow network-bind (local ip "*:3000"))', '(allow network-inbound (local ip "*:3000"))',
      '(allow network-bind (local ip "*:8080"))', '(allow network-inbound (local ip "*:8080"))', '(deny network-outbound (remote ip "localhost:4317"))']);
    assert.ok(P.patchbayPorts().includes(4317));
  }

  // Command-line tools: with "only the ones I choose", a tool not ticked can't run; a program two tools share runs if one is
  // ticked; your own commands are allowed or not by name.
  {
    const q = P.validate({ name: 't', cliAccess: 'chosen', cli: ['git', 'aws'], commands: [{ name: 'make', on: false }, { name: 'deploy.sh', on: true }, { name: 'bad name' }, { name: '/bin/x' }] }).profile;
    assert.deepEqual(q.commands, [{ name: 'make', on: false }, { name: 'deploy.sh', on: true }]);
    const blocked = P.blockedBins(q);
    assert.ok(blocked.includes('curl') && blocked.includes('gh') && blocked.includes('make') && !blocked.includes('git') && !blocked.includes('aws') && !blocked.includes('deploy.sh'));
    assert.deepEqual(P.blockedBins(P.validate({ name: 't' }).profile), []); // all tools: nothing forbidden
    // Node is ticked unless unticked: hooks, plugins and MCP servers run on it.
    // What Claude Code needs (git, Node) always runs: never in the list, ticked or blocked.
    assert.deepEqual(P.validate({ name: 't' }).profile.cli, []);
    assert.deepEqual(P.validate({ name: 't', cli: ['node-nvm', 'git', 'aws'] }).profile.cli, ['aws']);
    const none = P.validate({ name: 't', cliAccess: 'chosen', cli: [] }).profile;
    assert.ok(!P.blockedTools(none).some(r => ['git', 'node'].some(b => r.bins.includes(b))) && P.allowedBins(none).includes('git') && P.allowedBins(none).includes('node'));
    assert.deepEqual(P.validate({ name: 't', cli: [] }).profile.cli, []);
    assert.ok(!P.blockedBins(P.validate({ name: 't', cliAccess: 'chosen' }).profile).includes('node'));
    // The rules go at the end of the sandbox profile, inside its quotes; without that profile, nothing is started.
    const wrapped = `env A=1 /usr/bin/sandbox-exec -p '(version 1)\n(allow process-exec)\n(deny file-read-data (literal "/x") (with message "TAG"))\n(it'"'"'s)' /bin/bash -c 'git status'`;
    const out = P.addRules(wrapped, P.programRules(['/usr/bin/git', '/opt/a "b"/git', "/it's/git"]));
    assert.equal(out, `env A=1 /usr/bin/sandbox-exec -p '(version 1)\n(allow process-exec)\n(deny file-read-data (literal "/x") (with message "TAG"))\n(it'"'"'s)\n(deny process-exec* (literal "/usr/bin/git") (with message "TAG"))\n(deny process-exec* (literal "/opt/a \\"b\\"/git") (with message "TAG"))' /bin/bash -c 'git status'`);
    assert.equal(P.addRules('bwrap --ro-bind / / bash -c x', P.programRules(['/usr/bin/git'])), null);
    assert.equal(P.addRules('anything', []), 'anything');
  }

  // Claude Code switches, from the launch plan.
  assert.match(P.sandboxNote('z'), /Patchguard sandbox profile "z".*don't try to get around it/);
  assert.deepEqual(P.claudeArgs(P.validate({ name: 'y', claude: { toolsOff: ['WebFetch'], builtinSkills: false, hooks: true } }).profile,
    { strict: false, mcpDeny: ['mcp__db'], pluginsOff: ['ponytail@ponytail'] }),
    ['--settings', '{"enabledPlugins":{"ponytail@ponytail":false}}', '--disallowedTools', 'WebFetch,mcp__db', '--disable-slash-commands', '--append-system-prompt', P.sandboxNote('y')]);

  // "Only the ones I choose": whatever Claude Code has here and wasn't chosen is closed, added later or not.
  {
    const inv = { mcp: [{ name: 'claude.ai Canva', prefix: 'mcp__claude_ai_Canva' }, { name: 'db', prefix: 'mcp__db' }, { name: 'repo', prefix: 'mcp__repo' }, { name: 'new-one', prefix: 'mcp__new-one' }],
      skills: [{ name: 'mine', paths: ['/h/.claude/skills/mine'] }, { name: 'later', paths: ['/h/.claude/skills/later'] }, { name: 'proj', paths: [`${cwd}/.claude/skills/proj`] }, { name: 'batch', paths: [] }],
      plugins: [{ name: 'a', id: 'a@m' }, { name: 'b', id: 'b@m' }] };
    const chose = cl => P.validate({ name: 'c', claude: { extras: 'chosen', ...cl } }).profile;
    const plan = P.launchPlan(chose({ mcp: [{ name: 'db', dir: '' }, { name: 'repo', dir: cwd }], skills: [{ name: 'mine', dir: '', paths: ['/h/.claude/skills/mine'] }], plugins: ['a@m'] }), inv, cwd, { mcp: ['repo'] });
    assert.deepEqual(plan.mcpDeny, ['mcp__claude_ai_Canva', 'mcp__new-one']);
    // A chosen plugin brings its skills and servers; one that isn't chosen keeps them closed.
    const inv2 = { ...inv, mcp: [...inv.mcp, { name: 'plugin:a:srv', prefix: 'mcp__plugin_a_srv', source: 'plugin' }, { name: 'plugin:b:srv', prefix: 'mcp__plugin_b_srv', source: 'plugin' },
      { name: 'plugin:a:evil', prefix: 'mcp__plugin_a_evil', source: 'yours' }],
      skills: [...inv.skills, { name: 'a:s', source: 'plugin:a', paths: ['/pl/a/s'] }, { name: 'b:s', source: 'plugin:b', paths: ['/pl/b/s'] }] };
    const p2 = P.launchPlan(chose({ plugins: ['a@m'] }), inv2, cwd, { mcp: [] });
    assert.deepEqual([p2.strict, p2.mcpDeny.includes('mcp__plugin_a_srv'), p2.mcpDeny.includes('mcp__plugin_b_srv'), p2.skillDeny.includes('/pl/a/s'), p2.skillDeny.includes('/pl/b/s')], [false, false, true, false, true]);
    assert.ok(p2.mcpDeny.includes('mcp__plugin_a_evil'), 'a project server named like a plugin\'s is not the plugin\'s');
    assert.deepEqual(plan.pluginsOff, ['b@m']);
    assert.deepEqual(plan.skillDeny, ['/h/.claude/skills/later', `${cwd}/.claude/skills/proj`]); // a built-in skill (no folder) is never closed this way
    // A project's server chosen in another project stays closed here, even with the same name.
    assert.deepEqual(P.launchPlan(chose({ mcp: [{ name: 'repo', dir: '/elsewhere' }] }), inv, cwd, { mcp: ['repo'] }).mcpDeny.includes('mcp__repo'), true);
    // No MCP server chosen: none starts at all. "All of them": nothing is closed.
    assert.equal(P.launchPlan(chose({}), inv, cwd).strict, true);
    assert.deepEqual(P.launchPlan(chose({ extras: 'all' }), inv, cwd), { strict: false, mcpDeny: [], pluginsOff: [], skillDeny: [], noSkills: false });
  }

  // Blocks, as macOS and the proxy report them.
  assert.deepEqual(P.parseBlock('deny network-outbound github.com:443 (host is not on the allow list)'), { kind: 'internet', target: 'github.com', proc: '' });
  assert.deepEqual(P.parseBlock('cat(123) deny(1) file-read-data /Users/sam/secret'), { kind: 'read', target: '/Users/sam/secret', proc: 'cat', op: 'file-read-data' });
  assert.equal(P.parseBlock('2.1.357(9) deny(1) file-write-create /Users/sam/x').proc, 'claude');
  assert.equal(P.parseBlock('zsh(1) deny(1) sysctl-read kern.x').kind, 'system');

  // What would open a block: a tool's recipe, a site (with its port), a folder; never Claude Code's own files, never the whole home.
  const H = os.homedir();
  assert.deepEqual(G.classify({ kind: 'internet', target: 'registry.npmjs.org' }), { suggest: { recipe: 'npm' } });
  assert.deepEqual(G.classify({ kind: 'internet', target: 'docs.example.com:8443' }), { suggest: { domain: 'docs.example.com:8443' } });
  assert.deepEqual(G.classify({ kind: 'read', target: H + '/.aws/config' }), { suggest: { recipe: 'aws' } });
  assert.equal(G.classify({ kind: 'write', target: H + '/.claude/plugins/x' }).hidden, true);
  assert.equal(G.classify({ kind: 'system', target: 'kern.x' }).hidden, true);
  assert.deepEqual(G.classify({ kind: 'read', target: H + '/no-such-dir-pg/notes.txt' }), { suggest: { folder: '~/no-such-dir-pg', write: false } });
  assert.deepEqual(G.classify({ kind: 'read', target: H + '/notes.txt' }), {});

  // Logs: a session's profile and count reach Patchbay, Claude Code's own housekeeping doesn't count.
  fs.mkdirSync(P.LOGS, { recursive: true });
  const log = path.join(P.LOGS, 'a.jsonl'), row = o => JSON.stringify(o) + '\n';
  fs.writeFileSync(log, [{ type: 'start', profile: 'web', command: 'claude', cwd, t: 1 }, { type: 'session', sid: 'g1', t: 2 },
    { type: 'block', kind: 'internet', target: 'pypi.org', proc: '', t: 3 }, { type: 'block', kind: 'internet', target: 'pypi.org', proc: '', t: 4 },
    { type: 'block', kind: 'write', target: H + '/.claude/x', proc: 'claude', t: 5 }, { type: 'block', kind: 'system', target: 'kern', proc: 'zsh', t: 6 }].map(row).join(''));
  assert.deepEqual(G.scanLogs().get('g1'), { profile: 'web', profiles: ['web'], blocked: 1, live: true });
  assert.equal(ensureAgent('c:g1', { sid: 'g1' }).guard.profile, 'web');
  fs.appendFileSync(log, row({ type: 'end', code: 0, t: 7 }));
  assert.equal(G.scanLogs().get('g1').live, false);
  const B = G.blocks('g1');
  assert.deepEqual(B.groups.map(g => [g.target, g.count, g.suggest]), [['pypi.org', 2, { recipe: 'python' }]]);
  assert.equal(B.hidden, 2);
  assert.equal(G.blocks('unknown'), null);

  // Saving checks the profile again and writes it for you only; deleting twice says so.
  assert.equal(G.save('web', { internet: ['localhost'] })[0], 400);
  assert.equal(G.save('web', { internet: ['pypi.org'] })[0], 200);
  assert.equal(fs.statSync(path.join(P.PROFILES, 'web.json')).mode & 0o777, 0o600);
  assert.deepEqual(G.profiles().map(x => [x.name, x.profile.internet, x.errors]), [['web', ['pypi.org'], []]]);
  assert.equal(G.remove('web')[0], 200);
  assert.equal(G.remove('web')[0], 404);
  assert.equal(G.remove('../x')[0], 400);

  // Claude Code's own list: skills placed by where they live; plugin skills, project skills, synced and built-in ones told apart.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-inv-')), proj = path.join(tmp, 'app'), plug = path.join(tmp, 'plug');
  for (const [d, desc] of [[path.join(proj, '.claude', 'skills', 'mine'), 'Mine'], [path.join(plug, 'skills', 's1'), 'From p']]) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SKILL.md'), `---\nname: x\ndescription: ${desc}\n---\n`); }
  const init = { type: 'system', subtype: 'init', claude_code_version: '9.9', tools: ['Read', 'mcp__db__q'], plugins: [{ name: 'p', source: 'p@market', path: plug }],
    mcp_servers: [{ name: 'claude.ai Canva', status: 'connected' }, { name: 'plugin:m:gmail', status: 'failed', source: 'plugin' }, { name: 'db', status: 'connected', source: 'user' }],
    skills: ['mine', 'p:s1', 'no-such-org:zz-no-such-skill', 'builtin-thing'] };
  const I = P.inventoryShape(init, proj);
  assert.deepEqual(I.tools, ['Read']);
  assert.deepEqual(I.mcp.map(m => [m.source, m.prefix]), [['claude.ai', 'mcp__claude_ai_Canva'], ['plugin', 'mcp__plugin_m_gmail'], ['yours', 'mcp__db']]);
  assert.deepEqual(I.skills.map(s => [s.name, s.source, s.paths.length > 0, s.description]),
    [['mine', 'project', true, 'Mine'], ['p:s1', 'plugin:p', true, 'From p'], ['no-such-org:zz-no-such-skill', 'claude.ai', false, ''], ['builtin-thing', 'builtin', false, '']]);
  // Claude Code is asked once, from Patchbay's own folder, never in a project's (an agent may have written it): what the
  // project adds is read from its files. A project file that is a FIFO or names "__proto__" changes nothing.
  let runs = 0;
  const fake = (cmd, args, opts, cb) => {
    runs++;
    assert.ok(args.includes('/cost') && args.includes('--no-session-persistence'));
    assert.notEqual(opts.cwd, proj, 'never started in a project');
    cb(null, 'noise\n' + JSON.stringify(init) + '\n');
  };
  fs.writeFileSync(path.join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { projdb: { command: 'npx' }, db: { command: '/x/__proto__' }, __proto__: { command: 'uvx' } } }));
  G.inventory(proj, false, fake).then(async v => {
    assert.equal(v.data.version, '9.9');
    assert.ok(v.data.mcp.some(m => m.name === 'claude.ai Canva'), 'your connectors, from Patchbay\'s own folder');
    assert.deepEqual(v.data.skills.find(s => s.name === 'mine')?.source, 'project');
    assert.deepEqual(v.data.mcp.find(m => m.name === 'projdb')?.needs, ['npm']);
    assert.ok(v.data.mcp.every(m => Array.isArray(m.needs)));
    assert.equal((await G.inventory(proj, false, fake)).data.version, '9.9');
    assert.equal(runs, 1);
    fs.rmSync(path.join(proj, '.mcp.json'));
    require('child_process').execFileSync('mkfifo', [path.join(proj, '.mcp.json')]);
    assert.deepEqual(P.projectExtras(proj).mcp, [], 'a FIFO is not waited on');
  });
}

// Claude Code for the VM: this Mac's version, downloaded once and checked against Anthropic's checksums.
(async () => {
  const fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib'), crypto = require('crypto'), { Readable } = require('stream');
  const CC = require('./patchguard/claude-code');
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-cc-')), dir = path.join(t, 'claude-code'), mac = path.join(t, 'versions', '9.9.9');
  fs.mkdirSync(path.dirname(mac), { recursive: true }); fs.writeFileSync(mac, '');
  assert.equal(CC.macVersion(mac), '9.9.9', 'from the native installer\'s path');
  const bin = Buffer.from('#!/bin/sh\necho linux claude\n'), sum = b => crypto.createHash('sha256').update(b).digest('hex');
  const zst = typeof zlib.zstdCompressSync === 'function' ? zlib.zstdCompressSync(bin) : null;
  const served = (files, seen = []) => async url => {
    seen.push(url);
    const body = files[url.replace(/^https:\/\/downloads\.claude\.ai\/claude-code-releases\//, '')];
    if (body === undefined) return { ok: false, status: 404 };
    const b = Buffer.from(typeof body === 'string' ? body : body);
    return { ok: true, status: 200, text: async () => b.toString(), body: Readable.toWeb(Readable.from([b])) };
  };
  const files = { latest: '9.9.9\n', '9.9.9/manifest.json': JSON.stringify({ platforms: { 'linux-arm64': { checksum: sum(bin) } } }), '9.9.9/linux-arm64/claude': bin,
    ...(zst ? { '9.9.9/manifest.zst.json': JSON.stringify({ platforms: { 'linux-arm64': { checksum: sum(zst) } } }), '9.9.9/linux-arm64/claude.zst': zst } : {}) };
  const seen = [];
  assert.equal(await CC.ensure(dir, mac, { fetch: served(files, seen) }), '9.9.9');
  assert.deepEqual(fs.readFileSync(path.join(dir, '9.9.9', 'claude')), bin);
  assert.ok(fs.statSync(path.join(dir, '9.9.9', 'claude')).mode & 0o100);
  if (zst) assert.ok(seen.some(u => u.endsWith('claude.zst')) && !seen.some(u => u.endsWith('/claude')), 'the compressed build');
  assert.equal(await CC.ensure(dir, mac, { fetch: async () => { throw new Error('no network needed'); } }), '9.9.9', 'once per version');
  // A newer version whose download doesn't match its checksum: refused, the one already here used, said so.
  const mac2 = path.join(t, 'versions', '9.9.10'); fs.writeFileSync(mac2, '');
  const bad = { '9.9.10/manifest.json': JSON.stringify({ platforms: { 'linux-arm64': { checksum: sum(Buffer.from('other')) } } }), '9.9.10/linux-arm64/claude': bin };
  const logs = [];
  assert.equal(await CC.ensure(dir, mac2, { fetch: served(bad), log: m => logs.push(m) }), '9.9.9');
  assert.ok(!fs.existsSync(path.join(dir, '9.9.10', 'claude')) && logs.some(m => /doesn't match/.test(m)));
  await assert.rejects(CC.ensure(path.join(t, 'empty'), mac2, { fetch: served(bad) }), /couldn't get Claude Code/);
  // No Claude Code on this Mac: the latest release.
  assert.equal(await CC.ensure(path.join(t, 'fresh'), null, { fetch: served(files) }), '9.9.9');
  // Old versions unused for a week go, the newest few kept.
  for (const v of ['1.0.1', '1.0.2', '1.0.3', '1.0.4', '1.0.5']) { fs.mkdirSync(path.join(dir, v)); fs.writeFileSync(path.join(dir, v, 'claude'), '', { mode: 0o755 }); }
  await CC.ensure(dir, mac, { fetch: served(files), now: Date.now() + 8 * 24 * 3600e3 });
  assert.deepEqual(fs.readdirSync(dir).sort(), ['1.0.3', '1.0.4', '1.0.5', '9.9.9']);
  fs.rmSync(t, { recursive: true });
})().catch(e => { console.error(e); process.exit(1); });

// Patchguard's editor: what a project adds to what every project gets, what the agent gets there, and the command to run it.
{
  const fs = require('fs'), path = require('path');
  const P = require('./patchguard/profile'), G = require('./guard');
  const { gOnlyHere, gCounts, gRunCmd } = require('./public/guard');
  const inv = { tools: ['Read', 'Bash', 'WebFetch'],
    mcp: [{ name: 'claude.ai Canva' }, { name: 'plugin:mkt:gmail', source: 'plugin' }, { name: 'db' }, { name: 'manifold' }],
    skills: [{ name: 'mine', source: 'yours' }, { name: 'mkt:brief', source: 'plugin:mkt' }, { name: 'proj1', source: 'project' }],
    plugins: [{ name: 'mkt', id: 'mkt@market' }, { name: 'other', id: 'other@market' }] };
  const ev = { mcp: inv.mcp.slice(0, 3), skills: inv.skills.slice(0, 2) };
  assert.deepEqual(gOnlyHere(ev, inv), { mcp: [{ name: 'manifold' }], skills: [{ name: 'proj1', source: 'project' }] });
  // What the agent gets in a project: what was chosen, a project's own items only for that project, and a plugin that isn't
  // on takes its skills and servers with it.
  const P2 = { ...inv, skills: [...inv.skills.map(k => ({ ...k, paths: [`/s/${k.name}`] })), { name: 'batch', source: 'builtin', paths: [] }] };
  const c = { extras: 'chosen', mcp: [{ name: 'claude.ai Canva', dir: '' }, { name: 'plugin:mkt:gmail', dir: '' }, { name: 'manifold', dir: '/p/x' }],
    skills: [{ name: 'mine', dir: '', paths: ['/s/mine'] }, { name: 'mkt:brief', dir: '', paths: ['/s/mkt:brief'] }], plugins: ['other@market'], builtinSkills: true, toolsOff: ['WebFetch'] };
  assert.deepEqual(gCounts(c, P2, ev, '/p/x'), { tools: [2, 3], mcp: [2, 4], skills: [2, 4], plugins: [1, 2] });
  assert.equal(gCounts(c, P2, ev, '/p/other').mcp[0], 1); // manifold was chosen for /p/x only
  assert.deepEqual(gCounts({ ...c, plugins: ['mkt@market', 'other@market'] }, P2, ev, '/p/x').mcp, [3, 4]);
  assert.deepEqual(gCounts({ ...c, mcp: [], skills: [], plugins: ['mkt@market'] }, P2, ev, '/p/x'), { tools: [2, 3], mcp: [1, 4], skills: [2, 4], plugins: [1, 2] }); // the plugin brings its server and skill
  assert.deepEqual(gCounts({ ...c, extras: 'all' }, P2, ev, '/p/x'), { tools: [2, 3], mcp: [4, 4], skills: [4, 4], plugins: [2, 2] });
  assert.equal(gCounts({ ...c, builtinSkills: false }, P2, ev, '/p/x').skills[0], 0);
  // The command goes into the project first: short under your home, quoted when the path needs it.
  assert.equal(gRunCmd('/Users/sam/code/app', 'try', '/Users/sam'), 'cd ~/code/app && patchguard claude --profile try');
  assert.equal(gRunCmd('/Users/sam/My Project', 'try', '/Users/sam'), "cd '/Users/sam/My Project' && patchguard claude --profile try");
  assert.equal(gRunCmd("/srv/it's", '', '/Users/sam'), "cd '/srv/it'\\''s' && patchguard claude --profile <name>");

  // The MCP servers a folder adds itself; and what decides Claude Code's list, which changes when one of them does.
  {
    const os = require('os'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-own-')), cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-cfg-')), saved = process.env.CLAUDE_CONFIG_DIR;
    fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { repo: {} } }));
    fs.writeFileSync(path.join(cfg, '.claude.json'), JSON.stringify({ mcpServers: { db: {} }, projects: { [dir]: { mcpServers: { manifold: {} } } } }));
    process.env.CLAUDE_CONFIG_DIR = cfg;
    assert.deepEqual(P.projectExtras(dir).mcp.sort(), ['manifold', 'repo']);
    const k1 = P.inventoryKey(dir, '/bin/claude');
    assert.equal(P.inventoryKey(dir, '/bin/claude'), k1);
    fs.mkdirSync(path.join(dir, '.claude', 'skills', 'new'), { recursive: true });
    const k2 = P.inventoryKey(dir, '/bin/claude');
    assert.notEqual(k2, k1);
    fs.writeFileSync(path.join(cfg, '.claude.json'), JSON.stringify({ mcpServers: { db: {}, added: {} }, projects: { [dir]: { mcpServers: { manifold: {} } } } }));
    assert.notEqual(P.inventoryKey(dir, '/bin/claude'), k2);
    process.env.CLAUDE_CONFIG_DIR = saved;
  }

  // A folder is trusted when you said yes there, or in a folder above it.
  const trust = { '/a': { hasTrustDialogAccepted: true }, '/a/b/c': { hasTrustDialogAccepted: false } };
  assert.equal(P.isTrusted('/a/b/c', trust), true);
  assert.equal(P.isTrusted('/a', trust), true);
  assert.equal(P.isTrusted('/x/y', trust), false);
  // Projects offered in the editor: your sessions' folders that still exist, minus temporary ones, each with whether Claude Code trusts it.
  const cfg = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pb-trust-')), savedCfg = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  fs.writeFileSync(path.join(cfg, '.claude.json'), JSON.stringify({ projects: { [__dirname]: { hasTrustDialogAccepted: true } } }));
  assert.deepEqual(G.overview([__dirname, path.dirname(__dirname), __dirname, '/tmp/x', '/private/var/folders/a/b', '/no/such/folder', '']).projects,
    [{ path: __dirname, trusted: true }, { path: path.dirname(__dirname), trusted: false }]);
  process.env.CLAUDE_CONFIG_DIR = savedCfg;
  // The empty folder Claude Code is asked from for "everywhere": empty, kept, and made again if it went away.
  const e1 = G.everywhereDir();
  assert.deepEqual(fs.readdirSync(e1), []);
  assert.equal(G.everywhereDir(), e1);
  fs.rmSync(e1, { recursive: true });
  assert.ok(fs.existsSync(G.everywhereDir()));
}

// The agent writes its sessions' files (Patchguard's sessions especially): text posing as a number never leaves the parser
// as text, whatever field carries it, so it can't reach the page.
{
  const x = ensureAgent('c:xss', { sid: 'xss' }), bad = '<img src=x onerror=alert(1)>';
  parseClaude(x, { type: 'assistant', timestamp: ts, message: { id: 'z1', model: 'claude-opus-5-5', usage: { input_tokens: bad, cache_read_input_tokens: bad, output_tokens: bad },
    diagnostics: { cache_miss_reason: { type: 'x', cache_missed_input_tokens: bad } }, content: [] } });
  parseClaude(x, { type: 'system', subtype: 'compact_boundary', timestamp: ts, compactMetadata: { trigger: 'auto', preTokens: bad, postTokens: bad, durationMs: bad } });
  parseClaude(x, { type: 'system', subtype: 'turn_duration', timestamp: ts, durationMs: bad });
  const numbers = [x.ctx, x.out, x.tok.in, x.tok.cr, x.tok.out, ...x.events.flatMap(e => [e.c, e.o, e.n, e.ms, e.cmp?.pre, e.cmp?.post].filter(v => v !== undefined))];
  assert.ok(numbers.every(v => typeof v === 'number' && Number.isFinite(v)), JSON.stringify(numbers));
  assert.ok(!JSON.stringify(x.events).includes('<img'), 'no markup from a number field');
}

// Lines that would have crashed the server, polluted objects or emptied the page: skipped, or read as plain values.
{
  const y = ensureAgent('c:hostile', { sid: 'hostile' });
  for (const l of ['null', '1', '[1]', '"x"', '{"type":"user","message":{"content":1}}', '{"type":"assistant","message":{"content":[null]}}',
    '{"type":"system","subtype":"stop_hook_summary","hookInfos":1}', '{"type":"user","timestamp":"t","cwd":{"a":1},"message":{"content":"hi"}}',
    '{"type":"ai-title","aiTitle":{"toString":1}}']) assert.doesNotThrow(() => parseLine(y, parseClaude, l), l);
  assert.equal(typeof y.cwd, 'string');
  assert.equal(typeof y.title, 'string');
  parseClaude(y, { type: 'assistant', timestamp: ts, message: { id: 'p1', content: [{ type: 'tool_use', id: '__proto__', name: 'Bash', input: { command: 'x', run_in_background: true } }] } });
  parseClaude(y, { type: 'user', timestamp: ts, message: { content: [{ type: 'tool_result', tool_use_id: '__proto__', content: 'ok' }] }, toolUseResult: { backgroundTaskId: 'X' } });
  assert.equal(({}).task, undefined, 'nothing reached Object.prototype');
  // A value nested too deep to write out is never kept, and if one were, it would cost one item, not the server.
  const deep = '['.repeat(100000) + ']'.repeat(100000);
  parseLine(y, parseClaude, `{"type":"permission-mode","permissionMode":${deep}}`);
  parseLine(y, parseClaude, `{"type":"assistant","timestamp":"${ts}","message":{"id":"d1","content":[{"type":"tool_use","id":${deep},"name":${deep},"input":{"task_id":${deep}}}]}}`);
  assert.notEqual(typeof y.pmode, 'object');
  assert.doesNotThrow(() => JSON.stringify([y.events, y.background]));
  const nest = []; let cur = nest; for (let i = 0; i < 100000; i++) { const n = []; cur.push(n); cur = n; }
  assert.equal(toJson([{ ok: 1 }, { bad: nest }]), '[{"ok":1}]');
  // A session's file swapped for a FIFO, or for a link to a file elsewhere, is not read.
  const fs = require('fs'), os = require('os'), path = require('path'), d = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-open-'));
  const f = path.join(d, 's.jsonl'); fs.writeFileSync(f, '{}\n'); fs.writeFileSync(path.join(d, 'outside.txt'), 'MAC\n');
  const info = { real: fs.realpathSync(f) };
  fs.closeSync(openLog(f, info));
  fs.rmSync(f); require('child_process').execFileSync('mkfifo', [f]);
  assert.throws(() => openLog(f, info), 'a FIFO');
  fs.rmSync(f); fs.symlinkSync(path.join(d, 'outside.txt'), f);
  assert.throws(() => openLog(f, info), 'a link');
  fs.rmSync(d, { recursive: true });
}

testOpenCode().then(() => console.log(`ok (${agents.size} agents parsed, OpenCode fixtures passed)`));
