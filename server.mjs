#!/usr/bin/env node
// repo-audit: find stale git repos, node_modules and tool caches, and move them to the Trash from a local page.
// Usage: node server.mjs [folder ...]   (default: your home folder)   ->   http://127.0.0.1:4378   (PORT=n to change)
// macOS and Linux. Plain Node 18+, git and du. No network access, no AI. Nothing is ever rm'd: "delete" = move to the Trash.
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createReadStream, readFileSync, writeFileSync, unlinkSync, mkdirSync, existsSync, renameSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { readdir, lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

if (!['darwin', 'linux'].includes(process.platform)) { console.error('repo-audit supports macOS and Linux only.'); process.exit(1); }
const mac = process.platform === 'darwin';
const run = promisify(execFile);
const home = homedir();
const here = dirname(fileURLToPath(import.meta.url));
const PORT = +process.env.PORT || 4378;
const roots = process.argv.length > 2 ? process.argv.slice(2).map((r) => resolve(r)) : [home];
const TOKEN = randomBytes(16).toString('hex');
const xdgData = process.env.XDG_DATA_HOME || join(home, '.local/share');
const xdgCache = process.env.XDG_CACHE_HOME || join(home, '.cache');

// ---- Trash: ~/.Trash on macOS, the freedesktop Trash (files/ + info/) on Linux so file managers can restore too ----
const trashRoot = mac ? join(home, '.Trash') : join(xdgData, 'Trash');
const trashFiles = mac ? trashRoot : join(trashRoot, 'files');
const undoLog = new Map(); // trashed path -> original path (in memory; Undo only works for this session)
function toTrash(src, label = basename(src)) {
  mkdirSync(trashFiles, { recursive: true });
  let name = label;
  if (existsSync(join(trashFiles, name))) name = `${label} ${Date.now()}`;
  const dest = join(trashFiles, name);
  try { renameSync(src, dest); } catch (e) {
    if (e.code === 'EXDEV') throw new Error('The Trash is on a different disk than this folder, so it cannot be moved from here.');
    throw e;
  }
  if (!mac) {
    mkdirSync(join(trashRoot, 'info'), { recursive: true });
    const when = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 19);
    writeFileSync(join(trashRoot, 'info', name + '.trashinfo'), `[Trash Info]\nPath=${encodeURI(src)}\nDeletionDate=${when}\n`);
  }
  undoLog.set(dest, src);
  return dest;
}

const sh = async (cmd, args, cwd) => {
  try { return (await run(cmd, args, { cwd, maxBuffer: 64e6 })).stdout.trim(); } catch (e) { return (e.stdout || '').trim(); }
};
const kb = (s) => Math.round((+s.split('\t')[0] || 0) / 1024);
const tilde = (p) => (p === home || p.startsWith(home + '/') ? '~' + p.slice(home.length) : p);

// ---- Repo discovery and inspection (pure Node walk, so it behaves the same on macOS and Linux) ----
const skip = new Set(['node_modules', 'Library', '.Trash', '.cache', '.npm', '.pnpm-store', '.cargo', '.rustup', '.gradle', 'Pods', '.next', '.astro', 'dist', 'build', '.venv', 'venv', 'snap']);

async function findRepos(dir, depth, out) {
  let ents; try { ents = await readdir(dir, { withFileTypes: true }); } catch { return; }
  if (ents.some((e) => e.name === '.git')) { out.push(dir); return; } // nested repos/submodules are part of this one
  if (depth <= 0) return;
  for (const e of ents) {
    const p = join(dir, e.name);
    if (e.isDirectory() && !skip.has(e.name) && p !== trashRoot) await findRepos(p, depth - 1, out);
  }
}

// newest file edit in the working tree = the last time you actually touched it
async function newest(dir, depth) {
  let ents; try { ents = await readdir(dir, { withFileTypes: true }); } catch { return 0; }
  const times = await Promise.all(ents.map(async (e) => {
    const p = join(dir, e.name);
    if (e.isFile()) { try { return (await lstat(p)).mtimeMs / 1000; } catch { return 0; } }
    if (e.isDirectory() && depth > 0 && e.name !== 'node_modules' && e.name !== '.git') return newest(p, depth - 1);
    return 0;
  }));
  return Math.max(0, ...times);
}

