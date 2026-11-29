import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { createScripts, validateVariables } from '../scripts-k6.mjs';
import { createServer } from '../server.mjs';

async function fixture(t) { const path = await mkdtemp(join(tmpdir(), 'qa-pulse-script-')); t.after(() => rm(path, { recursive: true, force: true })); return path; }
test('guarda scripts individualmente e rejeita nomes e variáveis reservadas', async t => {
  const dir = await fixture(t), store = createScripts(dir);
  const value = await store.add({ name: 'carga.js', source: 'export default function () {}' });
  assert.equal((await store.get(value.id)).source, value.source); assert.equal((await store.list())[0].hash, value.hash);
  for (const name of ['../ataque.js', 'arquivo.txt', '']) await assert.rejects(store.add({ name, source: 'x' }));
  for (const name of ['K6_OUT', 'QA_PULSE_REQUEST', 'PULSE_BASE_URL', 'x-y']) assert.throws(() => validateVariables([{ name, value: 'x' }]));
  assert.throws(() => validateVariables([{ name: 'TOKEN', value: '1' }, { name: 'token', value: '2' }]));
  assert.equal(validateVariables([{ name: 'API_TOKEN', value: 'segredo' }]).API_TOKEN, 'segredo');
});
test('gera script editável com configuração e valores temporários separados', async t => {
  const dir = await fixture(t);
  const server = createServer({ outputDir: join(dir, 'execucoes') });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const input = { url: 'https://example.com/api', environment: 'teste', production: false, method: 'POST', vus: 3, duration: 10, ramp: 2, p95: 500, errorPct: 1, token: 'segredo-ficticio', jsonBody: '{"nome":"privado"}', queryParams: [{ name: 'id', value: 'privado' }], headers: [] };
  const response = await fetch(base + '/api/scripts/from-http', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  assert.equal(response.status, 200);
  const generated = await response.json();
  assert.match(generated.source, /__ENV\.PULSE_BASE_URL/);
  assert.match(generated.source, /__ENV\.PULSE_REQUEST/);
  assert.match(generated.source, /"target": 3/);
  assert.ok(!generated.source.includes('segredo-ficticio'));
  assert.ok(!generated.source.includes('privado'));
  assert.equal(generated.request.headers.Authorization, 'Bearer segredo-ficticio');
  assert.equal(generated.request.body, input.jsonBody);
  assert.equal(generated.request.query, 'id=privado');
  assert.equal(generated.target.url, input.url);
});
test('executa o script revisado no k6, com variáveis temporárias e confirmação de produção', { skip: spawnSync('k6', ['version']).status !== 0 }, async t => {
  const dir = await fixture(t), out = join(dir, 'execucoes');
  let received;
  const target = http.createServer((req,res) => { received ||= req.headers['x-token']; setTimeout(() => res.end('ok'), 10); });
  await new Promise(resolve => target.listen(0, '127.0.0.1', resolve)); t.after(() => target.close());
  const server = createServer({ outputDir: out }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`, headers = { Origin: base, 'Content-Type': 'application/json' };
  const post = (path, data) => fetch(base + path, { method: 'POST', headers, body: JSON.stringify(data) });
  const source = `import http from 'k6/http'; export const options = { vus: 1, duration: '1s' }; export default function () { http.get(__ENV.PULSE_BASE_URL, { headers: { 'X-Token': __ENV.API_TOKEN } }); }`;
  const imported = await (await post('/api/scripts/import', { name: 'exemplo.js', source })).json();
  const input = { scriptId: imported.id, hash: imported.hash, trusted: true, environment: 'teste', production: false, url: `http://127.0.0.1:${target.address().port}/`, variables: [{ name: 'API_TOKEN', value: 'segredo-ficticio' }] };
  assert.equal((await post('/api/scripts/run', { ...input, trusted: false })).status, 400);
  assert.equal((await post('/api/scripts/run', { ...input, hash: 'invalido' })).status, 400);
  assert.equal((await post('/api/scripts/run', { ...input, production: true })).status, 400);
  const response = await post('/api/scripts/run', { ...input, production: true, productionConfirmation: 'producao' }); assert.equal(response.status, 201); const run = await response.json();
  let saved; for (let i = 0; i < 100; i++) { await new Promise(resolve => setTimeout(resolve, 100)); const list = await (await fetch(base + '/api/history')).json(); saved = list.find(r => r.id === run.id); if (saved) break; }
  assert.equal(saved?.status, 'concluído'); assert.equal(received, 'segredo-ficticio'); assert.equal(saved.config.mode, 'script'); assert.equal(saved.config.scriptHash, imported.hash);
  assert.ok(!JSON.stringify(saved).includes('segredo-ficticio'));
  assert.ok(!(await readFile(join(dir, 'scripts-k6', `${imported.id}.json`), 'utf8')).includes('segredo-ficticio'));
});
