import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validate, validateRequest, scriptFor, visualFromScript, createServer, selectFolder, recordPoint, buildSeries } from '../server.mjs';
const valid = { url: 'http://localhost:1234/', method: 'GET', environment: 'teste', production: false, vus: 2, duration: 1, ramp: 0, p95: 500, errorPct: 1 };
test('valida o destino, limites e confirmação de produção', () => {
  assert.equal(validate(valid).vus, 2);
  for (const invalid of [{ url: 'file:///tmp/test' }, { url: 'http://example.com/?token=secret' }, { vus: 0 }, { production: true }, { errorPct: 101 }]) assert.throws(() => validate({ ...valid, ...invalid }));
  assert.equal(validate({ ...valid, production: true, productionConfirmation: 'PRODUÇÃO' }).production, true);
});
test('gera cenário e limites para o k6', () => {
  const script = scriptFor(validate(valid));
  assert.match(script, /http\.request\("GET", "http:\/\/localhost:1234\/", request.body/);
  assert.match(script, /p\(95\)<500/);
  assert.match(script, /rate<=0\.01/);
});
test('valida etapas e preserva a sequência no script gerado', () => {
  const stages = [{ duration: 10, target: 5 }, { duration: 20, target: 5 }, { duration: 5, target: 0 }];
  const config = validate({ ...valid, stages });
  assert.deepEqual(config.stages, stages);
  assert.equal(config.vus, 5);
  assert.deepEqual(JSON.parse(scriptFor(config).split('export const options = ')[1].split(';\n')[0]).stages, stages.map(s => ({ ...s, duration: `${s.duration}s` })));
  for (const bad of [[], [{ duration: 1, target: 0 }], [{ duration: 3601, target: 1 }], [{ duration: 2, target: 201 }], [{ duration: '', target: 1 }], [{ duration: 3600, target: 1 }, { duration: 1, target: 0 }]]) assert.throws(() => validate({ ...valid, stages: bad }));
});
test('converte somente scripts gerados representáveis sem perda', () => {
  const config = validate({ ...valid, stages: [{ duration: 2, target: 10 }, { duration: 3, target: 0 }], expectedStatus: 200, expectedBody: 'resposta "ok"' });
  const source = scriptFor(config, { editable: true });
  const converted = visualFromScript(source);
  assert.deepEqual(converted.stages, config.stages);
  assert.equal(converted.expectedBody, config.expectedBody);
  assert.equal(converted.expectedStatus, 200);
  assert.throws(() => visualFromScript(source + '\nconsole.log("extra");'));
  assert.throws(() => visualFromScript(source.replace('"stages": [', '"iterations": 20, "stages": [')));
  assert.throws(() => visualFromScript('export default function () {}'));
});
test('bloqueia requisições de outras origens e hosts', async t => {
  const server = createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${url}/api/run`, { method: 'POST', headers: { Origin: 'http://example.com', 'Content-Type': 'application/json' }, body: JSON.stringify(valid) });
  assert.equal(response.status, 403);
  const status = await new Promise((resolve, reject) => { http.get(`${url}/api/status`, { headers: { Host: 'evil.example' } }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject); });
  assert.equal(status, 403);
});
test('seletor de pasta retorna caminho, trata cancelamento e bloqueia concorrência', async t => {
  let release;
  let calls = 0;
  const server = createServer({
    pickFolder: () => {
      calls += 1;
      if (calls === 1) return Promise.resolve({ cancelled: false, folder: '/tmp/qa-agent' });
      if (calls === 2) return Promise.resolve({ cancelled: true, folder: null });
      return new Promise(resolve => { release = resolve; });
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const headers = { Origin: url, 'Content-Type': 'application/json' };

  const selected = await fetch(`${url}/api/import/browse`, { method: 'POST', headers, body: '{}' });
  assert.equal(selected.status, 200);
  assert.deepEqual(await selected.json(), { cancelled: false, folder: '/tmp/qa-agent' });

  const cancelled = await fetch(`${url}/api/import/browse`, { method: 'POST', headers, body: '{}' });
  assert.equal(cancelled.status, 200);
  assert.deepEqual(await cancelled.json(), { cancelled: true, folder: null });

  const pending = fetch(`${url}/api/import/browse`, { method: 'POST', headers, body: '{}' });
  await new Promise(resolve => setTimeout(resolve, 20));
  const concurrent = await fetch(`${url}/api/import/browse`, { method: 'POST', headers, body: '{}' });
  assert.equal(concurrent.status, 409);
  release({ cancelled: true, folder: null });
  assert.equal((await pending).status, 200);
});
test('selectFolder adapta comando por plataforma e trata fallback', async () => {
  const macResult = await selectFolder('darwin', async spec => {
    assert.equal(spec.command, 'osascript');
    assert.equal(spec.isCancelled(1, 'execution error: User canceled. (-128)'), true);
    assert.equal(spec.isCancelled(1, 'other error'), false);
    return { cancelled: false, folder: '/Users/teste/qa-agent' };
  });
  assert.deepEqual(macResult, { cancelled: false, folder: '/Users/teste/qa-agent' });

  const linuxCalls = [];
  const linuxResult = await selectFolder('linux', async spec => {
    linuxCalls.push(spec.command);
    if (spec.command === 'zenity') { const err = new Error('not found'); err.code = 'ENOENT'; throw err; }
    return { cancelled: false, folder: '/home/teste/qa-agent' };
  });
  assert.deepEqual(linuxCalls, ['zenity', 'kdialog']);
  assert.deepEqual(linuxResult, { cancelled: false, folder: '/home/teste/qa-agent' });

  await assert.rejects(
    selectFolder('linux', async () => { const err = new Error('not found'); err.code = 'ENOENT'; throw err; }),
    /Seletor de pastas indisponível/
  );
});

test('valida corpo, Bearer e cabeçalhos sem colocar valores no script', () => {
  const request = validateRequest({ token: 'token-ficticio', jsonBody: '{"chave":"valor-ficticio"}', headers: [{ name: 'X-Api-Key', value: 'chave-ficticia' }] }, 'POST');
  assert.equal(request.headers.Authorization, 'Bearer token-ficticio');
  assert.equal(request.headers['Content-Type'], 'application/json');
  assert.equal(request.body, '{"chave":"valor-ficticio"}');
  assert.ok(!scriptFor(validate({ ...valid, method: 'POST' })).includes('token-ficticio'));
  for (const input of [
    { token: 'linha\nextra' }, { headers: [{ name: 'Authorization', value: 'segredo' }] },
    { headers: [{ name: 'X-Test', value: 'a\r\nb' }] },
    { headers: [{ name: 'X-Test', value: 'a' }, { name: 'x-test', value: 'b' }] },
    { headers: [{ name: 'Content-Type', value: 'text/plain' }], jsonBody: '{}' },
    { jsonBody: '{' }
  ]) assert.throws(() => validateRequest(input, 'POST'));
  assert.throws(() => validateRequest({ jsonBody: '{}' }, 'GET'));
});
test('agrega pontos por segundo, propaga VUs e compacta séries longas', () => {
  const startedAt = '2026-11-27T14:00:00.000Z';
  const run = { startedAt, metrics: { requests: 0, errors: 0, vus: 0 }, samples: [], buckets: new Map() };
  recordPoint(run, { type: 'Point', metric: 'vus', data: { time: '2026-11-27T14:00:00.100Z', value: 4 } });
  recordPoint(run, { type: 'Point', metric: 'http_reqs', data: { time: '2026-11-27T14:00:00.200Z', value: 1 } });
  recordPoint(run, { type: 'Point', metric: 'http_reqs', data: { time: '2026-11-27T14:00:00.400Z', value: 1 } });
  recordPoint(run, { type: 'Point', metric: 'http_req_failed', data: { time: '2026-11-27T14:00:00.400Z', value: 1 } });
  recordPoint(run, { type: 'Point', metric: 'http_req_duration', data: { time: '2026-11-27T14:00:00.400Z', value: 120.4 } });
  recordPoint(run, { type: 'Point', metric: 'http_req_waiting', data: { time: '2026-11-27T14:00:00.400Z', value: 110.2 } });
  recordPoint(run, { type: 'Point', metric: 'http_req_tls_handshaking', data: { time: '2026-11-27T14:00:00.400Z', value: 15.5 } });
  recordPoint(run, { type: 'Point', metric: 'iteration_duration', data: { time: '2026-11-27T14:00:00.400Z', value: 125.0 } });
  recordPoint(run, { type: 'Point', metric: 'iterations', data: { time: '2026-11-27T14:00:00.400Z', value: 2 } });
  recordPoint(run, { type: 'Point', metric: 'data_received', data: { time: '2026-11-27T14:00:00.400Z', value: 2048 } });
  recordPoint(run, { type: 'Point', metric: 'data_sent', data: { time: '2026-11-27T14:00:00.400Z', value: 512 } });
  recordPoint(run, { type: 'Point', metric: 'http_reqs', data: { time: '2026-11-27T14:00:02.100Z', value: 3 } });
  recordPoint(run, { type: 'Point', metric: 'http_req_duration', data: { time: '2026-11-27T14:00:02.100Z', value: 50.2 } });

  const series = buildSeries(run.buckets);
  assert.equal(series.length, 3);
  assert.equal(series[0].t, 0);
  assert.equal(series[0].rps, 2);
  assert.equal(series[0].p95, 120.4);
  assert.equal(series[0].avg, 120.4);
  assert.equal(series[0].errorPct, 50);
  assert.equal(series[0].errors, 1);
  assert.equal(series[0].vus, 4);
  assert.equal(series[0].waitingP95, 110.2);
  assert.equal(series[0].tlsP95, 15.5);
  assert.equal(series[0].iterP95, 125);
  assert.equal(series[0].iterRate, 2);
  assert.equal(series[0].rxRate, 2048);
  assert.equal(series[0].txRate, 512);

  assert.equal(series[1].t, 1);
  assert.equal(series[1].rps, 0);
  assert.equal(series[1].p95, null);
  assert.equal(series[1].vus, 4);

  assert.equal(series[2].t, 2);
  assert.equal(series[2].rps, 3);
  assert.equal(series[2].p95, 50.2);
  assert.equal(series[2].errorPct, 0);
  assert.equal(series[2].vus, 4);

  const longRun = { startedAt, metrics: { requests: 0, errors: 0, vus: 0 }, samples: [], buckets: new Map() };
  recordPoint(longRun, { type: 'Point', metric: 'http_reqs', data: { time: '2026-11-27T14:00:00.000Z', value: 1 } });
  recordPoint(longRun, { type: 'Point', metric: 'http_reqs', data: { time: '2026-11-27T14:04:00.000Z', value: 3 } });
  const compacted = buildSeries(longRun.buckets);
  assert.ok(compacted.length > 0 && compacted.length <= 120);
  assert.equal(compacted[compacted.length - 1].t, 240);
});
test('serve relatório HTML do k6 em sandbox e retorna 404 quando ausente', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'qa-pulse-report-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const id = '11111111-2222-3333-4444-555555555555';
  await writeFile(join(dir, `${id}.k6.html`), '<!doctype html><html><body>k6 report</body></html>');

  const server = createServer({ outputDir: dir });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;

  const inlineRes = await fetch(`${url}/api/runs/${id}/k6-report`);
  assert.equal(inlineRes.status, 200);
  assert.match(inlineRes.headers.get('content-security-policy') || '', /sandbox allow-scripts/);
  assert.equal(inlineRes.headers.get('content-disposition'), null);
  assert.match(await inlineRes.text(), /k6 report/);

  const downloadRes = await fetch(`${url}/api/runs/${id}/k6-report?download=1`);
  assert.equal(downloadRes.status, 200);
  assert.equal(downloadRes.headers.get('content-disposition'), `attachment; filename="k6-relatorio-${id}.html"`);

  const missingRes = await fetch(`${url}/api/runs/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/k6-report`);
  assert.equal(missingRes.status, 404);
});
test('valida queryParams, verificações opcionais e diagnostica status e checks', () => {
  const req = validateRequest({ queryParams: [{ name: 'status', value: 'ativo' }, { name: 'pagina', value: '2' }] }, 'GET');
  assert.equal(req.query, 'status=ativo&pagina=2');
  assert.throws(() => validateRequest({ queryParams: [{ name: 'inv@lido', value: '1' }] }, 'GET'));
  assert.throws(() => validateRequest({ queryParams: [{ name: 'ok', value: 'a\nb' }] }, 'GET'));

  const cfg = validate({ ...valid, expectedStatus: 201, expectedBody: '"ok":true' });
  assert.equal(cfg.expectedStatus, 201);
  assert.equal(cfg.expectedBody, '"ok":true');
  assert.throws(() => validate({ ...valid, expectedStatus: 999 }));
  assert.throws(() => validate({ ...valid, expectedBody: 'x'.repeat(201) }));

  const script = scriptFor(cfg);
  assert.match(script, /import \{ check \} from 'k6'/);
  assert.match(script, /r\.status === 201/);
  assert.match(script, /request\.query \?/);

  const run = { startedAt: '2026-11-27T14:00:00.000Z', metrics: { requests: 0, errors: 0, vus: 0 }, statusCounts: {}, checks: {}, samples: [], buckets: new Map() };
  recordPoint(run, { type: 'Point', metric: 'http_reqs', data: { time: '2026-11-27T14:00:00.100Z', value: 1, tags: { status: '200' } } });
  recordPoint(run, { type: 'Point', metric: 'http_reqs', data: { time: '2026-11-27T14:00:00.200Z', value: 1, tags: { status: '429' } } });
  recordPoint(run, { type: 'Point', metric: 'http_reqs', data: { time: '2026-11-27T14:00:00.300Z', value: 1, tags: { status: '0', error: 'timeout' } } });
  recordPoint(run, { type: 'Point', metric: 'checks', data: { value: 1, tags: { check: 'status HTTP esperado' } } });
  recordPoint(run, { type: 'Point', metric: 'checks', data: { value: 0, tags: { check: 'status HTTP esperado' } } });
  assert.deepEqual(run.statusCounts, { '200': 1, '429': 1, erro_rede: 1 });
  assert.deepEqual(run.checks, { 'status HTTP esperado': { passes: 1, fails: 1 } });
});
test('exclui execução do histórico e seu relatório k6 e retorna 404 quando ausente', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'qa-pulse-del-history-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const id = '11111111-2222-3333-4444-555555555555';
  await writeFile(join(dir, `${id}.json`), JSON.stringify({ id, startedAt: '2026-11-27T15:00:00Z', status: 'concluído', config: {} }));
  await writeFile(join(dir, `${id}.k6.html`), '<html></html>');

  const server = createServer({ outputDir: dir });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const headers = { Origin: url, 'Content-Type': 'application/json' };

  const delRes = await fetch(`${url}/api/history/delete`, { method: 'POST', headers, body: JSON.stringify({ id }) });
  assert.equal(delRes.status, 200);
  await assert.rejects(readFile(join(dir, `${id}.json`)), { code: 'ENOENT' });
  await assert.rejects(readFile(join(dir, `${id}.k6.html`)), { code: 'ENOENT' });

  const missing = await fetch(`${url}/api/history/delete`, { method: 'POST', headers, body: JSON.stringify({ id }) });
  assert.equal(missing.status, 404);
  const badId = await fetch(`${url}/api/history/delete`, { method: 'POST', headers, body: JSON.stringify({ id: '../bad' }) });
  assert.equal(badId.status, 400);
});