async function inspect(path) {
  const [last, status, ahead, remote, size, nm, branch, touched] = await Promise.all([
    sh('git', ['log', '-1', '--format=%ct|%s'], path),
    sh('git', ['status', '--porcelain'], path),
    sh('git', ['rev-list', '--count', '@{u}..HEAD'], path),
    sh('git', ['remote', 'get-url', 'origin'], path),
    sh('du', ['-sk', path]),
    sh('du', ['-sk', join(path, 'node_modules')]),
    sh('git', ['rev-parse', '--abbrev-ref', 'HEAD'], path),
    newest(path, 3),
  ]);
  const [ts, ...msg] = last.split('|');
  return {
    path: tilde(path), abs: path, name: basename(path), branch, remote,
    commit: +ts || 0, touched, msg: msg.join('|'),
    dirty: status ? status.split('\n').length : 0, ahead: +ahead || 0,
    mb: kb(size), nmMb: kb(nm),
    managed: /\/\.[^/]+\//.test(path.startsWith(home) ? path.slice(home.length) : ''), // inside a dot-folder such as ~/.tool/..., usually installed by a tool
    self: here.startsWith(path + '/'),
  };
}

let repos = new Map(); // abs -> info, also the allowlist for every destructive call
async function scan() {
  const found = [];
  for (const r of roots) await findRepos(r, 5, found);
  const list = [...new Set(found)];
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: 6 }, async () => { while (i < list.length) out.push(await inspect(list[i++])); }));
  repos = new Map(out.map((r) => [r.abs, r]));
  return out;
}

function act(items, what) {
  return items.map((p) => {
    const r = repos.get(p);
    if (!r) return { path: p, error: 'Not in the scanned list. Rescan first.' };
    if (r.self) return { path: p, error: 'This tool runs from this repo, so it will not trash it.' };
    const target = what === 'node_modules' ? join(p, 'node_modules') : p;
    if (!existsSync(target)) return { path: p, error: 'Already gone.' };
    try {
      const dest = toTrash(target, what === 'node_modules' ? `${r.name} node_modules` : r.name);
      if (what === 'repo') repos.delete(p); else r.nmMb = 0;
      return { path: p, trashed: dest };
    } catch (e) { return { path: p, error: e.message }; }
  });
}

function restore(items) {
  return items.map((dest) => {
    const orig = undoLog.get(dest);
    if (!orig || !existsSync(dest)) return { path: dest, error: 'Cannot restore (moved or session restarted).' };
    if (existsSync(orig)) return { path: orig, error: 'Something already exists at the original path.' };
    try {
      renameSync(dest, orig); undoLog.delete(dest);
      if (!mac) try { unlinkSync(join(trashRoot, 'info', basename(dest) + '.trashinfo')); } catch {}
      return { path: orig, restored: true };
    } catch (e) { return { path: orig, error: e.message }; }
  });
}

// ---- Regenerable caches. Only the ones that exist on this machine are listed. uv has its own cleaner; the rest go to the Trash. ----
const mlib = (p) => join(home, 'Library/Caches', p);
const caches = [
  { id: 'uv', label: 'uv (Python packages)', path: process.env.UV_CACHE_DIR || join(xdgCache, 'uv'), note: 'Re-downloaded on next install. Prune keeps what is still in use.' },
  { id: 'pip', label: 'pip cache', path: mac ? mlib('pip') : join(xdgCache, 'pip'), note: 'Downloaded wheels; re-fetched on next install.' },
  { id: 'npm', label: 'npm cache', path: join(home, '.npm'), note: 'Package tarballs; re-downloaded as needed.' },
  { id: 'yarn', label: 'Yarn cache', path: mac ? mlib('Yarn') : join(xdgCache, 'yarn'), note: 'Package tarballs; re-downloaded as needed.' },
  { id: 'pnpm', label: 'pnpm store', path: mac ? join(home, 'Library/pnpm/store') : join(xdgData, 'pnpm/store'), note: 'Shared package store. Projects that link to it need a reinstall.' },
  { id: 'huggingface', label: 'Hugging Face models', path: process.env.HF_HOME || join(xdgCache, 'huggingface'), note: 'Downloaded models; re-fetched the next time a tool loads them.' },
  { id: 'playwright', label: 'Playwright browsers', path: mac ? mlib('ms-playwright') : join(xdgCache, 'ms-playwright'), note: 'Test browsers; reinstall with npx playwright install.' },
  ...(mac ? [{ id: 'homebrew', label: 'Homebrew downloads', path: mlib('Homebrew'), note: 'Bottle downloads; re-fetched on next install.' }] : []),
].filter((c) => existsSync(c.path));

