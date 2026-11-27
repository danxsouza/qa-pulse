import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { validate, validateRequest, scriptFor, createServer, selectFolder } from '../server.mjs';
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
