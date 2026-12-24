'use strict';
// Claude Code for Patchguard's VM: the same version as this Mac's, as its Linux build, downloaded once per version from
// Anthropic's releases and checked against the checksum in their manifest, as their own installer does. With no Claude
// Code on the Mac, the latest release. Kept in ~/.patchguard/claude-code/<version>/claude; the VM gets that folder read
// only, and Claude Code's own updates stay off there: they come from the Mac's.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib');
const { execFileSync } = require('child_process');
const { pipeline } = require('stream/promises');
const { Readable, Transform } = require('stream');

const BASE = 'https://downloads.claude.ai/claude-code-releases';
const PLATFORM = 'linux-arm64';
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/;
const SUM = /^[a-f0-9]{64}$/;
// Older versions go once unused for this long, the newest few kept anyway (a long session may still run one).
const UNUSED_MS = 7 * 24 * 3600e3, KEEP = 3;

// This Mac's version: from the native installer's path (…/versions/2.1.358), else from `claude --version`.
function macVersion(bin) {
  if (!bin) return null;
  let real = bin;
  try { real = fs.realpathSync(bin); } catch {}
  if (VERSION.test(path.basename(real)) && path.basename(path.dirname(real)) === 'versions') return path.basename(real);
  try {
    const v = /^(\S+) \(Claude Code\)/.exec(execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] }))?.[1];
    return v && VERSION.test(v) ? v : null;
  } catch { return null; }
}

const order = (a, b) => { const x = a.split(/[.-]/), y = b.split(/[.-]/); for (let i = 0; i < 3; i++) if (+x[i] !== +y[i]) return +x[i] - +y[i]; return a.localeCompare(b); };
const ready = f => { try { const s = fs.lstatSync(f); return s.isFile() && (s.mode & 0o111) !== 0; } catch { return false; } };
const cached = dir => { try { return fs.readdirSync(dir).filter(v => VERSION.test(v) && ready(path.join(dir, v, 'claude'))).sort(order); } catch { return []; } };
async function get(url, f) { const r = await f(url); if (!r.ok) throw new Error(`${url} answered ${r.status}`); return r; }
const hashing = () => { const h = crypto.createHash('sha256'); return { h, t: new Transform({ transform(c, _, cb) { h.update(c); cb(null, c); } }) }; };

// How far a download is, on one line of the terminal (nothing when it isn't one).
function counter(total, show) {
  let got = 0, last = 0;
  return new Transform({ transform(c, _, cb) {
    got += c.length;
    if (show && Date.now() - last > 500) { last = Date.now(); show(`${Math.round(got / 1e6)} of ${Math.round(total / 1e6)} MB`); }
    cb(null, c);
  } });
}

async function download(dir, v, f, show) {
  const m = JSON.parse(await (await get(`${BASE}/${v}/manifest.json`, f)).text())?.platforms?.[PLATFORM], sum = m?.checksum;
  if (!SUM.test(sum || '')) throw new Error(`Anthropic's manifest for ${v} lists no ${PLATFORM} build`);
  fs.mkdirSync(path.join(dir, v), { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, v, `.download-${process.pid}-${Date.now()}`), out = hashing();
  try {
    // Compressed (about a third of the size) when this Node can unpack it; checked before and after.
    let z = null;
    if (typeof zlib.createZstdDecompress === 'function') {
      try { z = JSON.parse(await (await get(`${BASE}/${v}/manifest.zst.json`, f)).text())?.platforms?.[PLATFORM]; } catch {}
    }
    if (SUM.test(z?.checksum || '')) {
      const packed = hashing();
      await pipeline(Readable.fromWeb((await get(`${BASE}/${v}/${PLATFORM}/claude.zst`, f)).body), counter(+z.size || 0, show), packed.t, zlib.createZstdDecompress(), out.t, fs.createWriteStream(tmp, { mode: 0o700 }));
      if (packed.h.digest('hex') !== z.checksum) throw new Error('the download doesn\'t match Anthropic\'s checksum');
    } else {
      await pipeline(Readable.fromWeb((await get(`${BASE}/${v}/${PLATFORM}/claude`, f)).body), counter(+m.size || 0, show), out.t, fs.createWriteStream(tmp, { mode: 0o700 }));
    }
    if (out.h.digest('hex') !== sum) throw new Error('the download doesn\'t match Anthropic\'s checksum');
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, path.join(dir, v, 'claude'));
  } finally {
    fs.rmSync(tmp, { force: true });
    // A version folder left empty by a failed download goes (not one another download is filling).
    try { fs.rmdirSync(path.join(dir, v)); } catch {}
  }
}

// The version the VM runs, ready in `dir`: this Mac's (`bin`, its claude), else the latest release. Offline, the newest one
// already here, said so. Throws when there is none.
async function ensure(dir, bin, { fetch: f = fetch, log = () => {}, show, now = Date.now() } = {}) {
  let v = macVersion(bin);
  if (!v) {
    try { const t = (await (await get(`${BASE}/latest`, f)).text()).trim(); if (VERSION.test(t)) v = t; } catch {}
  }
  if (!v || !ready(path.join(dir, v, 'claude'))) {
    try {
      if (!v) throw new Error('no version found: Claude Code isn\'t on this Mac, and its latest release couldn\'t be asked');
      log(`getting Claude Code ${v} for the VM (once for this version)…`);
      await download(dir, v, f, show);
    } catch (e) {
      const have = cached(dir).pop();
      if (!have) throw new Error(`couldn't get Claude Code for the VM: ${e.message}. Check the internet connection, then try again.`);
      log(`couldn't get Claude Code ${v || ''} (${e.message}): the VM runs ${have}, the newest one here.`);
      v = have;
    }
  }
  try { fs.writeFileSync(path.join(dir, v, 'used'), ''); } catch {}
  const others = cached(dir).filter(x => x !== v);
  for (const old of others.slice(0, Math.max(0, others.length - KEEP))) {
    let used = 0;
    try { used = fs.statSync(path.join(dir, old, 'used')).mtimeMs; } catch {}
    if (now - used > UNUSED_MS) fs.rmSync(path.join(dir, old), { recursive: true, force: true });
  }
  return v;
}

module.exports = { ensure, macVersion, VERSION, PLATFORM };
