import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createServer } from '../server.mjs';

test('k6 envia requisição autenticada sem gravar valores sensíveis', { skip: spawnSync('k6', ['version']).status !== 0 }, async t => {
  let observed;
  const target = http.createServer((req, res) => {
    let body = ''; req.on('data', chunk => { body += chunk; });
    req.on('end', () => { observed ||= { authorization: req.headers.authorization, key: req.headers['x-api-key'], type: req.headers['content-type'], body }; setTimeout(() => { res.writeHead(200); res.end('ok'); }, 10); });
  });
  await new Promise(resolve => target.listen(0, '127.0.0.1', resolve)); t.after(() => target.close());
  const server = createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const input = { url: `http://127.0.0.1:${target.address().port}/`, method: 'POST', environment: 'teste local', production: false, vus: 1, duration: 1, ramp: 0, p95: 5000, errorPct: 100, token: 'token-ficticio-123', headers: [{ name: 'X-Api-Key', value: 'chave-ficticia-456' }], jsonBody: '{"senha":"corpo-ficticio-789"}' };
  const response = await fetch(`${base}/api/run`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  assert.equal(response.status, 201); const run = await response.json();
  const folder = fileURLToPath(new URL('../output/execucoes/', import.meta.url));
  t.after(async () => { await Promise.allSettled(['.json', '.js', '.summary.tmp'].map(ext => unlink(join(folder, `${run.id}${ext}`)))); });
  const script = await readFile(join(folder, `${run.id}.js`), 'utf8');
  for (const secret of ['token-ficticio-123', 'chave-ficticia-456', 'corpo-ficticio-789']) assert.ok(!script.includes(secret));
  let saved;
  for (let i = 0; i < 100; i++) { await new Promise(resolve => setTimeout(resolve, 100)); saved = (await (await fetch(`${base}/api/history`)).json()).find(r => r.id === run.id); if (saved) break; }
  assert.equal(saved?.status, 'concluído');
  assert.deepEqual(observed, { authorization: 'Bearer token-ficticio-123', key: 'chave-ficticia-456', type: 'application/json', body: input.jsonBody });
  const history = await readFile(join(folder, `${run.id}.json`), 'utf8');
  for (const secret of ['token-ficticio-123', 'chave-ficticia-456', 'corpo-ficticio-789']) assert.ok(!history.includes(secret));
});
