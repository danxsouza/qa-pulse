import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createCatalog, previewAgent, resolveTarget, cleanUrl } from './catalog.mjs';
import { createScripts, validateVariables } from './scripts-k6.mjs';
import { createTestCatalog } from './saved-tests.mjs';
import { validateBrowserTest, browserScript } from './browser-test.mjs';
import { isProductionConfirmed } from './public/production-confirmation.js';
import { dirname } from 'node:path';

const root = fileURLToPath(new URL('.', import.meta.url));
const output = join(root, 'output', 'execucoes');
const catalog = createCatalog(join(root, 'output', 'sistemas.json'));
const port = Number(process.env.PORT || 4317);
let active = null;
let starting = false;
const types = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/comparison.js': ['comparison.js', 'text/javascript; charset=utf-8'], '/guided-report.js': ['guided-report.js', 'text/javascript; charset=utf-8'], '/browser-report.js': ['browser-report.js', 'text/javascript; charset=utf-8'], '/browser-form.js': ['browser-form.js', 'text/javascript; charset=utf-8'], '/query-import.js': ['query-import.js', 'text/javascript; charset=utf-8'], '/production-confirmation.js': ['production-confirmation.js', 'text/javascript; charset=utf-8'], '/highlight.js': ['highlight.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] };

export function validate(input) {
  let url;
  try { url = new URL(input.url); } catch { throw new Error('Informe uma URL HTTP ou HTTPS válida.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Use uma URL HTTP ou HTTPS sem credenciais.');
  if (url.search || url.hash) throw new Error('Nesta versão, a URL não pode conter parâmetros ou fragmentos.');
  const method = String(input.method || '').toUpperCase();
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) throw new Error('Método HTTP inválido.');
  const number = (key, min, max) => {
    const value = Number(input[key]);
    if (!Number.isFinite(value) || value < min || value > max || (key !== 'errorPct' && !Number.isInteger(value))) throw new Error(`Valor inválido para ${key} (${min} a ${max}).`);
    return value;
  };
  const environment = String(input.environment || '').trim();
  if (!environment || environment.length > 80) throw new Error('Informe o ambiente (até 80 caracteres).');
  if (input.production !== true && input.production !== false) throw new Error('Informe se o ambiente é de produção.');
  if (input.production && !isProductionConfirmed(input.productionConfirmation)) throw new Error('Digite producao para confirmar a execução em produção.');
  const hasStatus = input.expectedStatus !== undefined && input.expectedStatus !== null && String(input.expectedStatus).trim() !== '';
  const expectedStatus = hasStatus ? number('expectedStatus', 100, 599) : null;
  const rawExpectedBody = input.expectedBody == null ? '' : String(input.expectedBody);
  if (rawExpectedBody.trim() && rawExpectedBody.length > 200) throw new Error('Trecho esperado no corpo deve ter até 200 caracteres.');
  const expectedBody = rawExpectedBody.trim() ? rawExpectedBody : '';
  let profile;
  if (input.stages !== undefined) {
    if (!Array.isArray(input.stages) || input.stages.length < 1 || input.stages.length > 20) throw new Error('Informe entre 1 e 20 etapas.');
    const stages = input.stages.map(stage => {
      if (!stage || !['string', 'number'].includes(typeof stage.duration) || !['string', 'number'].includes(typeof stage.target) || String(stage.duration).trim() === '' || String(stage.target).trim() === '') throw new Error('Preencha duração e VUs de cada etapa.');
      const duration = Number(stage.duration), target = Number(stage.target);
      if (!Number.isInteger(duration) || duration < 1 || duration > 3600 || !Number.isInteger(target) || target < 0 || target > 200) throw new Error('Cada etapa deve durar de 1 a 3600 segundos e ter entre 0 e 200 VUs.');
      return { duration, target };
    });
    const total = stages.reduce((sum, stage) => sum + stage.duration, 0);
    const peak = Math.max(...stages.map(stage => stage.target));
    if (total > 3600 || peak === 0) throw new Error('A soma das etapas deve ser de até 3600 segundos e ao menos uma etapa deve ter VUs.');
    profile = { stages, vus: peak, duration: total, ramp: 0 };
  } else profile = { vus: number('vus', 1, 200), duration: number('duration', 1, 3600), ramp: number('ramp', 0, 600) };
  return { url: url.href, method, environment, production: input.production, ...(input.systemId ? { system: input.system, systemId: input.systemId, environmentId: input.environmentId } : {}), ...profile, p95: number('p95', 1, 60000), errorPct: number('errorPct', 0, 100), ...(expectedStatus ? { expectedStatus } : {}), ...(expectedBody ? { expectedBody } : {}) };
}

