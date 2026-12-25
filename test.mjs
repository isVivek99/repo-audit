// Self-test: runs the server against a throwaway HOME, so it never touches your real files.  node test.mjs
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const home = mkdtempSync(join(tmpdir(), 'repo-audit-'));
const repo = join(home, 'code', 'proj');
mkdirSync(join(repo, 'node_modules'), { recursive: true });
const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo });
git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'first');

const PORT = 4500 + Math.floor(Math.random() * 400), U = `http://127.0.0.1:${PORT}`;
const srv = spawn(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'server.mjs')], {
  env: { ...process.env, HOME: home, PORT, XDG_DATA_HOME: join(home, '.local/share'), XDG_CACHE_HOME: join(home, '.cache') }, stdio: 'ignore' });
try {
  let html; for (let i = 0; i < 50 && !html; i++) { try { html = await (await fetch(U + '/')).text(); } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const token = html.match(/TOKEN='([a-f0-9]+)'/)[1];
  const api = async (path, body) => (await fetch(U + path, { method: body ? 'POST' : 'GET', headers: { 'x-token': token, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).json();

  assert.equal((await fetch(U + '/api/repos')).status, 401, 'missing token is rejected');
  const { repos } = await api('/api/repos');
  assert.deepEqual(repos.map((r) => r.abs), [repo], 'finds the repo');
  assert.equal((await api('/api/trash', { paths: ['/etc'], what: 'repo' }))[0].error.startsWith('Not in the scanned list'), true, 'refuses paths outside the scan');

  const [t] = await api('/api/trash', { paths: [repo], what: 'repo' });
  assert.ok(t.trashed && !existsSync(repo) && existsSync(t.trashed), 'repo moved to the Trash');
  if (process.platform === 'linux') assert.equal(readdirSync(join(home, '.local/share/Trash/info')).length, 1, 'wrote .trashinfo');
  const [r] = await api('/api/restore', { items: [t.trashed] });
  assert.ok(r.restored && existsSync(repo), 'Undo restores it');
  console.log('ok: all checks passed on', process.platform);
} finally { srv.kill(); }