const sizes = new Map(); // du over millions of cache files can take ~20s, so measure once and reuse
const cacheSize = async (c) => { const mb = kb(await sh('du', ['-sk', c.path])); sizes.set(c.id, mb); return mb; };
const cacheList = () => caches.map((c) => ({ ...c, path: tilde(c.path), mb: sizes.get(c.id) ?? null }));
// The server may be started with a minimal PATH, so look in the usual install spots too.
const uvBin = [...(process.env.PATH || '').split(':').filter(Boolean).map((d) => join(d, 'uv')),
  join(home, '.local/bin/uv'), join(home, '.cargo/bin/uv'), '/opt/homebrew/bin/uv', '/usr/local/bin/uv', '/usr/bin/uv'].find(existsSync);
async function cacheAct(id, mode) {
  const c = caches.find((x) => x.id === id);
  if (!c) return { error: 'Unknown cache.' };
  const before = await cacheSize(c);
  if (c.id === 'uv') {
    if (!uvBin) return { error: 'uv not found. Install it or run uv cache prune in a terminal.' };
    try { await run(uvBin, ['cache', mode === 'clean' ? 'clean' : 'prune'], { maxBuffer: 64e6, timeout: 30 * 60e3 }); }
    catch (e) { return { error: 'uv failed: ' + (e.stderr || e.message).trim().split('\n').pop() }; }
    return { freedMb: before - await cacheSize(c) };
  }
  try { toTrash(c.path, c.label); sizes.set(c.id, 0); return { freedMb: 0, trashedMb: before }; } catch (e) { return { error: e.message }; }
}

// ---- Skills (optional): ~/.claude/skills, ~/.codex/skills and the shared ~/.agents/skills. Removal = move to the Trash (undoable). ----
const skillRoots = [['Claude', join(home, '.claude/skills')], ['Codex', join(home, '.codex/skills')], ['Shared', join(home, '.agents/skills')]];

function describe(dir) {
  try {
    const lines = readFileSync(join(dir, 'SKILL.md'), 'utf8').split('\n').slice(0, 40);
    const i = lines.findIndex((l) => l.startsWith('description:'));
    if (i < 0) return '';
    let d = lines[i].slice(12).trim();
    if (/^[>|][-+]?$/.test(d)) { d = ''; for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]); j++) d += ' ' + lines[j].trim(); }
    return d.replace(/^["']|["']$/g, '').trim().slice(0, 220);
  } catch { return ''; }
}

async function jsonlFiles(dir, out = []) {
  let ents; try { ents = await readdir(dir, { withFileTypes: true }); } catch { return out; }
  await Promise.all(ents.map(async (e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) await jsonlFiles(p, out);
    else if (e.name.endsWith('.jsonl')) { try { const s = await lstat(p); out.push([p, s.size + ':' + s.mtimeMs]); } catch {} }
  }));
  return out;
}

const logsDir = join(home, '.claude/projects');
const logCache = new Map(); // file -> { sig, counts }; logs are append-only so unchanged files are never re-read
async function usage() {
  // Claude Code logs every Skill tool call. Other tools keep no such log, so without these logs usage is unknown (null), not zero.
  if (!existsSync(logsDir)) return null;
  const files = await jsonlFiles(logsDir);
  let i = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (i < files.length) {
      const [f, sig] = files[i++];
      if (logCache.get(f)?.sig === sig) continue;
      const counts = new Map();
      // Chunked read (latin1 = bytes, pattern is ASCII) so multi-GB logs never become one giant string.
      try {
        let tail = '';
        for await (const chunk of createReadStream(f, { encoding: 'latin1', highWaterMark: 4 << 20 })) {
          const text = tail + chunk;
          for (const x of text.matchAll(/"name":"Skill","input":\{"skill":"([^"]+)"/g)) { if (x.index + x[0].length <= tail.length) continue; const k = x[1].split(':').pop(); counts.set(k, (counts.get(k) || 0) + 1); }
          tail = text.slice(-120); // matches ending inside the old tail were already counted; skipped above
        }
      } catch {}
      logCache.set(f, { sig, counts });
    }
  }));
  const n = new Map();
  for (const { counts } of logCache.values()) for (const [k, v] of counts) n.set(k, (n.get(k) || 0) + v);
  return n;
}