export function validateRequest(input, method) {
  const token = input.token || '';
  if (typeof token !== 'string' || token.length > 4096 || (token && (!/^[\x21-\x7e]+$/.test(token)))) throw new Error('Token Bearer inválido: use caracteres visíveis sem espaços.');
  const entries = input.headers ?? [];
  if (!Array.isArray(entries) || entries.length > 20) throw new Error('Informe no máximo 20 cabeçalhos.');
  const headers = Object.create(null), seen = new Set();
  const forbidden = new Set(['authorization', 'host', 'content-length', 'transfer-encoding', 'connection']);
  for (const entry of entries) {
    if (!entry || typeof entry.name !== 'string' || typeof entry.value !== 'string') throw new Error('Cabeçalho inválido.');
    const name = entry.name.trim(), lower = name.toLowerCase(), value = entry.value;
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || name.length > 100 || forbidden.has(lower) || seen.has(lower)) throw new Error('Nome de cabeçalho inválido, reservado ou duplicado. Use o campo Bearer para Authorization.');
    if (value.length > 4096 || /[\r\n\x00-\x1f\x7f]/.test(value)) throw new Error('Valor de cabeçalho inválido.');
    seen.add(lower); headers[name] = value;
  }
  const queryEntries = input.queryParams ?? [];
  if (!Array.isArray(queryEntries) || queryEntries.length > 20) throw new Error('Informe no máximo 20 parâmetros de consulta.');
  const searchParams = new URLSearchParams();
  for (const entry of queryEntries) {
    if (!entry || typeof entry.name !== 'string' || typeof entry.value !== 'string') throw new Error('Parâmetro de consulta inválido.');
    const name = entry.name.trim();
    if (!/^[A-Za-z0-9_.-]{1,100}$/.test(name)) throw new Error('Nome de parâmetro de consulta inválido.');
    if (entry.value.length > 2048 || /[\r\n\x00-\x1f\x7f]/.test(entry.value)) throw new Error('Valor de parâmetro de consulta inválido.');
    searchParams.append(name, entry.value);
  }
  const query = searchParams.toString();
  const jsonBody = input.jsonBody || '';
  if (typeof jsonBody !== 'string' || jsonBody.length > 12000) throw new Error('Corpo JSON inválido ou muito grande.');
  if (jsonBody.trim()) {
    if (!['POST', 'PUT', 'PATCH'].includes(method)) throw new Error('Corpo JSON é permitido apenas para POST, PUT e PATCH.');
    try { JSON.parse(jsonBody); } catch { throw new Error('O corpo precisa conter JSON válido.'); }
    const contentType = Object.entries(headers).find(([name]) => name.toLowerCase() === 'content-type');
    if (contentType && !/^application\/json(?:\s*;|$)/i.test(contentType[1].trim())) throw new Error('Para corpo JSON, Content-Type deve ser application/json.');
    if (!contentType) headers['Content-Type'] = 'application/json';
  }
  if (token) headers.Authorization = `Bearer ${token}`;
  return { headers, body: jsonBody.trim() ? jsonBody : null, ...(query ? { query } : {}) };
}

export function scriptFor(c, { editable = false } = {}) {
  const checks = [];
  if (c.expectedStatus) checks.push(`"status HTTP esperado": r => r.status === ${c.expectedStatus}`);
  if (c.expectedBody) checks.push(`"corpo contém trecho esperado": r => typeof r.body === "string" && r.body.includes(${JSON.stringify(c.expectedBody)})`);
  const url = editable ? '__ENV.PULSE_BASE_URL' : JSON.stringify(c.url);
  const call = `request.query ? http.request(${JSON.stringify(c.method)}, ${url} + "?" + request.query, request.body, { headers: request.headers, redirects: 0 }) : http.request(${JSON.stringify(c.method)}, ${url}, request.body, { headers: request.headers, redirects: 0 })`;
  const imports = checks.length ? `import http from 'k6/http';\nimport { check } from 'k6';\n` : `import http from 'k6/http';\n`;
  const exec = checks.length ? `const res = ${call}; check(res, { ${checks.join(', ')} });` : `${call};`;
  const stages = c.stages ? c.stages.map(stage => ({ duration: `${stage.duration}s`, target: stage.target })) : [...(c.ramp ? [{ duration: `${c.ramp}s`, target: c.vus }] : []), { duration: `${c.duration}s`, target: c.vus }];
  return `${imports}export const options = ${JSON.stringify({ stages, thresholds: { http_req_duration: [`p(95)<${c.p95}`], http_req_failed: [`rate<=${c.errorPct / 100}`] } }, null, editable ? 2 : 0)};\nconst request = JSON.parse(__ENV.${editable ? 'PULSE_REQUEST' : 'QA_PULSE_REQUEST'} || '{}');\nexport default function () { ${exec} }\n`;
}

