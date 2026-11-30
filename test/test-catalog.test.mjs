import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import { createServer } from '../server.mjs';

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'qa-pulse-tests-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const server = createServer({ outputDir: join(dir, 'execucoes') }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  return { dir, base, post: (path, data) => fetch(base + path, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(data) }) };
}
const httpSettings = { url: 'http://localhost:1234/', environment: 'hml', production: false, method: 'GET', vus: 2, duration: 1, ramp: 0, p95: 500, errorPct: 1 };
test('catálogo preserva as etapas da carga', async t => {
  const { base, post } = await setup(t);
  const stages = [{ duration: 10, target: 5 }, { duration: 20, target: 10 }, { duration: 5, target: 0 }];
  const response = await post('/api/tests/save', { name: 'Etapas', kind: 'http', settings: { ...httpSettings, stages } });
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.deepEqual(saved.settings.stages, stages);
  const list = await (await fetch(`${base}/api/tests`)).json();
  assert.deepEqual(list[0].settings.stages, stages);
});
test('catálogo valida, duplica, edita e não persiste dados sensíveis enviados', async t => {
  const { dir, base, post } = await setup(t);
  const response = await post('/api/tests/save', { name: 'Consulta', kind: 'http', settings: { ...httpSettings, token: 'segredo-falso', headers: [{ name: 'X-Key', value: 'chave-falsa' }], jsonBody: 'corpo-falso' } });
  assert.equal(response.status, 200); const saved = await response.json();
  const disk = await readFile(join(dir, 'testes.json'), 'utf8'); for (const value of ['segredo-falso','chave-falsa','corpo-falso']) assert.ok(!disk.includes(value));
  assert.equal((await post('/api/tests/save', { name: 'consulta', kind: 'http', settings: httpSettings })).status, 400);
  const copy = await (await post('/api/tests/save', { name: 'Cópia', kind: 'http', settings: saved.settings })).json(); assert.notEqual(copy.id, saved.id);
  const edited = await (await post('/api/tests/save', { id: saved.id, name: 'Consulta editada', kind: 'http', settings: { ...httpSettings, vus: 4 } })).json(); assert.equal(edited.id, saved.id); assert.equal(edited.settings.vus, 4);
  assert.equal((await post('/api/tests/delete', { id: copy.id })).status, 200);
  assert.equal((await (await fetch(`${base}/api/tests`)).json()).length, 1);
});
test('referência de script registra hash e ignora variáveis sensíveis', async t => {
  const { dir, post } = await setup(t);
  const script = await (await post('/api/scripts/import', { name: 'carga.js', source: 'export default function () {}' })).json();
  const res = await post('/api/tests/save', { name: 'Script', kind: 'script', settings: { url: 'http://localhost:1234', environment: 'hml', production: false, scriptId: script.id, variables: [{ name: 'TOKEN', value: 'segredo-falso' }] } });
  assert.equal(res.status, 200); const saved = await res.json(); assert.equal(saved.settings.scriptHash, script.hash); assert.ok(!(await readFile(join(dir, 'testes.json'), 'utf8')).includes('segredo-falso'));
});
test('execução vinculada exige confirmação de produção e preserva nome no histórico', { skip: spawnSync('k6', ['version']).status !== 0 }, async t => {
  const { base, post } = await setup(t);
  const target = http.createServer((req, res) => setTimeout(() => res.end('ok'), 10)); await new Promise(resolve => target.listen(0, '127.0.0.1', resolve)); t.after(() => target.close());
  const settings = { ...httpSettings, url: `http://127.0.0.1:${target.address().port}/`, production: true };
  const saved = await (await post('/api/tests/save', { name: 'Teste produção', kind: 'http', settings })).json();
  assert.equal((await post('/api/run', { ...settings, testId: saved.id })).status, 400);
  const result = await post('/api/run', { ...settings, testId: saved.id, productionConfirmation: 'PRODUÇÃO' }); assert.equal(result.status, 201); const run = await result.json();
  let found; for (let i = 0; i < 100; i++) { await new Promise(resolve => setTimeout(resolve, 100)); found = (await (await fetch(`${base}/api/history`)).json()).find(item => item.id === run.id); if (found) break; }
  assert.equal(found?.config.testId, saved.id); assert.equal(found.config.testName, 'Teste produção');
  await post('/api/tests/delete', { id: saved.id });
  const history = await (await fetch(`${base}/api/history`)).json(); assert.equal(history.find(item => item.id === run.id)?.config.testName, 'Teste produção');
});
test('catálogo lembra nomes de chaves e rejeita cabeçalhos ou variáveis reservados', async t => {
  const { dir, post } = await setup(t);
  const res = await post('/api/tests/save', {
    name: 'Com chaves',
    kind: 'http',
    settings: {
      ...httpSettings,
      method: 'POST',
      queryParamNames: ['status', 'pagina', 'status'],
      headerNames: ['X-Tenant-Id', 'x-tenant-id', 'Accept'],
      usesBearer: true,
      usesJsonBody: true
    }
  });
  assert.equal(res.status, 200);
  const saved = await res.json();
  assert.deepEqual(saved.settings.queryParamNames, ['status', 'pagina', 'status']);
  assert.deepEqual(saved.settings.headerNames, ['X-Tenant-Id', 'Accept']);
  assert.equal(saved.settings.usesBearer, true);
  assert.equal(saved.settings.usesJsonBody, true);

  assert.equal((await post('/api/tests/save', {
    name: 'Header proibido',
    kind: 'http',
    settings: { ...httpSettings, headerNames: ['Authorization'] }
  })).status, 400);

  assert.equal((await post('/api/tests/save', {
    name: 'Query inválida',
    kind: 'http',
    settings: { ...httpSettings, queryParamNames: ['inv@lido'] }
  })).status, 400);

  const script = await (await post('/api/scripts/import', { name: 'vars.js', source: 'export default function () {}' })).json();
  const sRes = await post('/api/tests/save', {
    name: 'Script com chaves',
    kind: 'script',
    settings: { url: 'http://localhost:1234', environment: 'hml', production: false, scriptId: script.id, variableNames: ['API_TOKEN', 'api_token', 'TENANT'] }
  });
  assert.equal(sRes.status, 200);
  const sSaved = await sRes.json();
  assert.deepEqual(sSaved.settings.variableNames, ['API_TOKEN', 'TENANT']);

  assert.equal((await post('/api/tests/save', {
    name: 'Var reservada',
    kind: 'script',
    settings: { url: 'http://localhost:1234', environment: 'hml', production: false, scriptId: script.id, variableNames: ['K6_OUT'] }
  })).status, 400);

  const disk = await readFile(join(dir, 'testes.json'), 'utf8');
  assert.match(disk, /X-Tenant-Id/);
});
