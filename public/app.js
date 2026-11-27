import { compareRuns } from './comparison.js';
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const titles = { overview: 'Visão geral', systems: 'Sistemas', tests: 'Catálogo de testes', scripts: 'Scripts k6', compare: 'Comparar', new: 'Novo teste', execution: 'Execução', history: 'Histórico' };
let current = 'overview', selected = null, running = null, records = [];
function navigate(view) {
  current = view;
  document.querySelectorAll('.view').forEach(el => { el.hidden = el.id !== `view-${view}`; });
  document.querySelectorAll('.nav').forEach(el => { el.classList.toggle('active', el.dataset.view === view); });
  $('#header-title').textContent = titles[view];
  if (view === 'execution') renderExecution();
  if (view === 'systems') loadSystems();
  if (view === 'tests') loadTests();
  if (view === 'scripts') loadScripts();
  if (view === 'compare') updateComparisonOptions();
}
document.querySelectorAll('[data-view],[data-go]').forEach(el => el.addEventListener('click', () => navigate(el.dataset.view || el.dataset.go)));
const theme = localStorage.getItem('qa-pulse-theme') || 'light';
document.documentElement.dataset.theme = theme;
$('#theme').addEventListener('click', () => { const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'; document.documentElement.dataset.theme = next; localStorage.setItem('qa-pulse-theme', next); });
const form = $('#form');
form.elements.production.addEventListener('change', updateProduction);
async function api(path, options) { const response = await fetch(path, options); const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Não foi possível concluir a operação.'); return result; }
const post = data => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
let pendingRequest = null;
const previewBox = $('#request-preview');
function invalidatePreview() { pendingRequest = null; previewBox.hidden = true; }
form.addEventListener('input', invalidatePreview);
form.addEventListener('change', invalidatePreview);
function updateBodyAvailability() {
  const available = ['POST', 'PUT', 'PATCH'].includes(form.elements.method.value);
  form.elements.jsonBody.disabled = !available;
  $('#json-body-label').hidden = !available;
}
form.elements.method.addEventListener('change', updateBodyAvailability);
updateBodyAvailability();
$('#add-header').addEventListener('click', () => {
  if ($('#header-fields').children.length >= 20) { $('#form-error').textContent = 'O limite é de 20 cabeçalhos.'; return; }
  const row = document.createElement('div'); row.className = 'header-row';
  row.innerHTML = '<label>Nome do cabeçalho<input class="header-name" maxlength="100" required placeholder="Ex.: Accept"></label><label>Valor<input class="header-value" type="password" maxlength="4096" autocomplete="off" required></label><button type="button" class="button subtle">Remover</button>';
  row.querySelector('button').addEventListener('click', () => { row.remove(); invalidatePreview(); });
  $('#header-fields').append(row); invalidatePreview();
});
form.addEventListener('submit', event => {
  event.preventDefault(); $('#form-error').textContent = '';
  const data = Object.fromEntries(new FormData(form));
  data.production = form.elements.production.checked;
  if (loadedHttpTest) data.testId = loadedHttpTest.id;
  data.headers = [...document.querySelectorAll('#header-fields .header-row')].map(row => ({ name: row.querySelector('.header-name').value, value: row.querySelector('.header-value').value }));
  if (data.jsonBody?.trim()) { try { JSON.parse(data.jsonBody); } catch { $('#form-error').textContent = 'O corpo precisa conter JSON válido.'; return; } }
  const system = systems.find(s => s.id === data.systemId), env = system?.environments.find(e => e.id === data.environmentId);
  let destination = data.url;
  if (env) { try { const base = new URL(env.url); base.pathname = `${base.pathname.replace(/\/+$/, '')}/`; destination = new URL((data.path || '').replace(/^\/+/, ''), base).href; } catch { $('#form-error').textContent = 'Caminho do endpoint inválido.'; return; } }
  pendingRequest = data;
  const headerNames = data.headers.map(h => h.name.trim()).filter(Boolean);
  if (data.jsonBody?.trim() && !headerNames.some(n => n.toLowerCase() === 'content-type')) headerNames.push('Content-Type');
  $('#request-preview-content').innerHTML = `<dl class="preview-list"><div><dt>Destino</dt><dd>${esc(data.method)} ${esc(destination)}</dd></div><div><dt>Ambiente</dt><dd>${system ? `${esc(system.name)} · ` : ''}${esc(env?.name || data.environment)}${(env?.production ?? data.production) ? ' · Produção' : ''}</dd></div><div><dt>Carga</dt><dd>${esc(data.vus)} VUs · ${esc(data.ramp)} s de rampa · ${esc(data.duration)} s no patamar</dd></div><div><dt>Limites</dt><dd>p95 &lt; ${esc(data.p95)} ms · erros ≤ ${esc(data.errorPct)}%</dd></div><div><dt>Autenticação</dt><dd>${data.token ? 'Bearer configurado · valor oculto' : 'Sem token Bearer'}</dd></div><div><dt>Cabeçalhos</dt><dd>${headerNames.length ? `${headerNames.map(esc).join(', ')} · valores ocultos` : 'Nenhum'}</dd></div><div><dt>Corpo</dt><dd>${data.jsonBody?.trim() ? 'JSON configurado · conteúdo oculto' : 'Sem corpo'}</dd></div></dl>`;
  previewBox.hidden = false; previewBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});
$('#confirm-run').addEventListener('click', async () => {
  if (!pendingRequest) return;
  const button = $('#confirm-run'); button.disabled = true; $('#form-error').textContent = '';
  try {
    running = await api('/api/run', post(pendingRequest)); selected = running;
    form.elements.token.value = ''; form.elements.jsonBody.value = ''; $('#header-fields').replaceChildren(); invalidatePreview();
    navigate('execution'); await refresh();
  } catch (error) { $('#form-error').textContent = error.message; invalidatePreview(); $('#form-error').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  finally { button.disabled = false; }
});
$('#stop').addEventListener('click', async () => { $('#stop').disabled = true; try { await api('/api/stop', post({})); } catch (error) { window.alert(error.message); } finally { $('#stop').disabled = false; } });
function svgChart({ title, caption, latestLabel, points, secondaryPoints = [], threshold = null, danger = false }) {
  const left = 6, top = 10, width = 308, height = 88, bottomY = top + height;
  if (!points.length) {
    return `<figure class="chart-card${danger ? ' chart-danger' : ''}"><figcaption class="chart-head"><div><strong>${esc(title)}</strong><span>${esc(caption)}</span></div><strong class="chart-value">${esc(latestLabel)}</strong></figcaption><div class="chart-empty">Sem amostras neste gráfico.</div></figure>`;
  }
  const minT = points[0].t, maxT = points[points.length - 1].t, spanT = Math.max(maxT - minT, 1);
  const maxVal = Math.max(...points.map(p => p.v), threshold ?? 0, 1);
  const xFor = t => (left + ((t - minT) / spanT) * width).toFixed(1);
  const yFor = (v, max) => (top + height - (Math.max(0, v) / max) * height).toFixed(1);
  let lineCoords, areaCoords, dotMarkup;
  if (points.length === 1) {
    const y = yFor(points[0].v, maxVal);
    lineCoords = `${left},${y} ${(left + width).toFixed(1)},${y}`;
    areaCoords = `${left},${bottomY} ${left},${y} ${(left + width).toFixed(1)},${y} ${(left + width).toFixed(1)},${bottomY}`;
    dotMarkup = `<circle class="chart-dot" cx="${(left + width / 2).toFixed(1)}" cy="${y}" r="3.5" />`;
  } else {
    lineCoords = points.map(p => `${xFor(p.t)},${yFor(p.v, maxVal)}`).join(' ');
    areaCoords = `${xFor(points[0].t)},${bottomY} ${lineCoords} ${xFor(points[points.length - 1].t)},${bottomY}`;
    const last = points[points.length - 1];
    dotMarkup = `<circle class="chart-dot" cx="${xFor(last.t)}" cy="${yFor(last.v, maxVal)}" r="3" />`;
  }
  let secondaryMarkup = '';
  if (secondaryPoints.length) {
    const maxSec = Math.max(...secondaryPoints.map(p => p.v), 1);
    const secCoords = secondaryPoints.length === 1
      ? `${left},${yFor(secondaryPoints[0].v, maxSec)} ${(left + width).toFixed(1)},${yFor(secondaryPoints[0].v, maxSec)}`
      : secondaryPoints.map(p => `${xFor(p.t)},${yFor(p.v, maxSec)}`).join(' ');
    secondaryMarkup = `<polyline class="chart-line-secondary" points="${secCoords}" />`;
  }
  const thresholdMarkup = threshold != null && Number.isFinite(threshold)
    ? `<line class="chart-threshold" x1="${left}" y1="${yFor(threshold, maxVal)}" x2="${left + width}" y2="${yFor(threshold, maxVal)}" />`
    : '';
  return `<figure class="chart-card${danger ? ' chart-danger' : ''}"><figcaption class="chart-head"><div><strong>${esc(title)}</strong><span>${esc(caption)}</span></div><strong class="chart-value">${esc(latestLabel)}</strong></figcaption><svg class="chart-svg" role="img" viewBox="0 0 320 120" aria-label="${esc(`${title}. ${caption}`)}"><title>${esc(`${title}. ${caption}`)}</title><line class="chart-axis" x1="${left}" y1="${bottomY}" x2="${left + width}" y2="${bottomY}" />${thresholdMarkup}<polygon class="chart-area" points="${areaCoords}" />${secondaryMarkup}<polyline class="chart-line" points="${lineCoords}" />${dotMarkup}<text class="chart-label" x="${left}" y="114">${esc(`${minT}s`)}</text><text class="chart-label" x="${left + width}" y="114" text-anchor="end">${esc(`${maxT}s`)}</text></svg></figure>`;
}
function renderCharts(run) {
  if (!Array.isArray(run.series) || !run.series.length) {
    return run.status === 'executando' ? '<p class="detail-note">Coletando pontos para os gráficos em tempo real...</p>' : '';
  }
  const p95Points = run.series.filter(p => p.p95 != null).map(p => ({ t: p.t, v: p.p95 }));
  const lastP95 = p95Points.length ? p95Points[p95Points.length - 1].v : null;
  const p95Danger = run.config.mode !== 'script' && p95Points.some(p => p.v >= run.config.p95);
  const rpsPoints = run.series.map(p => ({ t: p.t, v: p.rps }));
  const vuPoints = run.series.map(p => ({ t: p.t, v: p.vus }));
  const peakRps = Math.max(...rpsPoints.map(p => p.v), 0);
  const peakVus = Math.max(...vuPoints.map(p => p.v), 0);
  const lastRps = rpsPoints[rpsPoints.length - 1]?.v ?? 0;
  const errPoints = run.series.map(p => ({ t: p.t, v: p.errorPct }));
  const lastErr = errPoints[errPoints.length - 1]?.v ?? 0;
  const errDanger = errPoints.some(p => p.v > run.config.errorPct) || run.metrics.errors > 0;
  return `<div class="charts">${svgChart({ title: 'Latência p95', caption: run.config.mode === 'script' ? 'Limites definidos no script' : `Limite < ${run.config.p95} ms`, latestLabel: lastP95 == null ? '—' : `${lastP95.toFixed(0)} ms`, points: p95Points, threshold: run.config.p95, danger: p95Danger })}${svgChart({ title: 'Vazão e VUs', caption: `Pico ${peakRps.toFixed(1)} req/s · ${peakVus} VUs`, latestLabel: `${lastRps.toFixed(1)} req/s`, points: rpsPoints, secondaryPoints: vuPoints })}${svgChart({ title: 'Erros HTTP', caption: run.config.mode === 'script' ? 'Limites definidos no script' : `Limite ≤ ${run.config.errorPct}%`, latestLabel: `${lastErr.toFixed(1)}%`, points: errPoints, threshold: run.config.errorPct, danger: errDanger })}</div>`;
}
function summary(run, { actions = true } = {}) {
  const metrics = run.summary?.metrics || {};
  const duration = metrics.http_req_duration;
  const failed = metrics.http_req_failed;
  const threshold = (metric, name) => { const value = metric?.thresholds?.[name]; return typeof value === 'boolean' ? (value ? 'Excedido' : 'Atingido') : value && typeof value.ok === 'boolean' ? (value.ok ? 'Atingido' : 'Excedido') : 'Indisponível'; };
  const finalP95 = duration?.['p(95)'] ?? duration?.values?.['p(95)'];
  const finalRate = failed?.rate ?? failed?.values?.rate;
  const finalRequests = metrics.http_reqs?.count ?? metrics.http_reqs?.values?.count;
  const finalRps = metrics.http_reqs?.rate ?? metrics.http_reqs?.values?.rate;
  const p95 = finalP95 ?? run.metrics.p95;
  const errors = finalRate != null ? finalRate * 100 : run.metrics.requests ? run.metrics.errors / run.metrics.requests * 100 : null;
  const requests = finalRequests ?? run.metrics.requests;
  const rps = finalRps ?? run.metrics.rps;
  const badge = ['falhou', 'limites excedidos'].includes(run.status) ? 'bad' : '';
  const reportActions = actions && run.k6Report
    ? `<div class="run-report-actions"><a class="button subtle link-btn" href="/api/runs/${esc(run.id)}/k6-report" target="_blank" rel="noopener">Abrir relatório k6 ↗</a><a class="button subtle link-btn" href="/api/runs/${esc(run.id)}/k6-report?download=1" download="k6-relatorio-${esc(run.id)}.html">Baixar HTML do k6</a></div>`
    : '';
  return `<div class="run-top"><div><h2>${run.config.mode === 'script' ? `Script: ${esc(run.config.scriptName)} · destino declarado: ${esc(run.config.url)}` : `${esc(run.config.method)} ${esc(run.config.url)}`}</h2><div class="run-meta">${run.config.system ? `${esc(run.config.system)} · ` : ""}${esc(run.config.environment)}${run.config.testName ? ` · Teste: ${esc(run.config.testName)}` : ''}${run.config.production ? ' · Produção' : ''} · ${esc(new Date(run.startedAt).toLocaleString('pt-BR'))}</div></div><span class="badge ${badge}">${esc(run.status)}</span></div><div class="metrics"><div class="metric"><span>Requisições</span><strong>${Number(requests).toLocaleString('pt-BR')}</strong></div><div class="metric"><span>Vazão média</span><strong>${Number(rps).toFixed(1)} req/s</strong></div><div class="metric"><span>Latência p95</span><strong>${p95 == null ? '—' : `${Number(p95).toFixed(0)} ms`}</strong></div><div class="metric"><span>Erros HTTP</span><strong>${errors == null ? '—' : `${Number(errors).toFixed(1)}%`}</strong></div></div>${renderCharts(run)}<p class="detail-note">${run.config.mode === 'script' ? 'Carga e limites definidos pelo script. O destino informado é declarado e pode não corresponder às requisições.' : `Carga: ${esc(run.config.vus)} VUs · ${esc(run.config.duration)} s no patamar · rampa de ${esc(run.config.ramp)} s${run.status === 'executando' ? ` · VUs atuais: ${esc(run.metrics.vus)}<br>O p95 ao vivo usa as últimas 10 mil amostras e pode diferir do resultado final do k6.` : `<br>Limites: p95 &lt; ${esc(run.config.p95)} ms — ${threshold(duration, `p(95)<${run.config.p95}`)} · erros ≤ ${esc(run.config.errorPct)}% — ${threshold(failed, `rate<=${run.config.errorPct / 100}`)}${!actions && run.k6Report ? ' · Relatório k6 disponível' : ''}`}`}</p>${reportActions}${run.message ? `<p class="error">${esc(run.message)}</p>` : ''}`;
}
function renderExecution() { const run = running || selected; const area = $('#execution-content'); $('#stop').hidden = !running; area.className = run ? 'card run-card' : 'card empty'; area.innerHTML = run ? summary(run) : 'Nenhuma execução selecionada.'; }
function renderHistory() {
  const list = $('#history-list');
  const filter = $('#history-test-filter'); const selectedFilter = filter.value;
  const linked = new Map(); for (const run of records) if (run.config?.testId && !linked.has(run.config.testId)) linked.set(run.config.testId, run.config.testName || 'Teste salvo');
  filter.innerHTML = '<option value="">Todos os testes</option>' + [...linked].map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`).join('');
  if (linked.has(selectedFilter)) filter.value = selectedFilter;
  const visible = filter.value ? records.filter(r => r.config?.testId === filter.value) : records;
  if (!visible.length) { list.innerHTML = '<div class="card empty">Nenhuma execução salva ainda.</div>'; return; }
  list.innerHTML = visible.map((run, index) => `<button class="card run-card history-button" data-index="${index}" aria-label="Abrir execução ${esc(run.config.environment)} de ${esc(new Date(run.startedAt).toLocaleString('pt-BR'))}">${summary(run, { actions: false })}</button>`).join('');
  list.querySelectorAll('[data-index]').forEach(button => button.addEventListener('click', () => { selected = visible[Number(button.dataset.index)]; navigate('execution'); }));
}
$('#history-test-filter').addEventListener('change', renderHistory);
async function refresh() {
  try {
    const [status, history] = await Promise.all([api('/api/status'), api('/api/history')]);
    const previous = running; running = status.active; records = history;
    if (previous && !running) selected = records.find(run => run.id === previous.id) || previous;
    $('#k6-status').textContent = status.k6.available ? status.k6.version : 'Instale o k6 e reinicie o painel.';
    $('#k6-badge').textContent = status.k6.available ? 'Disponível' : 'Não encontrado'; $('#k6-badge').classList.toggle('bad', !status.k6.available);
    const latest = running || records[0]; $('#latest').className = latest ? 'card run-card' : 'card empty'; $('#latest').innerHTML = latest ? summary(latest) : 'Nenhuma execução ainda. Crie seu primeiro teste para começar.';
    if (current === 'execution') renderExecution();
    if (current === 'history') renderHistory();
    if (current === 'compare') updateComparisonOptions();
  } catch (error) { $('#k6-status').textContent = `Não foi possível conectar ao servidor: ${error.message}`; $('#k6-badge').textContent = 'Indisponível'; $('#k6-badge').classList.add('bad'); }
}
refresh(); setInterval(refresh, 2000);

let systems = [], editing = null, preview = [];
const systemSelect = $('#run-system'), environmentSelect = $('#run-environment');
function updateProduction() {
  const environment = systems.find(s => s.id === systemSelect.value)?.environments.find(e => e.id === environmentSelect.value);
  const production = systemSelect.value ? environment?.production : form.elements.production.checked;
  $('#production-warning').hidden = !production;
  form.elements.productionConfirmation.required = Boolean(production);
}
function updateRunEnvironment() {
  const system = systems.find(s => s.id === systemSelect.value);
  const previous = environmentSelect.value;
  environmentSelect.innerHTML = system ? system.environments.map(e => `<option value="${esc(e.id)}">${esc(e.name)}${e.production ? ' · Produção' : ''}</option>`).join('') : '';
  if (system?.environments.some(e => e.id === previous)) environmentSelect.value = previous;
  $('#run-environment-label').hidden = !system; $('#run-path-label').hidden = !system; $('#selected-base').hidden = !system; $('#manual-fields').hidden = Boolean(system);
  form.elements.url.required = !system; form.elements.environment.required = !system;
  for (const control of $('#manual-fields').querySelectorAll('input, select')) control.disabled = Boolean(system);
  updateBase();
}
function updateBase() { const env = systems.find(s => s.id === systemSelect.value)?.environments.find(e => e.id === environmentSelect.value); $('#selected-base').textContent = env ? `URL base: ${env.url}${env.production ? ' · Ambiente de produção' : ''}` : ''; updateProduction(); }
systemSelect.addEventListener('change', updateRunEnvironment); environmentSelect.addEventListener('change', updateBase);
async function loadSystems() {
  try {
    systems = await api('/api/systems');
    const previous = systemSelect.value;
    systemSelect.innerHTML = '<option value="">URL avulsa</option>' + systems.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
    if (systems.some(s => s.id === previous)) systemSelect.value = previous;
    updateRunEnvironment(); renderSystems();
  } catch (error) { $('#system-list').innerHTML = `<div class="error" role="alert">${esc(error.message)}</div>`; }
}
function renderSystems() {
  const list = $('#system-list');
  list.innerHTML = systems.length ? systems.map((s, i) => `<article class="card run-card"><div class="system-head"><h2>${esc(s.name)}</h2><div class="system-actions"><button class="button subtle" data-edit="${i}">Editar</button><button class="button subtle" data-delete="${i}">Excluir</button></div></div>${s.environments.map(e => `<div class="system-env"><div><strong>${esc(e.name)}</strong><p>${esc(e.url)}</p></div>${e.production ? '<span class="badge bad">Produção</span>' : ''}</div>`).join('')}</article>`).join('') : '<div class="card empty">Nenhum sistema cadastrado. Crie um sistema ou importe do QA Agent.</div>';
  list.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => openSystem(systems[Number(b.dataset.edit)])));
  list.querySelectorAll('[data-delete]').forEach(b => b.addEventListener('click', async () => { const s = systems[Number(b.dataset.delete)]; if (!window.confirm(`Excluir o sistema "${s.name}" do QA Pulse? O histórico será preservado.`)) return; try { await api('/api/systems/delete', post({ id: s.id })); await loadSystems(); } catch (error) { window.alert(error.message); } }));
}
function environmentRow(env = {}) {
  const row = document.createElement('div'); row.className = 'env-row'; row.dataset.id = env.id || '';
  row.innerHTML = `<div class="grid"><label>Nome do ambiente<input class="env-name" maxlength="80" required value="${esc(env.name || '')}" placeholder="Ex.: homologação"></label><label>URL base<input class="env-url" type="url" required value="${esc(env.url || '')}" placeholder="https://exemplo.com/api"></label><label class="wide check"><input class="env-production" type="checkbox" ${env.production ? 'checked' : ''}> Ambiente de produção</label></div><div class="actions"><button class="button subtle remove-env" type="button">Remover ambiente</button></div>`;
  row.querySelector('.remove-env').addEventListener('click', () => row.remove());
  return row;
}
function openSystem(system) {
  editing = system?.id || null; const f = $('#system-form'); f.hidden = false; f.elements.name.value = system?.name || ''; $('#system-form-title').textContent = editing ? 'Editar sistema' : 'Novo sistema'; $('#system-error').textContent = ''; $('#environment-fields').replaceChildren(...(system?.environments || [{}]).map(environmentRow)); f.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
$('#new-system').addEventListener('click', () => openSystem());
$('#cancel-system').addEventListener('click', () => { $('#system-form').hidden = true; });
$('#add-environment').addEventListener('click', () => $('#environment-fields').append(environmentRow()));
$('#system-form').addEventListener('submit', async event => {
  event.preventDefault(); const systemForm = event.currentTarget; $('#system-error').textContent = '';
  const environments = [...document.querySelectorAll('#environment-fields .env-row')].map(row => ({ id: row.dataset.id, name: row.querySelector('.env-name').value, url: row.querySelector('.env-url').value, production: row.querySelector('.env-production').checked }));
  try { await api('/api/systems/save', post({ id: editing, name: systemForm.elements.name.value, environments })); systemForm.hidden = true; await loadSystems(); } catch (error) { $('#system-error').textContent = error.message; }
});
const importForm = $('#import-form');
const importFolder = $('#import-folder');
const browseButton = $('#browse-folder');
const importSearchButton = $('#import-search');
function setImportBusy(busy) { browseButton.disabled = busy; importSearchButton.disabled = busy; }
function clearImportError() { $('#import-error').textContent = ''; importFolder.removeAttribute('aria-invalid'); }
function showImportError(message) { $('#import-error').textContent = message; importFolder.setAttribute('aria-invalid', 'true'); }
async function runImportPreview(folder) {
  clearImportError(); $('#import-preview').replaceChildren(); setImportBusy(true);
  try { const result = await api('/api/import/preview', post({ folder })); preview = result.systems; renderPreview(result.ignored); }
  catch (error) { showImportError(error.message); importFolder.focus(); }
  finally { setImportBusy(false); }
}
async function browseImportFolder() {
  clearImportError(); setImportBusy(true);
  let selectedFolder = null;
  try {
    const result = await api('/api/import/browse', post({}));
    if (result.cancelled || !result.folder) return;
    selectedFolder = result.folder;
    importFolder.value = selectedFolder;
  } catch (error) { showImportError(error.message); importFolder.focus(); return; }
  finally { setImportBusy(false); }
  await runImportPreview(selectedFolder);
}
importFolder.addEventListener('input', clearImportError);
browseButton.addEventListener('click', browseImportFolder);
importForm.addEventListener('submit', async event => {
  event.preventDefault();
  const folder = importFolder.value.trim();
  if (!folder) { await browseImportFolder(); return; }
  await runImportPreview(folder);
});
function renderPreview(ignored) {
  const target = $('#import-preview');
  target.innerHTML = `<p class="detail-note">${preview.length} sistema(s) encontrado(s). ${ignored.length ? `${ignored.length} arquivo(s) ignorado(s) por não terem ambientes válidos.` : ''} Revise a classificação antes de importar.</p>` + preview.map((s, i) => `<div class="import-item"><label class="check"><input type="checkbox" class="import-select" data-index="${i}"> ${esc(s.name)}</label>${s.environments.map((env, j) => `<div class="env-row"><strong>${esc(env.name)}</strong><p class="hint">${esc(env.url)}</p><label class="check"><input type="checkbox" class="import-production" data-system="${i}" data-env="${j}" ${env.production ? 'checked' : ''}> Ambiente de produção</label></div>`).join('')}</div>`).join('') + (preview.length ? '<div class="import-controls"><button class="button primary" id="confirm-import" type="button">Importar selecionados</button></div>' : '');
  $('#confirm-import')?.addEventListener('click', async () => {
    $('#import-error').textContent = '';
    const chosen = [...target.querySelectorAll('.import-select:checked')].map(input => { const i = Number(input.dataset.index); return { name: preview[i].name, environments: preview[i].environments.map((e, j) => ({ ...e, production: target.querySelector(`.import-production[data-system="${i}"][data-env="${j}"]`).checked })) }; });
    try { await api('/api/import/confirm', post({ systems: chosen })); target.replaceChildren(); await loadSystems(); } catch (error) { $('#import-error').textContent = error.message; }
  });
}
loadSystems();

let scriptFiles = [], currentScript = null, pendingScript = null;
const scriptForm = $('#script-form'), scriptSystem = $('#script-system'), scriptEnv = $('#script-environment');
function resetScriptPreview() { pendingScript = null; $('#script-run-preview').hidden = true; }
scriptForm.addEventListener('input', resetScriptPreview); scriptForm.addEventListener('change', resetScriptPreview);
async function loadScripts() {
  try {
    scriptFiles = await api('/api/scripts');
    const selected = $('#script-select').value;
    $('#script-select').innerHTML = '<option value="">Selecione um script</option>' + scriptFiles.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
    if (scriptFiles.some(s => s.id === selected)) $('#script-select').value = selected;
    const oldSystem = scriptSystem.value;
    scriptSystem.innerHTML = '<option value="">Destino avulso</option>' + systems.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
    if (systems.some(s => s.id === oldSystem)) scriptSystem.value = oldSystem;
    updateScriptSystem();
  } catch (error) { $('#script-error').textContent = error.message; }
}
$('#script-import').addEventListener('submit', async event => {
  event.preventDefault(); const file = event.currentTarget.elements.file.files[0]; const error = $('#script-import-error'); error.textContent = '';
  if (!file || !/\.js$/i.test(file.name) || file.size > 131072) { error.textContent = 'Selecione um arquivo .js de até 128 KB.'; return; }
  try { const saved = await api('/api/scripts/import', post({ name: file.name, source: await file.text() })); event.target.reset(); await loadScripts(); $('#script-select').value = saved.id; await showScript(); } catch (e) { error.textContent = e.message; }
});
async function showScript() {
  resetScriptPreview(); currentScript = null; scriptForm.elements.trusted.checked = false; $('#script-source').textContent = 'Selecione um script para visualizar.';
  const id = $('#script-select').value; if (!id) return;
  try { const script = await api(`/api/scripts/${id}`); if ($('#script-select').value !== id) return; currentScript = script; $('#script-source').textContent = script.source; } catch (error) { $('#script-error').textContent = error.message; }
}
$('#script-select').addEventListener('change', showScript);
function updateScriptProduction() {
  const env = systems.find(s => s.id === scriptSystem.value)?.environments.find(e => e.id === scriptEnv.value);
  const production = scriptSystem.value ? env?.production : scriptForm.elements.production.checked;
  $('#script-production-warning').hidden = !production; scriptForm.elements.productionConfirmation.required = Boolean(production);
}
function updateScriptSystem() {
  const system = systems.find(s => s.id === scriptSystem.value), old = scriptEnv.value;
  scriptEnv.innerHTML = system ? system.environments.map(e => `<option value="${esc(e.id)}">${esc(e.name)}${e.production ? ' · Produção' : ''}</option>`).join('') : '';
  if (system?.environments.some(e => e.id === old)) scriptEnv.value = old;
  $('#script-environment-label').hidden = !system; $('#script-base').hidden = !system; $('#script-manual').hidden = !!system;
  for (const input of $('#script-manual').querySelectorAll('input')) input.disabled = !!system;
  updateScriptBase();
}
function updateScriptBase() { const env = systems.find(s => s.id === scriptSystem.value)?.environments.find(e => e.id === scriptEnv.value); $('#script-base').textContent = env ? `URL declarada: ${env.url}${env.production ? ' · Produção' : ''}` : ''; updateScriptProduction(); }
scriptSystem.addEventListener('change', updateScriptSystem); scriptEnv.addEventListener('change', updateScriptBase); scriptForm.elements.production.addEventListener('change', updateScriptProduction);
$('#add-script-var').addEventListener('click', () => {
  if ($('#script-vars').children.length >= 20) { $('#script-error').textContent = 'O limite é de 20 variáveis.'; return; }
  const row = document.createElement('div'); row.className = 'header-row';
  row.innerHTML = '<label>Nome da variável<input class="var-name" required maxlength="80" placeholder="Ex.: API_TOKEN"></label><label>Valor<input class="var-value" type="password" autocomplete="off" maxlength="4096"></label><button class="button subtle" type="button">Remover</button>';
  row.querySelector('button').addEventListener('click', () => { row.remove(); resetScriptPreview(); }); $('#script-vars').append(row); resetScriptPreview();
});
scriptForm.addEventListener('submit', event => {
  event.preventDefault(); $('#script-error').textContent = '';
  if (!currentScript || currentScript.id !== $('#script-select').value) { $('#script-error').textContent = 'Selecione e revise um script.'; return; }
  const data = Object.fromEntries(new FormData(scriptForm)); data.hash = currentScript.hash; if (loadedScriptTest) data.testId = loadedScriptTest.id; data.trusted = scriptForm.elements.trusted.checked; data.production = scriptForm.elements.production.checked;
  data.variables = [...document.querySelectorAll('#script-vars .header-row')].map(row => ({ name: row.querySelector('.var-name').value, value: row.querySelector('.var-value').value }));
  const system = systems.find(s => s.id === data.systemId), env = system?.environments.find(e => e.id === data.environmentId);
  pendingScript = data;
  $('#script-preview-content').innerHTML = `<dl class="preview-list"><div><dt>Script revisado</dt><dd>${esc(currentScript.name)} · SHA-256 ${esc(currentScript.hash)}</dd></div><div><dt>Sistema e ambiente declarado</dt><dd>${system ? `${esc(system.name)} · ` : ''}${esc(env?.name || data.environment)}${(env?.production ?? data.production) ? ' · Produção' : ''}</dd></div><div><dt>URL declarada</dt><dd>${esc(env?.url || data.url)}</dd></div><div><dt>Variáveis</dt><dd>PULSE_BASE_URL${data.variables.map(v => `, ${esc(v.name)}`).join('')} · valores ocultos</dd></div><div><dt>Carga e limites</dt><dd>Definidos pelo script</dd></div></dl>`;
  $('#script-run-preview').hidden = false;
});
$('#script-confirm').addEventListener('click', async () => {
  if (!pendingScript) return;
  const button = $('#script-confirm'); button.disabled = true;
  try { running = await api('/api/scripts/run', post(pendingScript)); selected = running; $('#script-vars').replaceChildren(); scriptForm.elements.trusted.checked = false; resetScriptPreview(); navigate('execution'); await refresh(); }
  catch (error) { $('#script-error').textContent = error.message; resetScriptPreview(); }
  finally { button.disabled = false; }
});

const baseSelect = $('#compare-base'), currentSelect = $('#compare-current');
let comparisonSignature = '';
function comparisonLabel(run) {
  const config = run.config || {};
  const date = new Date(run.startedAt);
  const time = Number.isNaN(date.getTime()) ? 'Data indisponível' : date.toLocaleString('pt-BR');
  const title = config.mode === 'script' ? `Script ${config.scriptName || 'sem nome'}` : `${config.method || 'HTTP'} ${config.url || 'destino não registrado'}`;
  return `${time} · ${config.environment || 'ambiente não registrado'} · ${title} · ${run.status || 'status desconhecido'}`;
}
function updateComparisonOptions() {
  const signature = JSON.stringify(records.map(r => [r.id, r.startedAt, r.status]));
  if (signature === comparisonSignature) return;
  comparisonSignature = signature;
  for (const select of [baseSelect, currentSelect]) {
    const old = select.value;
    select.innerHTML = '<option value="">Selecione uma execução</option>' + records.map(r => `<option value="${esc(r.id)}">${esc(comparisonLabel(r))}</option>`).join('');
    if (records.some(r => r.id === old)) select.value = old;
  }
  renderComparison();
}
baseSelect.addEventListener('change', renderComparison); currentSelect.addEventListener('change', renderComparison);
function formatNumber(value, digits = 2) { return value == null ? 'Indisponível' : new Intl.NumberFormat('pt-BR', { maximumFractionDigits: digits }).format(value); }
function formatDelta(value, unit, digits = 2) { if (value == null) return 'Indisponível'; const prefix = value > 0 ? '+' : ''; return `${prefix}${formatNumber(value, digits)}${unit}`; }
function thresholdList(items) {
  if (items === null) return '<p>Resumo final indisponível.</p>';
  if (!items.length) return '<p>Nenhum limite registrado no resumo.</p>';
  return `<ul>${items.map(item => `<li>${esc(item.metric)} · ${esc(item.name)}: <strong>${item.ok === null ? 'Resultado indisponível' : item.ok ? 'Atingido' : 'Excedido'}</strong></li>`).join('')}</ul>`;
}
function contextCard(run, name) {
  const c = run.config || {};
  const script = c.mode === 'script';
  const config = script ? `Script: ${esc(c.scriptName || 'não registrado')}<br>SHA-256: ${esc(c.scriptHash || 'não registrado')}<br>Destino declarado: ${esc(c.url || 'não registrado')}` : `Método: ${esc(c.method || 'não registrado')}<br>Destino: ${esc(c.url || 'não registrado')}<br>Carga: ${esc(c.vus ?? '—')} VUs · ${esc(c.duration ?? '—')} s no patamar · ${esc(c.ramp ?? '—')} s de rampa<br>Limites configurados: p95 &lt; ${esc(c.p95 ?? '—')} ms · erros ≤ ${esc(c.errorPct ?? '—')}%`;
  return `<div class="card"><h2>${esc(name)}</h2><p class="detail-note">${esc(comparisonLabel(run))}</p><p class="detail-note">Sistema: ${esc(c.system || 'não registrado')}<br>Ambiente: ${esc(c.environment || 'não registrado')}<br>Produção: ${typeof c.production === 'boolean' ? (c.production ? 'Sim' : 'Não') : 'não registrado'}<br>${config}</p></div>`;
}
function renderComparison() {
  const result = $('#compare-result'), help = $('#compare-help');
  if (records.length < 2) { help.textContent = 'São necessárias ao menos duas execuções no histórico.'; result.replaceChildren(); return; }
  if (!baseSelect.value || !currentSelect.value) { help.textContent = 'A diferença é calculada como comparação menos referência.'; result.replaceChildren(); return; }
  if (baseSelect.value === currentSelect.value) { help.textContent = 'Selecione duas execuções diferentes.'; result.replaceChildren(); return; }
  const base = records.find(r => r.id === baseSelect.value), current = records.find(r => r.id === currentSelect.value);
  if (!base || !current) { help.textContent = 'Uma das execuções selecionadas não está mais disponível.'; result.replaceChildren(); return; }
  const comparison = compareRuns(base, current); help.textContent = 'A diferença é calculada como comparação menos referência; a variação percentual usa a referência como base.';
  const defs = [['p95', 'Latência p95', ' ms', 2], ['rps', 'Vazão média', ' req/s', 2], ['requests', 'Requisições', '', 0], ['errorPct', 'Taxa de erros', '%', 2], ['duration', 'Duração total observada', ' s', 2]];
  const rows = defs.map(([key, label, unit, digits]) => {
    const m = comparison.metrics[key], deltaUnit = key === 'errorPct' ? ' p.p.' : unit;
    const show = value => value == null ? 'Indisponível' : `${formatNumber(value, digits)}${unit}`;
    const relative = m.base === 0 && m.current != null ? 'não calculável (referência zero)' : m.percent == null ? 'indisponível' : formatDelta(m.percent, '%');
    return `<tr><th scope="row">${label}</th><td>${show(m.base)}</td><td>${show(m.current)}</td><td>${formatDelta(m.delta, deltaUnit, digits)}<br><span class="hint">${relative}</span></td></tr>`;
  }).join('');
  result.innerHTML = `<div class="compare-context">${contextCard(base, 'Referência')}${contextCard(current, 'Comparação')}</div><div class="notice compare-warnings"><strong>Pontos para avaliar</strong><ul>${comparison.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div><div class="card form-card"><h2>Métricas finais</h2><p>Latência, vazão, requisições e erros vêm do resumo final do k6. A duração é o tempo observado entre início e encerramento no painel.</p><div class="compare-table-wrap"><table class="compare-table"><thead><tr><th scope="col">Métrica</th><th scope="col">Referência</th><th scope="col">Comparação</th><th scope="col">Diferença · variação</th></tr></thead><tbody>${rows}</tbody></table></div></div><div class="compare-context compare-thresholds"><div class="card form-card"><h2>Limites · referência</h2>${thresholdList(comparison.thresholds.base)}</div><div class="card form-card"><h2>Limites · comparação</h2>${thresholdList(comparison.thresholds.current)}</div></div>`;
}

let savedTests = [], loadedHttpTest = null, loadedScriptTest = null;
function updateTestContext(kind) {
  const item = kind === 'http' ? loadedHttpTest : loadedScriptTest;
  const context = kind === 'http' ? $('#http-test-context') : $('#script-test-context');
  const button = kind === 'http' ? $('#save-http-test') : $('#save-script-test');
  context.hidden = !item; context.textContent = item ? `Preparando teste salvo: ${item.name}. Alterações feitas aqui valem para esta execução; salve para atualizar o catálogo.` : '';
  button.textContent = item ? 'Salvar alterações no catálogo' : 'Salvar no catálogo';
  $(kind === 'http' ? '#detach-http-test' : '#detach-script-test').hidden = !item;
}
function testSettings(formElement, kind) {
  const values = Object.fromEntries(new FormData(formElement));
  const target = values.systemId ? { systemId: values.systemId, environmentId: values.environmentId, ...(kind === 'http' ? { path: values.path || '' } : {}) } : { url: values.url, environment: values.environment, production: formElement.elements.production.checked };
  if (kind === 'script') return { ...target, scriptId: values.scriptId };
  return { ...target, method: values.method, vus: values.vus, duration: values.duration, ramp: values.ramp, p95: values.p95, errorPct: values.errorPct };
}
async function saveTest(kind) {
  const item = kind === 'http' ? loadedHttpTest : loadedScriptTest;
  const formElement = kind === 'http' ? form : scriptForm;
  const name = window.prompt('Nome do teste:', item?.name || ''); if (name === null) return;
  const error = kind === 'http' ? $('#form-error') : $('#script-error'); error.textContent = '';
  try {
    const saved = await api('/api/tests/save', post({ id: item?.id, name, kind, settings: testSettings(formElement, kind) }));
    if (kind === 'http') loadedHttpTest = saved; else loadedScriptTest = saved;
    updateTestContext(kind); error.textContent = ''; contextMessage(kind, 'Teste salvo no catálogo.');
  } catch (err) { error.textContent = err.message; }
}
function contextMessage(kind, message) { const context = kind === 'http' ? $('#http-test-context') : $('#script-test-context'); context.hidden = false; context.textContent = `${message} ${context.textContent}`; }
$('#detach-http-test').addEventListener('click', () => { loadedHttpTest = null; invalidatePreview(); updateTestContext('http'); });
$('#detach-script-test').addEventListener('click', () => { loadedScriptTest = null; resetScriptPreview(); updateTestContext('script'); });
$('#save-http-test').addEventListener('click', () => saveTest('http'));
$('#save-script-test').addEventListener('click', () => saveTest('script'));
async function loadTests() {
  try { savedTests = await api('/api/tests'); renderTests(); } catch (error) { $('#test-list').innerHTML = `<div class="error" role="alert">${esc(error.message)}</div>`; }
}
function renderTests() {
  const list = $('#test-list');
  list.innerHTML = savedTests.length ? savedTests.map((item, index) => `<article class="card run-card"><div class="system-head"><div><h2>${esc(item.name)}</h2><p class="run-meta">${item.kind === 'script' ? `Script k6 · ${esc(item.settings.scriptName)}` : `${esc(item.settings.method)} · ${esc(item.settings.vus)} VUs · ${esc(item.settings.duration)} s`}</p><p class="run-meta">${item.settings.systemId ? 'Sistema e ambiente cadastrados' : `${esc(item.settings.environment)} · ${esc(item.settings.url)}`}</p></div><div class="test-actions"><button class="button primary" data-prepare="${index}">Preparar</button><button class="button subtle" data-test-edit="${index}">Editar</button><button class="button subtle" data-test-copy="${index}">Duplicar</button><button class="button subtle" data-test-delete="${index}">Excluir</button></div></div></article>`).join('') : '<div class="card empty">Nenhum teste salvo. Configure um teste HTTP ou script e selecione Salvar no catálogo.</div>';
  for (const selector of ['prepare', 'testEdit']) list.querySelectorAll(`[data-${selector === 'prepare' ? 'prepare' : 'test-edit'}]`).forEach(button => button.addEventListener('click', () => prepareTest(savedTests[Number(button.dataset[selector])])));
  list.querySelectorAll('[data-test-copy]').forEach(button => button.addEventListener('click', async () => {
    const item = savedTests[Number(button.dataset.testCopy)], name = window.prompt('Nome da cópia:', `${item.name} (cópia)`); if (name === null) return;
    try { await api('/api/tests/save', post({ name, kind: item.kind, settings: item.settings })); await loadTests(); } catch (error) { window.alert(error.message); }
  }));
  list.querySelectorAll('[data-test-delete]').forEach(button => button.addEventListener('click', async () => {
    const item = savedTests[Number(button.dataset.testDelete)]; if (!window.confirm(`Excluir o teste "${item.name}" do catálogo? O histórico será preservado.`)) return;
    try { await api('/api/tests/delete', post({ id: item.id })); if (loadedHttpTest?.id === item.id) { loadedHttpTest = null; updateTestContext('http'); } if (loadedScriptTest?.id === item.id) { loadedScriptTest = null; updateTestContext('script'); } await loadTests(); } catch (error) { window.alert(error.message); }
  }));
}
async function prepareTest(item) {
  await loadSystems();
  const config = item.settings;
  if (config.systemId && !systems.find(s => s.id === config.systemId)?.environments.some(e => e.id === config.environmentId)) { window.alert('O sistema ou ambiente salvo não está disponível. Atualize o cadastro antes de preparar o teste.'); return; }
  if (item.kind === 'http') {
    form.reset(); $('#header-fields').replaceChildren(); invalidatePreview();
    systemSelect.value = config.systemId || ''; updateRunEnvironment();
    if (config.systemId) { environmentSelect.value = config.environmentId; updateBase(); form.elements.path.value = config.path || ''; }
    else { form.elements.url.value = config.url; form.elements.environment.value = config.environment; form.elements.production.checked = config.production; updateProduction(); }
    for (const key of ['method','vus','duration','ramp','p95','errorPct']) form.elements[key].value = config[key];
    updateBodyAvailability(); loadedHttpTest = item; updateTestContext('http'); navigate('new');
  } else {
    await loadScripts();
    if (!scriptFiles.some(script => script.id === config.scriptId)) { window.alert('O script salvo não está disponível. Importe-o novamente e atualize o teste.'); return; }
    scriptForm.reset(); $('#script-vars').replaceChildren(); resetScriptPreview();
    scriptSystem.value = config.systemId || ''; updateScriptSystem();
    if (config.systemId) { scriptEnv.value = config.environmentId; updateScriptBase(); }
    else { scriptForm.elements.url.value = config.url; scriptForm.elements.environment.value = config.environment; scriptForm.elements.production.checked = config.production; updateScriptProduction(); }
    $('#script-select').value = config.scriptId; await showScript();
    loadedScriptTest = item; updateTestContext('script');
    if (currentScript?.hash !== config.scriptHash) contextMessage('script', 'O script mudou desde que o teste foi salvo. Revise o conteúdo e salve novamente se desejar atualizar a referência.');
    navigate('scripts');
  }
}