// Only accept the exact generated program; never evaluate arbitrary JavaScript.
export function visualFromScript(source) {
  const unsupported = () => { throw new Error('Este script contém código ou opções que não podem ser representados no modo visual sem perda.'); };
  if (typeof source !== 'string' || Buffer.byteLength(source, 'utf8') > 131072) return unsupported();
  const marker = 'export const options = ', endMarker = ";\nconst request = JSON.parse(__ENV.PULSE_REQUEST || '{}');";
  const start = source.indexOf(marker), end = source.indexOf(endMarker, start);
  if (start < 0 || end < 0) return unsupported();
  let options;
  try { options = JSON.parse(source.slice(start + marker.length, end)); } catch { return unsupported(); }
  if (!options || !Array.isArray(options.stages) || !options.thresholds) return unsupported();
  const stages = options.stages.map(stage => {
    if (!stage || typeof stage.duration !== 'string' || !/^\d+s$/.test(stage.duration)) return unsupported();
    return { duration: Number(stage.duration.slice(0, -1)), target: stage.target };
  });
  const latency = options.thresholds.http_req_duration?.[0], errors = options.thresholds.http_req_failed?.[0];
  const p95 = /^p\(95\)<(\d+)$/.exec(latency || ''), rate = /^rate<=((?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i.exec(errors || '');
  const method = /http\.request\("(GET|POST|PUT|PATCH|DELETE)", __ENV\.PULSE_BASE_URL/.exec(source);
  if (!p95 || !rate || !method) return unsupported();
  const status = /"status HTTP esperado": r => r\.status === (\d+)/.exec(source);
  const body = /"corpo contém trecho esperado": r => typeof r\.body === "string" && r\.body\.includes\(("(?:\\.|[^"\\])*")\)/.exec(source);
  let expectedBody;
  try { expectedBody = body ? JSON.parse(body[1]) : ''; } catch { return unsupported(); }
  const candidate = { url: 'http://localhost/', environment: 'conversão', production: false, method: method[1], stages, p95: Number(p95[1]), errorPct: Number(rate[1]) * 100, expectedStatus: status?.[1], expectedBody };
  let config;
  try { config = validate(candidate); } catch { return unsupported(); }
  const normalized = source.slice(0, start + marker.length) + JSON.stringify(options, null, 2) + source.slice(end);
  if (scriptFor(config, { editable: true }) !== normalized) return unsupported();
  return { method: config.method, stages: config.stages, p95: config.p95, errorPct: config.errorPct, expectedStatus: config.expectedStatus || '', expectedBody: config.expectedBody || '' };
}
function k6Status() {
  const result = spawnSync('k6', ['version'], { encoding: 'utf8', timeout: 3000 });
  return result.status === 0 ? { available: true, version: result.stdout.trim() } : { available: false, version: null };
}
async function save(run, outputDir = output) { await mkdir(outputDir, { recursive: true }); await writeFile(join(outputDir, `${run.id}.json`), JSON.stringify(run, null, 2)); }
async function history(outputDir = output) {
  let names; try { names = await readdir(outputDir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const entries = await Promise.all(names.filter(n => /^[a-f0-9-]{36}\.json$/.test(n)).map(async n => { try { return JSON.parse(await readFile(join(outputDir, n), 'utf8')); } catch { return null; } }));
  return entries.filter(Boolean).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
const TREND_BUCKET_KEYS = {
  http_req_duration: 'durations',
  http_req_waiting: 'waiting',
  http_req_blocked: 'blocked',
  http_req_connecting: 'connecting',
  http_req_tls_handshaking: 'tls',
  http_req_sending: 'sending',
  http_req_receiving: 'receiving',
  iteration_duration: 'iterDurations'
};

export function recordPoint(run, event) {
  if (event?.type !== 'Point') return;
  const value = event.data?.value;
  if (!Number.isFinite(value)) return;
  const browserMetric = { browser_web_vital_lcp: 'lcp', browser_web_vital_inp: 'inp', pulse_browser_interaction_inp: 'inp', browser_web_vital_cls: 'cls' }[event.metric];
  if (run.config?.mode === 'browser' && browserMetric) { (run.browserVitals ||= {})[browserMetric] = value; return; }
  if (event.metric === 'checks') {
    const name = String(event.data?.tags?.check || 'verificação');
    if (!run.checks) run.checks = Object.create(null);
    if (!run.checks[name]) run.checks[name] = { passes: 0, fails: 0 };
    if (value >= 1) run.checks[name].passes += 1; else run.checks[name].fails += 1;
    return;
  }
  const trendKey = TREND_BUCKET_KEYS[event.metric];
  if (!trendKey && !['http_reqs', 'http_req_failed', 'vus', 'vus_max', 'iterations', 'data_received', 'data_sent'].includes(event.metric)) return;
  if (event.metric === 'vus_max') {
    run.metrics.vusMax = Math.max(run.metrics.vusMax || 0, value);
    return;
  }
  const parsedTime = Date.parse(event.data?.time);
  const eventMs = Number.isFinite(parsedTime) ? parsedTime : Date.now();
  const startedMs = Date.parse(run.startedAt);
  const sec = Math.max(0, Math.floor((eventMs - (Number.isFinite(startedMs) ? startedMs : eventMs)) / 1000));
  if (!run.buckets) run.buckets = new Map();
  let bucket = run.buckets.get(sec);
  if (!bucket) {
    bucket = {
      requests: 0, errors: 0, vus: null, iterations: 0, dataReceived: 0, dataSent: 0,
      durations: [], waiting: [], blocked: [], connecting: [], tls: [], sending: [], receiving: [], iterDurations: []
    };
    run.buckets.set(sec, bucket);
  }
  if (event.metric === 'http_reqs') {
    run.metrics.requests += value; bucket.requests += value;
    const tags = event.data?.tags;
    if (tags && ('status' in tags || 'error' in tags || 'error_code' in tags)) {
      if (!run.statusCounts) run.statusCounts = Object.create(null);
      const statusKey = tags.status && tags.status !== '0' ? String(tags.status) : 'erro_rede';
      run.statusCounts[statusKey] = (run.statusCounts[statusKey] || 0) + value;
    }
  }
  else if (event.metric === 'http_req_failed') { run.metrics.errors += value; bucket.errors += value; }
  else if (event.metric === 'vus') { run.metrics.vus = value; bucket.vus = value; }
  else if (event.metric === 'iterations') { run.metrics.iterations = (run.metrics.iterations || 0) + value; bucket.iterations += value; }
  else if (event.metric === 'data_received') { run.metrics.dataReceived = (run.metrics.dataReceived || 0) + value; bucket.dataReceived += value; }
  else if (event.metric === 'data_sent') { run.metrics.dataSent = (run.metrics.dataSent || 0) + value; bucket.dataSent += value; }
  else if (trendKey) {
    if (event.metric === 'http_req_duration') {
      run.samples.push(value);
      if (run.samples.length > 10000) run.samples.shift();
    }
    if (!bucket[trendKey]) bucket[trendKey] = [];
    if (bucket[trendKey].length < 2000) bucket[trendKey].push(value);
  }
}

function statsOf(values, digits = 1) {
  if (!values || !values.length) return { avg: null, p90: null, p95: null };
  const sorted = [...values].sort((a, b) => a - b);
  let sum = 0;
  for (const v of sorted) sum += v;
  const round = v => Number(v.toFixed(digits));
  return {
    avg: round(sum / sorted.length),
    p90: round(sorted[Math.ceil(sorted.length * 0.90) - 1]),
    p95: round(sorted[Math.ceil(sorted.length * 0.95) - 1])
  };
}

export function buildSeries(buckets) {
  if (!buckets || !buckets.size) return [];
  const keys = [...buckets.keys()].sort((a, b) => a - b);
  const maxSec = Math.min(keys[keys.length - 1], 4200);
  const slots = [];
  let lastVus = 0;
  for (let sec = 0; sec <= maxSec; sec += 1) {
    const bucket = buckets.get(sec);
    if (bucket?.vus != null) lastVus = bucket.vus;
    slots.push({
      t: sec,
      requests: bucket?.requests || 0,
      errors: bucket?.errors || 0,
      vus: lastVus,
      iterations: bucket?.iterations || 0,
      dataReceived: bucket?.dataReceived || 0,
      dataSent: bucket?.dataSent || 0,
      durations: bucket?.durations || [],
      waiting: bucket?.waiting || [],
      blocked: bucket?.blocked || [],
      connecting: bucket?.connecting || [],
      tls: bucket?.tls || [],
      sending: bucket?.sending || [],
      receiving: bucket?.receiving || [],
      iterDurations: bucket?.iterDurations || []
    });
  }
  const step = slots.length > 120 ? Math.ceil(slots.length / 120) : 1;
  const series = [];
  for (let i = 0; i < slots.length; i += step) {
    const group = slots.slice(i, i + step);
    const span = group.length;
    let totalReqs = 0, totalErrors = 0, totalIters = 0, totalRx = 0, totalTx = 0, vus = 0;
    const durations = [], waiting = [], blocked = [], connecting = [], tls = [], sending = [], receiving = [], iterDurations = [];
    for (const slot of group) {
      totalReqs += slot.requests;
      totalErrors += slot.errors;
      totalIters += slot.iterations;
      totalRx += slot.dataReceived;
      totalTx += slot.dataSent;
      if (slot.vus > vus) vus = slot.vus;
      durations.push(...slot.durations);
      waiting.push(...slot.waiting);
      blocked.push(...slot.blocked);
      connecting.push(...slot.connecting);
      tls.push(...slot.tls);
      sending.push(...slot.sending);
      receiving.push(...slot.receiving);
      iterDurations.push(...slot.iterDurations);
    }
    const dur = statsOf(durations, 1);
    const wait = statsOf(waiting, 2);
    const blk = statsOf(blocked, 2);
    const conn = statsOf(connecting, 2);
    const tlsStats = statsOf(tls, 2);
    const send = statsOf(sending, 2);
    const recv = statsOf(receiving, 2);
    const iter = statsOf(iterDurations, 1);
    const rps = Number((totalReqs / span).toFixed(2));
    const errorPct = totalReqs ? Number(((totalErrors / totalReqs) * 100).toFixed(2)) : 0;
    series.push({
      t: group[group.length - 1].t,
      rps,
      p95: dur.p95,
      p90: dur.p90,
      avg: dur.avg,
      errorPct,
      errors: totalErrors,
      vus,
      waitingP95: wait.p95,
      waitingAvg: wait.avg,
      blockedP95: blk.p95,
      blockedAvg: blk.avg,
      connectingP95: conn.p95,
      connectingAvg: conn.avg,
      tlsP95: tlsStats.p95,
      tlsAvg: tlsStats.avg,
      sendingP95: send.p95,
      sendingAvg: send.avg,
      receivingP95: recv.p95,
      receivingAvg: recv.avg,
      iterP95: iter.p95,
      iterAvg: iter.avg,
      iterRate: Number((totalIters / span).toFixed(2)),
      rxRate: Number((totalRx / span).toFixed(1)),
      txRate: Number((totalTx / span).toFixed(1))
    });
  }
  return series;
}
function publicRun(run) {
  if (!run) return null;
  const { child, samples, buckets, ...data } = run;
  const sorted = [...samples].sort((a, b) => a - b);
  const elapsedSec = Math.max(((run.endedAt ? Date.parse(run.endedAt) : Date.now()) - Date.parse(run.startedAt)) / 1000, 1);
  const metrics = {
    ...data.metrics,
    p95: sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null,
    rps: data.metrics.requests / elapsedSec,
    iterRate: (data.metrics.iterations || 0) / elapsedSec,
    rxRate: (data.metrics.dataReceived || 0) / elapsedSec,
    txRate: (data.metrics.dataSent || 0) / elapsedSec
  };
  return { ...data, statusCounts: data.statusCounts || {}, checks: data.checks || {}, metrics, series: buckets ? buildSeries(buckets) : (data.series || []) };
}
export function k6FailureMessage({ code, signal, spawnFailed = false }) {
  if (spawnFailed) return 'Não foi possível iniciar o k6. Confira se ele está instalado e disponível no PATH e reinicie o painel.';
  if (code === 104) return 'O k6 rejeitou a configuração. Revise as opções de carga e os limites do script antes de tentar novamente.';
  if (code === 107) return 'O k6 não conseguiu carregar ou executar o script. Revise o código, as opções e os imports; arquivos auxiliares não são importados pelo painel.';
  if (signal) return 'O processo k6 foi encerrado por um sinal externo. Verifique o ambiente local e tente novamente.';
  return `O k6 encerrou com código ${Number.isInteger(code) ? code : 'desconhecido'}. Revise a configuração e o ambiente local antes de tentar novamente.`;
}
async function start(config, request, { source, variables, outputDir = output } = {}) {
  if (active || starting) throw new Error('Já existe uma execução em andamento.');
  starting = true;
  try {
  if (!k6Status().available) throw new Error('k6 não encontrado no PATH. Instale o k6 e reinicie o QA Pulse.');
  const id = randomUUID();
  await mkdir(outputDir, { recursive: true });
  const scriptPath = join(outputDir, `${id}.js`);
  const summaryPath = join(outputDir, `${id}.summary.tmp`);
  const reportPath = join(outputDir, `${id}.k6.html`);
  await writeFile(scriptPath, source ?? scriptFor(config), { mode: 0o600 });
  const run = { id, config, status: 'executando', startedAt: new Date().toISOString(), endedAt: null, metrics: { requests: 0, errors: 0, vus: 0, vusMax: 0, iterations: 0, dataReceived: 0, dataSent: 0, p95: null, rps: 0 }, statusCounts: Object.create(null), checks: Object.create(null), summary: null, message: null, k6Report: false, samples: [], buckets: new Map() };
  active = run;
  const privateBrowserQuery = config.mode === 'browser' && config.hasQuery;
  const child = spawn('k6', ['run', '--quiet', '--out', 'json=-', ...(!privateBrowserQuery ? ['--summary-export', summaryPath] : []), scriptPath], {
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      ...(source === undefined ? process.env : { PATH: process.env.PATH || '', ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) }),
      ...(source === undefined ? { QA_PULSE_REQUEST: JSON.stringify(request) } : variables),
      ...(config.mode === 'browser' && process.env.K6_BROWSER_EXECUTABLE_PATH ? { K6_BROWSER_EXECUTABLE_PATH: process.env.K6_BROWSER_EXECUTABLE_PATH } : {}),
      ...(!privateBrowserQuery ? { K6_WEB_DASHBOARD: 'true', K6_WEB_DASHBOARD_PORT: '-1', K6_WEB_DASHBOARD_PERIOD: '1s', K6_WEB_DASHBOARD_EXPORT: reportPath } : {})
    }
  });
  run.child = child;
  createInterface({ input: child.stdout }).on('line', line => {
    let event; try { event = JSON.parse(line); } catch { return; }
    recordPoint(run, event);
  });
  let spawnFailed = false;
  child.on('error', () => { spawnFailed = true; });
  child.on('close', async (code, signal) => {
    run.endedAt = new Date().toISOString();
    try { run.summary = JSON.parse(await readFile(summaryPath, 'utf8')); } catch { /* interrupted or unable to produce a summary */ }
    try { const info = await stat(reportPath); run.k6Report = info.size > 0; } catch { run.k6Report = false; }
    run.status = run.stopRequested ? 'interrompido' : code === 0 ? 'concluído' : code === 99 ? 'limites excedidos' : 'falhou';
    run.message = run.status === 'falhou' ? (config.mode === 'browser' && !spawnFailed ? 'O teste de página falhou. Confira se o Chromium está instalado e acessível, se a página abre e se o seletor identifica uma ação na mesma página. Consulte a documentação para configurar o navegador.' : k6FailureMessage({ code, signal, spawnFailed })) : null;
    try { await save(publicRun(run), outputDir); } catch (error) { console.error('Erro ao salvar execução:', error.message); }
    const { unlink } = await import('node:fs/promises');
    await Promise.allSettled([unlink(scriptPath), unlink(summaryPath)]);
    if (active === run) active = null;
  });
  return publicRun(run);
  } finally { starting = false; }
}
function runFolderDialog({ command, args, isCancelled }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, 120000);
    child.stdout.on('data', chunk => { stdout += chunk.toString(); });
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error('Tempo esgotado ao aguardar a seleção da pasta.'));
      if (code === 0) {
        const trimmed = stdout.trim();
        if (!trimmed) return resolve({ cancelled: true, folder: null });
        const folder = trimmed.length > 1 && !/^[A-Za-z]:[\\/]+$/.test(trimmed) ? trimmed.replace(/[\\/]+$/, '') : trimmed;
        return resolve({ cancelled: false, folder });
      }
      if (isCancelled(code, stderr)) return resolve({ cancelled: true, folder: null });
      reject(new Error('Não foi possível abrir o seletor de pastas. Informe o caminho manualmente.'));
    });
  });
}
export async function selectFolder(platform = process.platform, runner = runFolderDialog) {
  if (platform === 'darwin') {
    return runner({
      command: 'osascript',
      args: ['-e', 'activate', '-e', 'POSIX path of (choose folder with prompt "Selecione a pasta do QA Agent")'],
      isCancelled: (code, stderr) => code === 1 && /(-128|User canceled)/i.test(stderr)
    }).catch(error => {
      if (error.code === 'ENOENT') throw new Error('Seletor de pastas indisponível neste ambiente. Informe o caminho manualmente.');
      throw error;
    });
  }
  if (platform === 'win32') {
    const script = 'Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = "Selecione a pasta do QA Agent"; if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath } else { exit 1 }';
    return runner({
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-STA', '-Command', script],
      isCancelled: code => code === 1
    }).catch(error => {
      if (error.code === 'ENOENT') throw new Error('Seletor de pastas indisponível neste ambiente. Informe o caminho manualmente.');
      throw error;
    });
  }
  const candidates = [
    { command: 'zenity', args: ['--file-selection', '--directory', '--title=Selecione a pasta do QA Agent'], isCancelled: code => code === 1 || code === 5 },
    { command: 'kdialog', args: ['--getexistingdirectory', '.', '--title', 'Selecione a pasta do QA Agent'], isCancelled: code => code === 1 }
  ];
  for (const candidate of candidates) {
    try { return await runner(candidate); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  throw new Error('Seletor de pastas indisponível neste ambiente. Informe o caminho manualmente.');
}
function cleanKeyNames(items, pattern, errorMessage, { isReserved = () => false, caseInsensitive = true, allowDuplicates = false } = {}) {
  if (items == null) return [];
  if (!Array.isArray(items) || items.length > 20) throw new Error(errorMessage);
  const seen = new Set(), result = [];
  for (const item of items) {
    if (typeof item !== 'string') throw new Error(errorMessage);
    const name = item.trim();
    if (!name) continue;
    if (!pattern.test(name) || isReserved(name)) throw new Error(errorMessage);
    const key = caseInsensitive ? name.toLowerCase() : name;
    if (!allowDuplicates && seen.has(key)) continue;
    seen.add(key);
    result.push(name);
  }
  return result;
}
function reply(res, status, data) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(data)); }
async function body(req, limit = 16384) {
  let text = ''; for await (const chunk of req) { text += chunk; if (text.length > limit) throw new Error('Dados muito grandes.'); }
  try { return JSON.parse(text); } catch { throw new Error('Dados inválidos.'); }
}
export function createServer({ pickFolder = selectFolder, outputDir = output } = {}) {
  let browsing = false;
  const scripts = createScripts(join(dirname(outputDir), 'scripts-k6'));
  const tests = createTestCatalog(join(dirname(outputDir), 'testes.json'));
  async function linkedTest(input, kind) { if (!input.testId) return {}; const test = await tests.get(input.testId); if (test.kind !== kind) throw new Error('O tipo de teste salvo não corresponde à execução.'); return { testId: test.id, testName: test.name }; }
  return http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || '';
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host)) return reply(res, 403, { error: 'Host não permitido.' });
      if (req.method !== 'GET') {
        const origin = req.headers.origin;
        if (!origin || origin !== `http://${host}` || !req.headers['content-type']?.startsWith('application/json')) return reply(res, 403, { error: 'Origem não permitida.' });
      }
      const path = new URL(req.url, `http://${host}`).pathname;
      if (req.method === 'GET' && types[path]) { const [file, type] = types[path]; res.writeHead(200, { 'Content-Type': type, 'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff' }); return res.end(await readFile(join(root, 'public', file))); }
      if (req.method === 'GET' && path === '/api/status') return reply(res, 200, { k6: k6Status(), active: publicRun(active) });
      if (req.method === 'GET' && path === '/api/history') return reply(res, 200, await history(outputDir));
      if (req.method === 'POST' && path === '/api/history/delete') {
        const { id } = await body(req);
        if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw new Error('Execução inválida.');
        if (active && active.id === id) return reply(res, 409, { error: 'Não é possível excluir uma execução em andamento.' });
        try { await unlink(join(outputDir, `${id}.json`)); }
        catch (error) { if (error.code === 'ENOENT') return reply(res, 404, { error: 'Execução não encontrada no histórico.' }); throw error; }
        await unlink(join(outputDir, `${id}.k6.html`)).catch(() => {});
        return reply(res, 200, { ok: true });
      }
      const reportMatch = path.match(/^\/api\/runs\/([a-f0-9-]{36})\/k6-report$/);
      if (req.method === 'GET' && reportMatch) {
        const reportId = reportMatch[1];
        let html;
        try { html = await readFile(join(outputDir, `${reportId}.k6.html`)); }
        catch (error) {
          if (error.code === 'ENOENT') return reply(res, 404, { error: 'Relatório do k6 não disponível para esta execução.' });
          throw error;
        }
        const download = new URL(req.url, `http://${host}`).searchParams.get('download') === '1';
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:",
          'X-Content-Type-Options': 'nosniff',
          ...(download ? { 'Content-Disposition': `attachment; filename="k6-relatorio-${reportId}.html"` } : {})
        });
        return res.end(html);
      }
      if (req.method === 'GET' && path === '/api/systems') return reply(res, 200, await catalog.read());
      if (req.method === 'POST' && path === '/api/systems/save') return reply(res, 200, await catalog.save(await body(req)));
      if (req.method === 'POST' && path === '/api/systems/delete') return reply(res, 200, await catalog.remove((await body(req)).id));
      if (req.method === 'POST' && path === '/api/import/browse') {
        await body(req);
        if (browsing) return reply(res, 409, { error: 'Já existe um seletor de pastas aberto.' });
        browsing = true;
        try { return reply(res, 200, await pickFolder()); }
        finally { browsing = false; }
      }
      if (req.method === 'POST' && path === '/api/import/preview') return reply(res, 200, await previewAgent((await body(req)).folder));
      if (req.method === 'POST' && path === '/api/import/confirm') return reply(res, 200, await catalog.import((await body(req)).systems));
      if (req.method === 'GET' && path === '/api/tests') return reply(res, 200, await tests.list());
      if (req.method === 'POST' && path === '/api/tests/delete') return reply(res, 200, await tests.remove((await body(req)).id));
      if (req.method === 'POST' && path === '/api/tests/save') {
        const input = await body(req), source = input.settings || {};
        if (!['http', 'script'].includes(input.kind)) throw new Error('Tipo de teste inválido.');
        const resolved = source.systemId ? resolveTarget(await catalog.read(), { ...source, path: input.kind === 'script' ? '' : source.path }) : source;
        const url = cleanUrl(resolved.url), environment = typeof resolved.environment === 'string' ? resolved.environment.trim() : '';
        if (!environment || environment.length > 80 || typeof resolved.production !== 'boolean') throw new Error('Informe um ambiente válido.');
        const target = source.systemId ? { systemId: resolved.systemId, environmentId: resolved.environmentId, ...(input.kind === 'http' ? { path: String(source.path || '') } : {}) } : { url, environment, production: resolved.production };
        let settings;
        if (input.kind === 'http') {
          const config = validate({ ...resolved, productionConfirmation: 'PRODUÇÃO' });
          const queryParamNames = cleanKeyNames(source.queryParamNames, /^[A-Za-z0-9_.-]{1,100}$/, 'Nome de parâmetro de consulta inválido.', { caseInsensitive: false, allowDuplicates: true });
          const forbiddenHeaders = new Set(['authorization', 'host', 'content-length', 'transfer-encoding', 'connection']);
          const headerNames = cleanKeyNames(source.headerNames, /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/, 'Nome de cabeçalho inválido, reservado ou duplicado.', { isReserved: n => forbiddenHeaders.has(n.toLowerCase()) });
          const usesBearer = Boolean(source.usesBearer);
          const usesJsonBody = Boolean(source.usesJsonBody && ['POST', 'PUT', 'PATCH'].includes(config.method));
          settings = {
            ...target,
            method: config.method,
            vus: config.vus,
            duration: config.duration,
            ramp: config.ramp,
            ...(config.stages ? { stages: config.stages } : {}),
            p95: config.p95,
            errorPct: config.errorPct,
            ...(config.expectedStatus ? { expectedStatus: config.expectedStatus } : {}),
            ...(config.expectedBody ? { expectedBody: config.expectedBody } : {}),
            ...(queryParamNames.length ? { queryParamNames } : {}),
            ...(headerNames.length ? { headerNames } : {}),
            ...(usesBearer ? { usesBearer: true } : {}),
            ...(usesJsonBody ? { usesJsonBody: true } : {})
          };
        } else {
          const script = await scripts.get(source.scriptId);
          const variableNames = cleanKeyNames(source.variableNames, /^[A-Za-z_][A-Za-z0-9_]{0,79}$/, 'Nome de variável inválido, duplicado ou reservado.', {
            isReserved: n => { const u = n.toUpperCase(); return u.startsWith('K6_') || u.startsWith('QA_PULSE_') || u === 'PULSE_BASE_URL'; }
          });
          settings = { ...target, scriptId: script.id, scriptName: script.name, scriptHash: script.hash, ...(variableNames.length ? { variableNames } : {}) };
        }
        return reply(res, 200, await tests.save({ id: input.id, name: input.name, kind: input.kind, settings }));
      }
      if (req.method === 'GET' && path === '/api/scripts') return reply(res, 200, await scripts.list());
      const scriptMatch = path.match(/^\/api\/scripts\/([0-9a-f-]{36})$/);
      if (req.method === 'GET' && scriptMatch) return reply(res, 200, await scripts.get(scriptMatch[1]));
      if (req.method === 'POST' && path === '/api/scripts/import') return reply(res, 201, await scripts.add(await body(req, 270000)));
      if (req.method === 'POST' && path === '/api/scripts/run') {
        const input = await body(req, 270000);
        if (input.trusted !== true) throw new Error('Confirme que revisou e confia no script.');
        const script = await scripts.get(input.scriptId);
        if (input.hash !== script.hash) throw new Error('O script mudou. Revise-o novamente antes de executar.');
        const destination = input.systemId ? resolveTarget(await catalog.read(), { ...input, path: '' }) : input;
        const url = cleanUrl(destination.url);
        const environment = typeof destination.environment === 'string' ? destination.environment.trim() : '';
        if (!environment || environment.length > 80 || typeof destination.production !== 'boolean') throw new Error('Informe o ambiente e sua classificação.');
        if (destination.production && !isProductionConfirmed(input.productionConfirmation)) throw new Error('Digite producao para confirmar a execução em produção.');
        const variables = validateVariables(input.variables || []);
        variables.PULSE_BASE_URL = url;
        const link = await linkedTest(input, 'script');
        const config = { ...link, mode: 'script', scriptName: script.name, scriptHash: script.hash, method: 'SCRIPT', url, environment, production: destination.production, ...(destination.systemId ? { system: destination.system, systemId: destination.systemId, environmentId: destination.environmentId } : {}) };
        return reply(res, 201, await start(config, null, { source: script.source, variables, outputDir }));
      }
      if (req.method === 'POST' && path === '/api/scripts/from-http') {
        const input = await body(req, 270000);
        const target = input.systemId ? resolveTarget(await catalog.read(), input) : input;
        const config = validate({ ...target, productionConfirmation: 'PRODUÇÃO' });
        const request = validateRequest(input, config.method);
        return reply(res, 200, { source: scriptFor(config, { editable: true }), request, target: { url: config.url, environment: config.environment, production: config.production } });
      }
      if (req.method === 'POST' && path === '/api/scripts/to-http') return reply(res, 200, visualFromScript((await body(req, 270000)).source));
      if (req.method === 'POST' && path === '/api/run') { const input = await body(req); const config = { ...validate(input.systemId ? resolveTarget(await catalog.read(), input) : input), ...await linkedTest(input, 'http') }; const request = validateRequest(input, config.method); return reply(res, 201, await start(config, request, { outputDir })); }
      if (req.method === 'POST' && path === '/api/browser/run') {
        const input = await body(req);
        const config = validateBrowserTest(input);
        return reply(res, 201, await start(config, null, { source: browserScript(), variables: { PULSE_PAGE_URL: new URL(input.url).href, PULSE_PAGE_SELECTOR: config.selector || '' }, outputDir }));
      }
      if (req.method === 'POST' && path === '/api/stop') { if (!active) return reply(res, 409, { error: 'Não há execução em andamento.' }); active.stopRequested = true; active.child.kill('SIGINT'); return reply(res, 200, { ok: true }); }
      return reply(res, 404, { error: 'Não encontrado.' });
    } catch (error) { return reply(res, 400, { error: error.message }); }
  });
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const server = createServer(); server.listen(port, '127.0.0.1', () => console.log(`QA Pulse disponível em http://localhost:${port}`));
  const shutdown = () => { if (active) active.child.kill('SIGINT'); server.close(); };
  process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
}
