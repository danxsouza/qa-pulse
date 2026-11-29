import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guidedReport } from '../public/guided-report.js';

const makeRun = (overrides = {}) => ({
  status: 'concluído', config: { p95: 500, errorPct: 1 },
  summary: { metrics: { http_reqs: { count: 200, rate: 10 }, http_req_duration: { 'p(95)': 300 }, http_req_failed: { rate: 0 }, http_req_waiting: { avg: 150 } } },
  checks: {}, statusCounts: {}, ...overrides
});
const card = (report, title) => report.cards.find(item => item.title === title);

test('avalia metas registradas, vazão e espera sem inventar uma referência universal', () => {
  const result = guidedReport(makeRun());
  assert.equal(result.verdict, 'Metas avaliadas atendidas');
  assert.equal(card(result, 'Latência p95').state, 'dentro da meta');
  assert.equal(card(result, 'Vazão').state, 'informativo');
  assert.match(card(result, 'Espera pela resposta').explanation, /não identifica a causa/);
});
test('destaca limites excedidos, erros observados e verificações funcionais', () => {
  const result = guidedReport(makeRun({ status: 'limites excedidos', statusCounts: { 401: 3, 429: 2, 500: 1 }, checks: { 'status HTTP esperado': { passes: 5, fails: 1 } }, config: { p95: 500, errorPct: 1, expectedStatus: 200 }, summary: { metrics: { http_reqs: { count: 100, rate: 5 }, http_req_duration: { 'p(95)': 500 }, http_req_failed: { rate: 0.02 } } } }));
  assert.equal(result.verdict, 'Precisa de atenção');
  assert.equal(card(result, 'Latência p95').state, 'acima da meta');
  assert.equal(card(result, 'Erros HTTP').state, 'acima da meta');
  assert.match(card(result, 'Erros HTTP').action, /401/);
  assert.match(card(result, 'Erros HTTP').action, /429/);
  assert.match(card(result, 'Erros HTTP').action, /5xx/);
  assert.equal(card(result, 'Verificações').state, 'atenção');
});
test('uma verificação com falha exige atenção mesmo quando o k6 concluiu', () => {
  const result = guidedReport(makeRun({ checks: { 'status HTTP esperado': { passes: 199, fails: 1 } }, config: { p95: 500, errorPct: 1, expectedStatus: 200 } }));
  assert.equal(result.verdict, 'Precisa de atenção');
});
test('não declara sucesso com dados ausentes, teste interrompido ou verificações incompletas', () => {
  for (const run of [makeRun({ status: 'interrompido' }), makeRun({ summary: null }), makeRun({ summary: { metrics: { http_reqs: { count: 0 }, http_req_duration: { 'p(95)': 0 }, http_req_failed: { rate: 0 } } } }), makeRun({ config: { p95: 500, errorPct: 1, expectedStatus: 200, expectedBody: 'ok' }, checks: { 'status HTTP esperado': { passes: 200, fails: 0 } } })]) {
    assert.equal(guidedReport(run).verdict, 'Dados insuficientes');
  }
  const small = guidedReport(makeRun({ summary: { metrics: { http_reqs: { count: 10 }, http_req_duration: { 'p(95)': 300 }, http_req_failed: { rate: 0 } } } }));
  assert.match(small.limitations.join(' '), /Menos de 100/);
  assert.equal(guidedReport(makeRun({ config: { mode: 'script' } })), null);
});
