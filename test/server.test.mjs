import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { validate, scriptFor, createServer } from '../server.mjs';
const valid = { url: 'http://localhost:1234/', method: 'GET', environment: 'teste', production: false, vus: 2, duration: 1, ramp: 0, p95: 500, errorPct: 1 };
test('valida o destino, limites e confirmação de produção', () => {
  assert.equal(validate(valid).vus, 2);
  for (const invalid of [{ url: 'file:///tmp/test' }, { url: 'http://example.com/?token=secret' }, { vus: 0 }, { production: true }, { errorPct: 101 }]) assert.throws(() => validate({ ...valid, ...invalid }));
  assert.equal(validate({ ...valid, production: true, productionConfirmation: 'PRODUÇÃO' }).production, true);
});
test('gera cenário e limites para o k6', () => {
  const script = scriptFor(validate(valid));
  assert.match(script, /http\.request\("GET", "http:\/\/localhost:1234\/"\)/);
  assert.match(script, /p\(95\)<500/);
  assert.match(script, /rate<=0\.01/);
});
test('bloqueia requisições de outras origens e hosts', async t => {
  const server = createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${url}/api/run`, { method: 'POST', headers: { Origin: 'http://example.com', 'Content-Type': 'application/json' }, body: JSON.stringify(valid) });
  assert.equal(response.status, 403);
  const status = await new Promise((resolve, reject) => { http.get(`${url}/api/status`, { headers: { Host: 'evil.example' } }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject); });
  assert.equal(status, 403);
});
