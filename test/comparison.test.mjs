import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareRuns, metricsOf, thresholdsOf, analyzeStability, overviewStats } from '../public/comparison.js';
const run = (id, options = {}) => ({
  id, status: 'concluído', startedAt: '2026-11-27T10:00:00Z', endedAt: '2026-11-27T10:00:10Z',
  config: { system: 'Loja', environment: 'hml', url: 'https://example.test/', production: false, method: 'GET', vus: 5, duration: 10, ramp: 0, p95: 500, errorPct: 1 },
  summary: { metrics: { http_req_duration: { 'p(95)': 200, thresholds: { 'p(95)<500': false } }, http_reqs: { count: 100, rate: 10 }, http_req_failed: { rate: 0.01, thresholds: { 'rate<=0.01': false } } } }, ...options
});
test('visão geral separa falhas e usa somente limites avaliados e o p95 final mais recente', () => {
  const partial = run('partial', { status: 'falhou', summary: null, metrics: { p95: 900 } });
  const noLimits = run('no-limits', { summary: { metrics: { http_req_duration: { 'p(95)': 300 } } } });
  const exceeded = run('exceeded', { status: 'limites excedidos', summary: { metrics: { http_req_duration: { 'p(95)': 250, thresholds: { 'p(95)<200': true } } } } });
  const result = overviewStats([partial, noLimits, exceeded, run('passed')]);
  assert.equal(result.failures, 1);
  assert.equal(result.evaluated, 2);
  assert.equal(result.passed, 1);
  assert.equal(result.latest.id, 'no-limits');
  assert.equal(result.p95, 300);
  assert.equal(overviewStats([partial]).p95, null);
});
test('compara métricas finais, duração, diferenças e percentuais', () => {
  const a = run('a'); const b = run('b', { endedAt: '2026-11-27T10:00:15Z', summary: { metrics: { http_req_duration: { values: { 'p(95)': 250 } }, http_reqs: { values: { count: 120, rate: 12 } }, http_req_failed: { values: { rate: 0.03 } } } } });
  const result = compareRuns(a, b);
  assert.deepEqual(result.metrics.p95, { base: 200, current: 250, delta: 50, percent: 25 });
  assert.equal(result.metrics.rps.delta, 2); assert.equal(result.metrics.requests.delta, 20);
  assert.equal(result.metrics.errorPct.delta, 2); assert.equal(result.metrics.duration.delta, 5);
  assert.ok(result.warnings.some(w => w.includes('Cabeçalhos')));
  assert.throws(() => compareRuns(a, a), /duas execuções diferentes/);
});
test('dados ausentes não viram zero e referência zero não produz percentual', () => {
  const a = run('a', { summary: { metrics: { http_req_failed: { rate: 0 } } } });
  const b = run('b', { summary: { metrics: { http_req_failed: { rate: 0.02 } } } });
  const result = compareRuns(a, b);
  assert.equal(result.metrics.p95.base, null); assert.equal(result.metrics.p95.delta, null);
  assert.equal(result.metrics.errorPct.delta, 2); assert.equal(result.metrics.errorPct.percent, null);
  assert.equal(metricsOf(run('c', { endedAt: null })).duration, null);
  assert.equal(thresholdsOf(run('d', { summary: null })), null);
});
test('evidencia diferenças de contexto, dados não registrados e execuções incompletas', () => {
  const a = run('a'); const b = run('b', { status: 'interrompido', config: { ...a.config, url: 'https://other.test/', vus: 10, system: undefined }, summary: null });
  const warnings = compareRuns(a, b).warnings.join(' ');
  for (const fragment of ['Sistema', 'Destino', 'Usuários virtuais', 'interrompida', 'resumo final']) assert.ok(warnings.includes(fragment));
});
test('compara hash de scripts, sem prometer conhecer destino ou variáveis', () => {
  const a = run('a', { config: { system: 'Loja', environment: 'hml', url: 'https://example.test/', production: false, mode: 'script', scriptHash: 'aaa' } });
  const b = run('b', { config: { ...a.config, scriptHash: 'bbb' } });
  const result = compareRuns(a, b);
  assert.ok(result.warnings.some(w => w.includes('SHA-256'))); assert.ok(result.warnings.some(w => w.includes('variáveis')));
  assert.ok(!result.warnings.some(w => w.includes('Usuários virtuais')));
});
test('mostra limites do k6 e seus resultados, incluindo formato alternativo', () => {
  const results = thresholdsOf(run('a', { summary: { metrics: { check: { thresholds: { 'rate>0.9': { ok: false } } }, http_req_duration: { thresholds: { 'p(95)<500': false, 'p(99)<800': true } } } } }));
  assert.deepEqual(results.map(r => r.ok), [false, true, false]);
  assert.deepEqual(thresholdsOf(run('b', { summary: { metrics: {} } })), []);
});
test('classifica estabilidade e tendência entre execuções do mesmo teste', () => {
  assert.equal(analyzeStability([run('1')]).classification, 'dados insuficientes');
  const stable = analyzeStability([run('1'), run('2', { startedAt: '2026-11-27T11:00:00Z' })]);
  assert.equal(stable.classification, 'estável');
  assert.equal(stable.p95DeltaPct, 0);

  const regression = analyzeStability([
    run('1'),
    run('2', { startedAt: '2026-11-27T11:00:00Z', summary: { metrics: { http_req_duration: { 'p(95)': 260 }, http_reqs: { count: 100, rate: 10 }, http_req_failed: { rate: 0.01 } } } })
  ]);
  assert.equal(regression.classification, 'regressão');
  assert.equal(regression.p95DeltaPct, 30);

  const unstable = analyzeStability([
    run('1', { status: 'falhou', summary: null }),
    run('2', { startedAt: '2026-11-27T11:00:00Z' }),
    run('3', { startedAt: '2026-11-27T12:00:00Z' })
  ]);
  assert.equal(unstable.classification, 'instável');
  assert.equal(unstable.failed, 1);
  assert.equal(unstable.passed, 2);
});
