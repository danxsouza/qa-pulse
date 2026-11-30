import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateBrowserTest, browserScript } from '../browser-test.mjs';
import { browserReport, browserReportSummary } from '../public/browser-report.js';
import { recordPoint } from '../server.mjs';
import { createServer } from '../server.mjs';
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import http from 'node:http';

const input = { url: 'https://example.com/', environment: 'homologação', production: false };
test('valida destino e confirmação de produção e mantém o seletor fora do código', () => {
  const clean = validateBrowserTest({ ...input, url: 'https://example.com/?token=x' });
  assert.equal(clean.url, 'https://example.com/');
  assert.equal(clean.hasQuery, true);
  assert.ok(!JSON.stringify(clean).includes('token=x'));
  assert.throws(() => validateBrowserTest({ ...input, url: 'https://user:pass@example.com/?q=x' }));
  assert.throws(() => validateBrowserTest({ ...input, url: 'https://example.com/?q=x#fragmento' }));
  assert.throws(() => validateBrowserTest({ ...input, production: true }));
  assert.equal(validateBrowserTest({ ...input, production: true, productionConfirmation: 'PRODUÇÃO', selector: '#menu' }).selector, '#menu');
  assert.throws(() => validateBrowserTest({ ...input, selector: 'x\n' + 'y' }));
  assert.match(browserScript(), /page\.close\(\)/);
  assert.doesNotMatch(browserScript(), /example\.com|#menu/);
});
test('registra métricas reais e classifica faixas sem inventar INP', () => {
  const run = { status: 'concluído', config: { mode: 'browser' } };
  recordPoint(run, { type: 'Point', metric: 'browser_web_vital_lcp', data: { value: 2500 } });
  recordPoint(run, { type: 'Point', metric: 'browser_web_vital_cls', data: { value: 0.26 } });
  const report = browserReport(run);
  assert.deepEqual(report.map(item => item.rating), ['Bom', 'Não medido', 'Ruim']);
  assert.equal(browserReport({ ...run, status: 'interrompido' })[0].value, null);
  assert.equal(browserReport({ config: {} }), null);
});
test('resumo distingue resultados parciais, indicadores ruins e teste incompleto', () => {
  const run = { status: 'concluído', config: { mode: 'browser' }, browserVitals: { lcp: 380, cls: 0.04 } };
  assert.equal(browserReportSummary(run).title, 'Resultados bons, avaliação incompleta');
  assert.match(browserReportSummary(run).description, /2 de 3 indicadores medidos/);
  assert.match(browserReportSummary(run).description, /1 não medido/);
  assert.equal(browserReportSummary({ ...run, browserVitals: { ...run.browserVitals, lcp: 4001 } }).title, 'Há indicadores para investigar');
  assert.equal(browserReportSummary({ ...run, browserVitals: {} }).title, 'Sem métricas disponíveis');
  assert.equal(browserReportSummary({ ...run, status: 'interrompido' }).title, 'Não foi possível concluir a avaliação');
  assert.equal(browserReportSummary({ ...run, status: 'executando' }).title, 'Teste em andamento');
});

const chrome = process.env.K6_BROWSER_EXECUTABLE_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
test('executa uma página local em Chromium e persiste métricas no histórico', { skip: !existsSync(chrome) || spawnSync('k6', ['version']).status !== 0, timeout: 60000 }, async t => {
  const oldPath = process.env.K6_BROWSER_EXECUTABLE_PATH;
  process.env.K6_BROWSER_EXECUTABLE_PATH = chrome;
  t.after(() => { if (oldPath === undefined) delete process.env.K6_BROWSER_EXECUTABLE_PATH; else process.env.K6_BROWSER_EXECUTABLE_PATH = oldPath; });
  const dir = await mkdtemp(join(tmpdir(), 'pulse-browser-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let clicked = false, requestedUrl = '';
  const target = http.createServer((req, res) => { if (req.url === '/clicked') { clicked = true; res.writeHead(204).end(); return; } if (req.url.startsWith('/?')) requestedUrl = req.url; res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<!doctype html><title>Teste</title><h1>Página de teste</h1><button id="menu" onclick="const end=performance.now()+150; while(performance.now()&lt;end){} fetch(\'/clicked\'); this.textContent=\'Aberto\'">Abrir menu</button>'); });
  await new Promise(resolve => target.listen(0, '127.0.0.1', resolve)); t.after(() => target.close());
  const server = createServer({ outputDir: dir }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const query = '?q=segredo-ficticio%2Bteste&tag=um&tag=dois';
  const response = await fetch(`${base}/api/browser/run`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ url: `http://127.0.0.1:${target.address().port}/${query}`, environment: 'local', production: false, selector: '#menu' }) });
  assert.equal(response.status, 201); const run = await response.json();
  assert.equal(run.config.hasQuery, true);
  assert.ok(!JSON.stringify(run).includes('segredo-ficticio'));
  assert.ok(!(await readFile(join(dir, `${run.id}.js`), 'utf8')).includes('segredo-ficticio'));
  let saved;
  for (let i = 0; i < 300; i++) { await new Promise(resolve => setTimeout(resolve, 100)); saved = (await (await fetch(`${base}/api/history`)).json()).find(item => item.id === run.id); if (saved) break; }
  assert.equal(saved?.status, 'concluído', JSON.stringify(saved?.message));
  assert.equal(saved.config.mode, 'browser');
  assert.equal(requestedUrl, `/${query}`);
  assert.ok(!JSON.stringify(saved).includes('segredo-ficticio'));
  assert.equal(saved.k6Report, false);
  for (const file of await readdir(dir)) assert.ok(!(await readFile(join(dir, file), 'utf8')).includes('segredo-ficticio'));
  assert.ok(Number.isFinite(saved.browserVitals?.lcp), JSON.stringify(saved.browserVitals));
  assert.ok(Number.isFinite(saved.browserVitals?.cls), JSON.stringify(saved.browserVitals));
  assert.equal(clicked, true);
  assert.ok(Number.isFinite(saved.browserVitals?.inp), JSON.stringify(saved.browserVitals));
});