async function scanSkills() {
  const uses = await usage(), by = new Map(), sizing = [];
  for (const [app, root] of skillRoots) {
    if (!existsSync(root)) continue;
    for (const f of readdirSync(root)) {
      if (f.startsWith('.')) continue;
      const abs = join(root, f);
      let st; try { st = lstatSync(abs); } catch { continue; }
      if (!st.isDirectory() && !st.isSymbolicLink()) continue;
      const link = st.isSymbolicLink(), target = link ? (() => { try { return realpathSync(abs); } catch { return null; } })() : null;
      const e = by.get(f) || { name: f, desc: '', installs: [], uses: uses ? uses.get(f) || 0 : null };
      const inst = { app, abs, path: tilde(abs), link, target: target && tilde(target), mb: 0 };
      if (!link) sizing.push(sh('du', ['-sk', abs]).then((o) => { inst.mb = Math.round((+o.split('\t')[0] || 0) / 1024 * 10) / 10; }));
      e.installs.push(inst);
      e.desc ||= describe(abs);
      by.set(f, e);
    }
  }
  await Promise.all(sizing);
  for (const e of by.values()) // a folder that another install links to must not be removed on its own
    for (const i of e.installs) i.protected = !i.link && e.installs.some((o) => o.link && o.target && realpathSync(i.abs) === realpathSync(o.abs));
  return [...by.values()];
}

async function skillTrash(name, apps) {
  const e = (await scanSkills()).find((x) => x.name === name);
  if (!e) return [{ name, error: 'Skill not found. Rescan.' }];
  return apps.map((app) => {
    const i = e.installs.find((x) => x.app === app);
    if (!i) return { name, app, error: 'Not installed there.' };
    if (i.protected) return { name, app, error: 'Other installs link to this folder. Remove those first.' };
    try { return { name, app, path: i.abs, trashed: toTrash(i.abs, `skill ${name} (${app})`) }; } catch (x) { return { name, app, error: x.message }; }
  });
}

// ---- HTTP ----
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const body = (req) => new Promise((ok) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => { try { ok(JSON.parse(s)); } catch { ok({}); } }); });

caches.forEach(cacheSize); // warm the size cache in the background
http.createServer(async (req, res) => {
  // Reject DNS-rebinding (Host) and cross-site POSTs (token) before anything else.
  if (!['127.0.0.1:' + PORT, 'localhost:' + PORT].includes(req.headers.host)) return json(res, 403, { error: 'bad host' });
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(readFileSync(join(here, 'ui.html'), 'utf8').replace('__TOKEN__', TOKEN));
  }
  if (req.method === 'GET' && url.pathname === '/how-it-works') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(readFileSync(join(here, 'how-it-works.html'))); }
  if (req.headers['x-token'] !== TOKEN) return json(res, 401, { error: 'bad token' });
  if (req.method === 'GET' && url.pathname === '/api/repos') return json(res, 200, { repos: url.searchParams.has('rescan') || !repos.size ? await scan() : [...repos.values()], now: Date.now() / 1000 });
  if (req.method === 'POST' && url.pathname === '/api/trash') { const b = await body(req); return json(res, 200, act(b.paths || [], b.what === 'node_modules' ? 'node_modules' : 'repo')); }
  if (req.method === 'POST' && url.pathname === '/api/restore') { const b = await body(req); return json(res, 200, restore(b.items || [])); }
  if (req.method === 'GET' && url.pathname === '/api/caches') { if (url.searchParams.has('refresh')) { sizes.clear(); caches.forEach(cacheSize); } return json(res, 200, cacheList()); }
  if (req.method === 'POST' && url.pathname === '/api/cache-size') { const b = await body(req); const c = caches.find((x) => x.id === b.id); return json(res, 200, { mb: c ? await cacheSize(c) : 0 }); }
  if (req.method === 'POST' && url.pathname === '/api/cache') { const b = await body(req); return json(res, 200, await cacheAct(b.id, b.mode)); }
  if (req.method === 'GET' && url.pathname === '/api/skills') return json(res, 200, await scanSkills());
  if (req.method === 'POST' && url.pathname === '/api/skill-trash') { const b = await body(req); return json(res, 200, await skillTrash(String(b.name), b.apps || [])); }
  json(res, 404, { error: 'not found' });
}).listen(PORT, '127.0.0.1', () => console.log(`repo-audit: http://127.0.0.1:${PORT}  (scanning ${roots.map(tilde).join(', ')})`));
