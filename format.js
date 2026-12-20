'use strict';

const clip = (s, n = 4000) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + '…' : s; };
const oneLine = (s, n = 160) => clip(String(s ?? '').replace(/\s+/g, ' ').trim(), n);

function toolSummary(name, i) {
  if (!i || typeof i !== 'object') return oneLine(i);
  if (name === 'Agent' || name === 'Task') return oneLine(`${i.subagent_type || i.agent || 'agent'}: ${i.description || i.prompt || ''}`);
  const v = i.command ?? i.cmd ?? i.file_path ?? i.filePath ?? i.notebook_path ?? i.pattern ?? i.url ?? i.query ?? i.description ?? i.prompt ?? i.skill ?? i.path ?? i.name;
  return oneLine(Array.isArray(v) ? v.join(' ') : v ?? JSON.stringify(i));
}
// Shell calls carry a plain-language description written by the agent: show that, keep the command as detail.
function toolLine(name, input) {
  const shell = /^(Bash|PowerShell|Monitor|shell|exec_command|local_shell|container\.exec)$/i.test(name);
  const desc = shell && input?.description;
  const s = desc ? oneLine(desc) : toolSummary(name, input);
  const cmd = input?.command ?? input?.cmd;
  const command = Array.isArray(cmd) ? cmd.join(' ') : cmd;
  const line = desc ? { s, desc: 1 } : { s };
  if (shell && command && command !== s) line.d = clip(command, 2000);
  return line;
}

module.exports = { clip, oneLine, toolLine };
