import { compareRuns, analyzeStability } from './comparison.js';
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
  if (view === 'history') renderHistory();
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
const appDialog = $('#app-dialog');
const dialogTitle = $('#dialog-title');
const dialogMessage = $('#dialog-message');
const dialogInputWrap = $('#dialog-input-wrap');
const dialogInputLabel = $('#dialog-input-label');
const dialogInput = $('#dialog-input');
const dialogCancel = $('#dialog-cancel');
const dialogConfirm = $('#dialog-confirm');
let toastTimer = null;
function notify(message, isError = false) {
  const toast = $('#app-toast');
  toast.textContent = message;
  toast.classList.toggle('bad', Boolean(isError));
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4000);
}
function openDialog({ title, message = '', inputLabel = '', initialValue = null, confirmText = 'Confirmar', danger = false }) {
  return new Promise(resolve => {
    const hasInput = initialValue !== null;
    dialogTitle.textContent = title;
    dialogMessage.textContent = message;
    dialogMessage.hidden = !message;
    dialogInputWrap.hidden = !hasInput;
    dialogInput.required = hasInput;
    dialogInput.disabled = !hasInput;
    if (hasInput) {
      dialogInputLabel.textContent = inputLabel;
      dialogInput.value = initialValue;
    } else {
      dialogInput.value = '';
    }
    dialogConfirm.textContent = confirmText;
    dialogConfirm.className = `button ${danger ? 'danger-button' : 'primary'}`;
    const onCancelClick = () => appDialog.close('cancel');
    const onClose = () => {
      const rv = appDialog.returnValue;
      appDialog.returnValue = '';
      dialogCancel.removeEventListener('click', onCancelClick);
      appDialog.removeEventListener('close', onClose);
      if (rv !== 'confirm') return resolve(hasInput ? null : false);
      resolve(hasInput ? dialogInput.value : true);
    };
    dialogCancel.addEventListener('click', onCancelClick);
    appDialog.addEventListener('close', onClose);
    appDialog.showModal();
    if (hasInput) { dialogInput.focus(); dialogInput.select(); }
    else if (danger) dialogCancel.focus();
    else dialogConfirm.focus();
  });
}
const confirmModal = opts => openDialog({ ...opts, initialValue: null });
const promptModal = opts => openDialog({ ...opts, initialValue: opts.initialValue ?? '' });
let pendingRequest = null;
const previewBox = $('#request-preview');
const loadPresets = {
  smoke: { vus: 1, duration: 5, ramp: 0 },
  padrao: { vus: 10, duration: 30, ramp: 5 },
  estresse: { vus: 50, duration: 60, ramp: 15 },
  pico: { vus: 100, duration: 30, ramp: 5 }
};
function syncPresetButtons() {
  const vus = Number(form.elements.vus.value), duration = Number(form.elements.duration.value), ramp = Number(form.elements.ramp.value);
  document.querySelectorAll('.preset-btn').forEach(btn => {
    const preset = loadPresets[btn.dataset.preset];
    const active = Boolean(preset && preset.vus === vus && preset.duration === duration && preset.ramp === ramp);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}
function invalidatePreview() { pendingRequest = null; previewBox.hidden = true; syncPresetButtons(); }
form.addEventListener('input', invalidatePreview);
form.addEventListener('change', invalidatePreview);
document.querySelectorAll('.preset-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const preset = loadPresets[btn.dataset.preset];
    if (!preset) return;
    form.elements.vus.value = preset.vus;
    form.elements.duration.value = preset.duration;
    form.elements.ramp.value = preset.ramp;
    invalidatePreview();
  });
});
function updateBodyAvailability() {
  const available = ['POST', 'PUT', 'PATCH'].includes(form.elements.method.value);
  form.elements.jsonBody.disabled = !available;
  $('#json-body-label').hidden = !available;
}
form.elements.method.addEventListener('change', updateBodyAvailability);
updateBodyAvailability();
function addKeyValueRow(container, { rowClass, nameLabel, nameClass, namePlaceholder, patternAttr = '', valueClass, maxLen, limitMessage, initialName = '' }) {
  if (container.children.length >= 20) { $('#form-error').textContent = limitMessage; return; }
  const row = document.createElement('div');
  row.className = `header-row ${rowClass}`;
  row.innerHTML = `<label>${nameLabel}<input class="${nameClass}" maxlength="100" ${patternAttr} required placeholder="${namePlaceholder}" value="${esc(initialName)}"></label><label>Valor<input class="${valueClass}" type="password" maxlength="${maxLen}" autocomplete="off" required></label><button type="button" class="button subtle">Remover</button>`;
  row.querySelector('button').addEventListener('click', () => { row.remove(); invalidatePreview(); });
  container.append(row);
  invalidatePreview();
}
const addQueryRow = (initialName = '') => addKeyValueRow($('#query-fields'), {
  rowClass: 'query-row',
  nameLabel: 'Nome do parâmetro',
  nameClass: 'query-name',
  namePlaceholder: 'Ex.: status',
  patternAttr: 'pattern="[A-Za-z0-9_.-]{1,100}"',
  valueClass: 'query-value',
  maxLen: 2048,
  limitMessage: 'O limite é de 20 parâmetros de consulta.',
  initialName
});
const addHeaderRow = (initialName = '') => addKeyValueRow($('#header-fields'), {
  rowClass: '',
  nameLabel: 'Nome do cabeçalho',
  nameClass: 'header-name',
  namePlaceholder: 'Ex.: Accept',
  valueClass: 'header-value',
  maxLen: 4096,
  limitMessage: 'O limite é de 20 cabeçalhos.',
  initialName
});
$('#add-query').addEventListener('click', () => addQueryRow());
$('#add-header').addEventListener('click', () => addHeaderRow());
form.addEventListener('submit', event => {
  event.preventDefault(); $('#form-error').textContent = '';
  const data = Object.fromEntries(new FormData(form));
  data.production = form.elements.production.checked;
  if (loadedHttpTest) data.testId = loadedHttpTest.id;
  data.queryParams = [...document.querySelectorAll('#query-fields .query-row')].map(row => ({ name: row.querySelector('.query-name').value, value: row.querySelector('.query-value').value }));
  data.headers = [...document.querySelectorAll('#header-fields .header-row')].map(row => ({ name: row.querySelector('.header-name').value, value: row.querySelector('.header-value').value }));
  if (data.jsonBody?.trim()) { try { JSON.parse(data.jsonBody); } catch { $('#form-error').textContent = 'O corpo precisa conter JSON válido.'; return; } }
  const system = systems.find(s => s.id === data.systemId), env = system?.environments.find(e => e.id === data.environmentId);
  let destination = data.url;
  if (env) { try { const base = new URL(env.url); base.pathname = `${base.pathname.replace(/\/+$/, '')}/`; destination = new URL((data.path || '').replace(/^\/+/, ''), base).href; } catch { $('#form-error').textContent = 'Caminho do endpoint inválido.'; return; } }
  pendingRequest = data;
  const queryNames = data.queryParams.map(q => q.name.trim()).filter(Boolean);
  const headerNames = data.headers.map(h => h.name.trim()).filter(Boolean);
  if (data.jsonBody?.trim() && !headerNames.some(n => n.toLowerCase() === 'content-type')) headerNames.push('Content-Type');
  const checksSummary = [data.expectedStatus ? `status ${data.expectedStatus}` : '', data.expectedBody?.trim() ? 'trecho no corpo' : ''].filter(Boolean);
  $('#request-preview-content').innerHTML = `<dl class="preview-list"><div><dt>Destino</dt><dd>${esc(data.method)} ${esc(destination)}</dd></div><div><dt>Ambiente</dt><dd>${system ? `${esc(system.name)} · ` : ''}${esc(env?.name || data.environment)}${(env?.production ?? data.production) ? ' · Produção' : ''}</dd></div><div><dt>Carga</dt><dd>${esc(data.vus)} VUs · ${esc(data.ramp)} s de rampa · ${esc(data.duration)} s no patamar</dd></div><div><dt>Limites</dt><dd>p95 &lt; ${esc(data.p95)} ms · erros ≤ ${esc(data.errorPct)}%${checksSummary.length ? ` · verificações: ${esc(checksSummary.join(', '))}` : ''}</dd></div><div><dt>Autenticação</dt><dd>${data.token ? 'Bearer configurado · valor oculto' : 'Sem token Bearer'}</dd></div><div><dt>Parâmetros de consulta</dt><dd>${queryNames.length ? `${queryNames.map(esc).join(', ')} · valores ocultos` : 'Nenhum'}</dd></div><div><dt>Cabeçalhos</dt><dd>${headerNames.length ? `${headerNames.map(esc).join(', ')} · valores ocultos` : 'Nenhum'}</dd></div><div><dt>Corpo</dt><dd>${data.jsonBody?.trim() ? 'JSON configurado · conteúdo oculto' : 'Sem corpo'}</dd></div></dl>`;
  previewBox.hidden = false; previewBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});
$('#confirm-run').addEventListener('click', async () => {
  if (!pendingRequest) return;
  const button = $('#confirm-run'); button.disabled = true; $('#form-error').textContent = '';
  try {
    running = await api('/api/run', post(pendingRequest)); selected = running;
    form.elements.token.value = ''; form.elements.jsonBody.value = ''; $('#query-fields').replaceChildren(); $('#header-fields').replaceChildren(); invalidatePreview();
    navigate('execution'); await refresh();
  } catch (error) { $('#form-error').textContent = error.message; invalidatePreview(); $('#form-error').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  finally { button.disabled = false; }
});
$('#stop').addEventListener('click', async () => { $('#stop').disabled = true; try { await api('/api/stop', post({})); } catch (error) { notify(error.message, true); } finally { $('#stop').disabled = false; } });
function svgChart({ title, caption, latestLabel, points, secondaryPoints = [], threshold = null, danger = false, formatTick = t => `${t}s` }) {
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
  return `<figure class="chart-card${danger ? ' chart-danger' : ''}"><figcaption class="chart-head"><div><strong>${esc(title)}</strong><span>${esc(caption)}</span></div><strong class="chart-value">${esc(latestLabel)}</strong></figcaption><svg class="chart-svg" role="img" viewBox="0 0 320 120" aria-label="${esc(`${title}. ${caption}`)}"><title>${esc(`${title}. ${caption}`)}</title><line class="chart-axis" x1="${left}" y1="${bottomY}" x2="${left + width}" y2="${bottomY}" />${thresholdMarkup}<polygon class="chart-area" points="${areaCoords}" />${secondaryMarkup}<polyline class="chart-line" points="${lineCoords}" />${dotMarkup}<text class="chart-label" x="${left}" y="114">${esc(formatTick(minT))}</text><text class="chart-label" x="${left + width}" y="114" text-anchor="end">${esc(formatTick(maxT))}</text></svg></figure>`;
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
const statusHints = { erro_rede: 'Erro de rede / timeout', '200': '200 OK', '201': '201 Created', '204': '204 No Content', '400': '400 Bad Request', '401': '401 Não autorizado', '403': '403 Proibido', '404': '404 Não encontrado', '422': '422 Inválido', '429': '429 Rate limit', '500': '500 Erro interno', '502': '502 Bad Gateway', '503': '503 Indisponível', '504': '504 Gateway Timeout' };
const stabilityMeta = { 'estável': { label: 'Estável', cls: '' }, 'instável': { label: 'Instável', cls: 'warn' }, 'regressão': { label: 'Regressão', cls: 'bad' }, 'dados insuficientes': { label: 'Dados insuficientes', cls: '' } };
function renderDiagnostics(run) {
  const statusEntries = Object.entries(run.statusCounts || {}).sort(([a], [b]) => a.localeCompare(b));
  const checkEntries = Object.entries(run.checks || {});
  if (!statusEntries.length && !checkEntries.length) return '';
  const statusChips = statusEntries.length ? `<div><div class="diag-title">Respostas por status HTTP</div><div class="diag-chips">${statusEntries.map(([code, count]) => {
    const num = Number(code);
    const bad = code === 'erro_rede' || (Number.isFinite(num) && num >= 400);
    return `<span class="diag-chip ${bad ? 'bad' : ''}"><strong>${esc(statusHints[code] || `HTTP ${code}`)}</strong> ${Number(count).toLocaleString('pt-BR')}</span>`;
  }).join('')}</div></div>` : '';
  const checkChips = checkEntries.length ? `<div><div class="diag-title">Verificações (Checks)</div><div class="diag-chips">${checkEntries.map(([name, c]) => `<span class="diag-chip ${c.fails > 0 ? 'bad' : ''}"><strong>${esc(name)}</strong> ${Number(c.passes).toLocaleString('pt-BR')} ok · ${Number(c.fails).toLocaleString('pt-BR')} falha(s)</span>`).join('')}</div></div>` : '';
  return `<div class="diagnostics-box stack">${statusChips}${checkChips}</div>`;
}
function renderProgress(run) {
  if (run.status !== 'executando') return '';
  const startedMs = Date.parse(run.startedAt);
  const elapsedSec = Number.isFinite(startedMs) ? Math.max(0, Math.floor((Date.now() - startedMs) / 1000)) : 0;
  if (run.config.mode === 'script') {
    return `<div class="run-progress"><div class="progress-head"><span><strong>Executando script k6</strong></span><span class="hint">${elapsedSec}s decorridos · ${esc(run.metrics.vus)} VU(s)</span></div><progress class="progress-bar"></progress></div>`;
  }
  const ramp = Number(run.config.ramp) || 0, duration = Number(run.config.duration) || 0;
  const totalSec = Math.max(1, ramp + duration);
  const phase = elapsedSec < ramp ? 'Rampa de subida' : elapsedSec < totalSec ? 'Patamar de carga' : 'Finalizando resumo do k6...';
  const clamped = Math.min(elapsedSec, totalSec);
  return `<div class="run-progress"><div class="progress-head"><span><strong>${esc(phase)}</strong></span><span class="hint">${elapsedSec}s / ${totalSec}s</span></div><progress class="progress-bar" max="${totalSec}" value="${clamped}"></progress></div>`;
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
  const reportActions = actions
    ? `<div class="run-report-actions"><button type="button" class="button subtle" data-repeat-run="${esc(run.id)}">↻ Ajustar e repetir</button>${run.k6Report ? `<a class="button subtle link-btn" href="/api/runs/${esc(run.id)}/k6-report" target="_blank" rel="noopener">Abrir relatório k6 ↗</a><a class="button subtle link-btn" href="/api/runs/${esc(run.id)}/k6-report?download=1" download="k6-relatorio-${esc(run.id)}.html">Baixar HTML do k6</a>` : ''}</div>`
    : '';
  return `<div class="run-top"><div><h2>${run.config.mode === 'script' ? `Script: ${esc(run.config.scriptName)} · destino declarado: ${esc(run.config.url)}` : `${esc(run.config.method)} ${esc(run.config.url)}`}</h2><div class="run-meta">${run.config.system ? `${esc(run.config.system)} · ` : ""}${esc(run.config.environment)}${run.config.testName ? ` · Teste: ${esc(run.config.testName)}` : ''}${run.config.production ? ' · Produção' : ''} · ${esc(new Date(run.startedAt).toLocaleString('pt-BR'))}</div></div><span class="badge ${badge}">${esc(run.status)}</span></div>${renderProgress(run)}<div class="metrics"><div class="metric"><span>Requisições</span><strong>${Number(requests).toLocaleString('pt-BR')}</strong></div><div class="metric"><span>Vazão média</span><strong>${Number(rps).toFixed(1)} req/s</strong></div><div class="metric"><span>Latência p95</span><strong>${p95 == null ? '—' : `${Number(p95).toFixed(0)} ms`}</strong></div><div class="metric"><span>Erros HTTP</span><strong>${errors == null ? '—' : `${Number(errors).toFixed(1)}%`}</strong></div></div>${renderCharts(run)}${renderDiagnostics(run)}<p class="detail-note">${run.config.mode === 'script' ? 'Carga e limites definidos pelo script. O destino informado é declarado e pode não corresponder às requisições.' : `Carga: ${esc(run.config.vus)} VUs · ${esc(run.config.duration)} s no patamar · rampa de ${esc(run.config.ramp)} s${run.status === 'executando' ? ` · VUs atuais: ${esc(run.metrics.vus)}<br>O p95 ao vivo usa as últimas 10 mil amostras e pode diferir do resultado final do k6.` : `<br>Limites: p95 &lt; ${esc(run.config.p95)} ms — ${threshold(duration, `p(95)<${run.config.p95}`)} · erros ≤ ${esc(run.config.errorPct)}% — ${threshold(failed, `rate<=${run.config.errorPct / 100}`)}${!actions && run.k6Report ? ' · Relatório k6 disponível' : ''}`}`}</p>${reportActions}${run.message ? `<p class="error">${esc(run.message)}</p>` : ''}`;
}
function renderExecution() { const run = running || selected; const area = $('#execution-content'); $('#stop').hidden = !running; area.className = run ? 'card run-card' : 'card empty'; area.innerHTML = run ? summary(run) : 'Nenhuma execução selecionada.'; }
function renderTrend(runs) {
  const box = $('#history-trend');
  if (!$('#history-test-filter').value) { box.hidden = true; box.replaceChildren(); return; }
  const st = analyzeStability(runs), meta = stabilityMeta[st.classification];
  const p95Series = st.points.filter(p => p.p95 != null).map((p, i) => ({ t: i + 1, v: p.p95 }));
  const rpsSeries = st.points.filter(p => p.rps != null).map((p, i) => ({ t: i + 1, v: p.rps }));
  const deltaText = st.p95DeltaPct == null ? '—' : `${st.p95DeltaPct > 0 ? '+' : ''}${st.p95DeltaPct.toFixed(1)}%`;
  const lastP95 = p95Series.length ? `${p95Series[p95Series.length - 1].v.toFixed(0)} ms` : '—';
  const lastRps = rpsSeries.length ? `${rpsSeries[rpsSeries.length - 1].v.toFixed(1)} req/s` : '—';
  box.hidden = false;
  box.innerHTML = `<div class="card form-card trend-card"><div class="trend-head"><div><h2>Estabilidade e tendência</h2><p class="hint">${st.total} execução(ões) · ${st.passed} concluída(s) · ${st.exceeded} limite(s) excedido(s) · ${st.failed} falha(s)/interrompida(s)</p></div><div class="test-actions"><span class="badge ${meta.cls}">${esc(meta.label)}</span>${st.points.length >= 2 ? '<button id="compare-latest-two" class="button subtle" type="button">Comparar últimas 2 execuções</button>' : ''}</div></div>${st.points.length ? `<div class="trend-charts">${svgChart({ title: 'Tendência de latência p95', caption: `Variação recente: ${deltaText}`, latestLabel: lastP95, points: p95Series, danger: st.classification === 'regressão', formatTick: t => `#${t}` })}${svgChart({ title: 'Tendência de vazão', caption: `Últimas ${st.points.length} execução(ões) finalizada(s)`, latestLabel: lastRps, points: rpsSeries, formatTick: t => `#${t}` })}</div>` : '<p class="detail-note">Execute este teste ao menos duas vezes para visualizar a curva de estabilidade.</p>'}</div>`;
  $('#compare-latest-two')?.addEventListener('click', () => {
    const a = st.points[st.points.length - 2], b = st.points[st.points.length - 1];
    updateComparisonOptions(); baseSelect.value = a.id; currentSelect.value = b.id; renderComparison(); navigate('compare');
  });
}
let comparePick = [];
function renderCompareBar() {
  const bar = $('#history-compare-bar');
  comparePick = comparePick.filter(id => records.some(r => r.id === id));
  if (!comparePick.length) { bar.hidden = true; bar.replaceChildren(); return; }
  bar.hidden = false;
  bar.innerHTML = `<span>${comparePick.length === 1 ? '1 execução selecionada. Selecione mais uma para comparar.' : '2 execuções selecionadas para comparação.'}</span><div class="test-actions">${comparePick.length === 2 ? '<button id="history-go-compare" class="button primary" type="button">⇄ Comparar selecionadas</button>' : ''}<button id="history-clear-compare" class="button subtle" type="button">Limpar seleção</button></div>`;
  $('#history-clear-compare').addEventListener('click', () => { comparePick = []; renderHistory(); });
  $('#history-go-compare')?.addEventListener('click', () => {
    updateComparisonOptions(); baseSelect.value = comparePick[0]; currentSelect.value = comparePick[1]; renderComparison(); navigate('compare');
  });
}
function renderHistory() {
  const list = $('#history-list');
  const filter = $('#history-test-filter'); const selectedFilter = filter.value;
  const linked = new Map(); for (const run of records) if (run.config?.testId && !linked.has(run.config.testId)) linked.set(run.config.testId, run.config.testName || 'Teste salvo');
  filter.innerHTML = '<option value="">Todos os testes</option>' + [...linked].map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`).join('');
  if (linked.has(selectedFilter)) filter.value = selectedFilter;
  const statusFilter = $('#history-status-filter').value;
  const query = $('#history-search').value.trim().toLowerCase();
  const visible = records.filter(r => {
    if (filter.value && r.config?.testId !== filter.value) return false;
    if (statusFilter && r.status !== statusFilter) return false;
    if (query) {
      const c = r.config || {};
      const text = [c.system, c.environment, c.url, c.method, c.testName, c.scriptName, r.status].join(' ').toLowerCase();
      if (!text.includes(query)) return false;
    }
    return true;
  });
  renderCompareBar();
  renderTrend(visible);
  if (!visible.length) { list.innerHTML = `<div class="card empty">${records.length ? 'Nenhuma execução corresponde aos filtros informados.' : 'Nenhuma execução salva ainda.'}</div>`; return; }
  list.innerHTML = visible.map(run => {
    const picked = comparePick.includes(run.id);
    return `<article class="card run-card history-item">${summary(run, { actions: false })}<div class="history-actions"><button type="button" class="button subtle" data-open-run="${esc(run.id)}">Ver detalhes</button><button type="button" class="button subtle" data-pick-compare="${esc(run.id)}" aria-pressed="${picked ? 'true' : 'false'}">${picked ? '✓ Selecionada' : '⇄ Comparar'}</button><button type="button" class="button subtle" data-repeat-run="${esc(run.id)}">↻ Ajustar e repetir</button>${run.k6Report ? `<a class="button subtle link-btn" href="/api/runs/${esc(run.id)}/k6-report" target="_blank" rel="noopener">Relatório k6 ↗</a>` : ''}<button type="button" class="button subtle" data-delete-run="${esc(run.id)}">Excluir</button></div></article>`;
  }).join('');
  list.querySelectorAll('[data-open-run]').forEach(button => button.addEventListener('click', () => { selected = visible.find(r => r.id === button.dataset.openRun) || null; navigate('execution'); }));
  list.querySelectorAll('[data-pick-compare]').forEach(button => button.addEventListener('click', () => {
    const id = button.dataset.pickCompare;
    if (comparePick.includes(id)) comparePick = comparePick.filter(item => item !== id);
    else comparePick = [...comparePick.slice(-1), id];
    renderHistory();
  }));
  list.querySelectorAll('[data-delete-run]').forEach(button => button.addEventListener('click', async () => {
    const id = button.dataset.deleteRun;
    const ok = await confirmModal({ title: 'Excluir execução do histórico', message: 'Esta ação remove os dados e o relatório HTML desta execução nesta máquina.', confirmText: 'Excluir', danger: true });
    if (!ok) return;
    try {
      await api('/api/history/delete', post({ id }));
      comparePick = comparePick.filter(item => item !== id);
      if (selected?.id === id) selected = null;
      await refresh();
      notify('Execução removida do histórico.');
    } catch (error) { notify(error.message, true); }
  }));
}
$('#history-test-filter').addEventListener('change', renderHistory);
$('#history-status-filter').addEventListener('change', renderHistory);
$('#history-search').addEventListener('input', renderHistory);
async function refresh() {
  try {
    const [status, history] = await Promise.all([api('/api/status'), api('/api/history')]);
    const previous = running; running = status.active; records = history;
    $('#nav-running-dot').hidden = !running;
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
setInterval(() => {
  if (!running) return;
  for (const container of ['#execution-content', '#latest']) {
    const el = $(`${container} .run-progress`);
    if (el) el.outerHTML = renderProgress(running);
  }
}, 1000);
document.querySelector('main').addEventListener('click', event => {
  const button = event.target.closest('[data-repeat-run]');
  if (!button) return;
  const run = (running && running.id === button.dataset.repeatRun ? running : null) || (selected && selected.id === button.dataset.repeatRun ? selected : null) || records.find(r => r.id === button.dataset.repeatRun);
  if (run) repeatRun(run);
});

let systems = [], editing = null, preview = [];
const systemSelect = $('#run-system'), environmentSelect = $('#run-environment');
function updateProduction() {
  const environment = systems.find(s => s.id === systemSelect.value)?.environments.find(e => e.id === environmentSelect.value);
  const production = systemSelect.value ? environment?.production : form.elements.production.checked;
  $('#production-warning').hidden = !production;
  form.elements.productionConfirmation.required = Boolean(production);
}
const routeSelect = $('#run-route');
function updateRunEnvironment() {
  const system = systems.find(s => s.id === systemSelect.value);
  const previous = environmentSelect.value;
  environmentSelect.innerHTML = system ? system.environments.map(e => `<option value="${esc(e.id)}">${esc(e.name)}${e.production ? ' · Produção' : ''}</option>`).join('') : '';
  if (system?.environments.some(e => e.id === previous)) environmentSelect.value = previous;
  const routes = system?.routes || [];
  routeSelect.innerHTML = '<option value="">Digitar caminho manualmente</option>' + routes.map(r => `<option value="${esc(r.path)}">${esc(r.name)} (${esc(r.path)})</option>`).join('');
  if (routes.some(r => r.path === form.elements.path.value.trim())) routeSelect.value = form.elements.path.value.trim();
  $('#run-environment-label').hidden = !system; $('#run-route-label').hidden = !routes.length; $('#run-path-label').hidden = !system; $('#selected-base').hidden = !system; $('#manual-fields').hidden = Boolean(system);
  form.elements.url.required = !system; form.elements.environment.required = !system;
  for (const control of $('#manual-fields').querySelectorAll('input, select')) control.disabled = Boolean(system);
  updateBase();
}
routeSelect.addEventListener('change', () => { if (routeSelect.value) form.elements.path.value = routeSelect.value; invalidatePreview(); });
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
  list.innerHTML = systems.length ? systems.map((s, i) => `<article class="card run-card"><div class="system-head"><h2>${esc(s.name)}</h2><div class="system-actions">${s.routes?.length ? `<button class="button subtle" data-generate-tests="${i}">＋ Gerar testes no catálogo (${s.routes.length})</button>` : ''}<button class="button subtle" data-edit="${i}">Editar</button><button class="button subtle" data-delete="${i}">Excluir</button></div></div>${s.environments.map(e => `<div class="system-env"><div><strong>${esc(e.name)}</strong><p>${esc(e.url)}</p></div>${e.production ? '<span class="badge bad">Produção</span>' : ''}</div>`).join('')}${s.routes?.length ? `<div class="route-list"><span class="hint">${s.routes.length} rota(s) importada(s) do QA Agent</span><div class="route-chips">${s.routes.slice(0, 8).map(r => `<span class="route-chip">${esc(r.path)}</span>`).join('')}${s.routes.length > 8 ? `<span class="route-chip">+${s.routes.length - 8}</span>` : ''}</div></div>` : ''}</article>`).join('') : '<div class="card empty">Nenhum sistema cadastrado. Crie um sistema ou importe do QA Agent.</div>';
  list.querySelectorAll('[data-generate-tests]').forEach(b => b.addEventListener('click', async () => {
    const s = systems[Number(b.dataset.generateTests)];
    const env = s.environments.find(e => e.name.includes('(API)')) || s.environments[0];
    if (!env || !s.routes?.length) return;
    b.disabled = true;
    try {
      const existing = await api('/api/tests');
      const existingNames = new Set(existing.map(t => t.name.toLocaleLowerCase('pt-BR')));
      let created = 0;
      for (const route of s.routes) {
        const name = `${s.name} · ${route.name}`.slice(0, 80);
        if (existingNames.has(name.toLocaleLowerCase('pt-BR'))) continue;
        await api('/api/tests/save', post({ name, kind: 'http', settings: { systemId: s.id, environmentId: env.id, path: route.path, method: 'GET', vus: 5, duration: 30, ramp: 5, p95: 500, errorPct: 1 } }));
        existingNames.add(name.toLocaleLowerCase('pt-BR'));
        created += 1;
      }
      await loadTests();
      if (!created) notify('Todas as rotas deste sistema já possuem testes com esse nome no catálogo.');
      else notify(`${created} teste(s) gerado(s) no catálogo.`);
      navigate('tests');
    } catch (error) { notify(error.message, true); }
    finally { b.disabled = false; }
  }));
  list.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => openSystem(systems[Number(b.dataset.edit)])));
  list.querySelectorAll('[data-delete]').forEach(b => b.addEventListener('click', async () => { const s = systems[Number(b.dataset.delete)]; const ok = await confirmModal({ title: 'Excluir sistema', message: `Excluir o sistema "${s.name}" do QA Pulse? O histórico será preservado.`, confirmText: 'Excluir', danger: true }); if (!ok) return; try { await api('/api/systems/delete', post({ id: s.id })); await loadSystems(); notify('Sistema excluído.'); } catch (error) { notify(error.message, true); } }));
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
  target.innerHTML = `<p class="detail-note">${preview.length} sistema(s) encontrado(s). ${ignored.length ? `${ignored.length} arquivo(s) ignorado(s) por não terem ambientes válidos.` : ''} Revise a classificação antes de importar.</p>` + preview.map((s, i) => `<div class="import-item"><label class="check"><input type="checkbox" class="import-select" data-index="${i}"> ${esc(s.name)}</label>${s.environments.map((env, j) => `<div class="env-row"><strong>${esc(env.name)}</strong><p class="hint">${esc(env.url)}</p><label class="check"><input type="checkbox" class="import-production" data-system="${i}" data-env="${j}" ${env.production ? 'checked' : ''}> Ambiente de produção</label></div>`).join('')}${s.routes?.length ? `<p class="hint">Rotas do QA Agent (${s.routes.length}): ${s.routes.slice(0, 6).map(r => esc(r.path)).join(', ')}${s.routes.length > 6 ? ` (+${s.routes.length - 6})` : ''}</p>` : ''}</div>`).join('') + (preview.length ? '<div class="import-controls"><button class="button primary" id="confirm-import" type="button">Importar selecionados</button></div>' : '');
  $('#confirm-import')?.addEventListener('click', async () => {
    $('#import-error').textContent = '';
    const chosen = [...target.querySelectorAll('.import-select:checked')].map(input => { const i = Number(input.dataset.index); return { name: preview[i].name, environments: preview[i].environments.map((e, j) => ({ ...e, production: target.querySelector(`.import-production[data-system="${i}"][data-env="${j}"]`).checked })), ...(preview[i].routes ? { routes: preview[i].routes } : {}) }; });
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
function addScriptVarRow(initialName = '') {
  if ($('#script-vars').children.length >= 20) { $('#script-error').textContent = 'O limite é de 20 variáveis.'; return; }
  const row = document.createElement('div'); row.className = 'header-row';
  row.innerHTML = `<label>Nome da variável<input class="var-name" required maxlength="80" placeholder="Ex.: API_TOKEN" value="${esc(initialName)}"></label><label>Valor<input class="var-value" type="password" autocomplete="off" maxlength="4096"></label><button class="button subtle" type="button">Remover</button>`;
  row.querySelector('button').addEventListener('click', () => { row.remove(); resetScriptPreview(); }); $('#script-vars').append(row); resetScriptPreview();
}
$('#add-script-var').addEventListener('click', () => addScriptVarRow());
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
  if (kind === 'script') {
    const variableNames = [...document.querySelectorAll('#script-vars .var-name')].map(i => i.value.trim()).filter(Boolean);
    return { ...target, scriptId: values.scriptId, ...(variableNames.length ? { variableNames } : {}) };
  }
  const queryParamNames = [...document.querySelectorAll('#query-fields .query-name')].map(i => i.value.trim()).filter(Boolean);
  const headerNames = [...document.querySelectorAll('#header-fields .header-name')].map(i => i.value.trim()).filter(Boolean);
  return {
    ...target,
    method: values.method,
    vus: values.vus,
    duration: values.duration,
    ramp: values.ramp,
    p95: values.p95,
    errorPct: values.errorPct,
    ...(values.expectedStatus ? { expectedStatus: values.expectedStatus } : {}),
    ...(values.expectedBody?.trim() ? { expectedBody: values.expectedBody } : {}),
    ...(queryParamNames.length ? { queryParamNames } : {}),
    ...(headerNames.length ? { headerNames } : {}),
    ...(form.elements.token.value ? { usesBearer: true } : {}),
    ...(form.elements.jsonBody.value.trim() ? { usesJsonBody: true } : {})
  };
}
async function saveTest(kind) {
  const item = kind === 'http' ? loadedHttpTest : loadedScriptTest;
  const formElement = kind === 'http' ? form : scriptForm;
  const name = await promptModal({ title: item ? 'Atualizar teste no catálogo' : 'Salvar teste no catálogo', message: 'Apenas a configuração e os nomes das chaves são salvos. Valores sensíveis não são gravados.', inputLabel: 'Nome do teste', initialValue: item?.name || '', confirmText: 'Salvar' });
  if (name === null) return;
  const error = kind === 'http' ? $('#form-error') : $('#script-error'); error.textContent = '';
  try {
    const saved = await api('/api/tests/save', post({ id: item?.id, name, kind, settings: testSettings(formElement, kind) }));
    if (kind === 'http') loadedHttpTest = saved; else loadedScriptTest = saved;
    updateTestContext(kind); error.textContent = ''; contextMessage(kind, 'Teste salvo no catálogo.');
    notify('Teste salvo no catálogo.');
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
function rememberedSummary(settings = {}) {
  const parts = [];
  if (settings.queryParamNames?.length) parts.push(`Query: ${settings.queryParamNames.join(', ')}`);
  if (settings.headerNames?.length) parts.push(`Cabeçalhos: ${settings.headerNames.join(', ')}`);
  if (settings.usesBearer) parts.push('Bearer');
  if (settings.usesJsonBody) parts.push('Corpo JSON');
  if (settings.variableNames?.length) parts.push(`Variáveis: ${settings.variableNames.join(', ')}`);
  return parts.length ? `Chaves lembradas: ${parts.join(' · ')}` : '';
}
function renderTests() {
  const list = $('#test-list');
  list.innerHTML = savedTests.length ? savedTests.map((item, index) => {
    const st = analyzeStability(records.filter(r => r.config?.testId === item.id));
    const meta = stabilityMeta[st.classification];
    const delta = st.p95DeltaPct != null ? ` · Δp95 ${st.p95DeltaPct > 0 ? '+' : ''}${st.p95DeltaPct.toFixed(1)}%` : '';
    const stats = st.total ? `${st.total} execução(ões) · ${st.passed} ok · ${st.exceeded} limite(s) excedido(s)${delta}` : 'Nenhuma execução vinculada ainda';
    const keysInfo = rememberedSummary(item.settings);
    return `<article class="card run-card"><div class="system-head"><div><div class="diag-chips"><h2>${esc(item.name)}</h2><span class="badge ${meta.cls}">${esc(meta.label)}</span></div><p class="run-meta">${item.kind === 'script' ? `Script k6 · ${esc(item.settings.scriptName)}` : `${esc(item.settings.method)} · ${esc(item.settings.vus)} VUs · ${esc(item.settings.duration)} s`}</p><p class="run-meta">${item.settings.systemId ? `Sistema e ambiente cadastrados${item.settings.path ? ` · ${esc(item.settings.path)}` : ''}` : `${esc(item.settings.environment)} · ${esc(item.settings.url)}`}</p>${keysInfo ? `<p class="run-meta">${esc(keysInfo)}</p>` : ''}<p class="run-meta">${esc(stats)}</p></div><div class="test-actions"><button class="button primary" data-prepare="${index}">Preparar</button>${st.total ? `<button class="button subtle" data-test-trend="${index}">Ver tendência</button>` : ''}<button class="button subtle" data-test-edit="${index}">Editar</button><button class="button subtle" data-test-copy="${index}">Duplicar</button><button class="button subtle" data-test-delete="${index}">Excluir</button></div></div></article>`;
  }).join('') : '<div class="card empty">Nenhum teste salvo. Configure um teste HTTP ou script e selecione Salvar no catálogo.</div>';
  for (const selector of ['prepare', 'testEdit']) list.querySelectorAll(`[data-${selector === 'prepare' ? 'prepare' : 'test-edit'}]`).forEach(button => button.addEventListener('click', () => prepareTest(savedTests[Number(button.dataset[selector])])));
  list.querySelectorAll('[data-test-trend]').forEach(button => button.addEventListener('click', () => {
    const item = savedTests[Number(button.dataset.testTrend)];
    renderHistory();
    $('#history-test-filter').value = item.id;
    navigate('history');
  }));
  list.querySelectorAll('[data-test-copy]').forEach(button => button.addEventListener('click', async () => {
    const item = savedTests[Number(button.dataset.testCopy)];
    const name = await promptModal({ title: 'Duplicar teste salvo', inputLabel: 'Nome da cópia', initialValue: `${item.name} (cópia)`, confirmText: 'Duplicar' });
    if (name === null) return;
    try { await api('/api/tests/save', post({ name, kind: item.kind, settings: item.settings })); await loadTests(); notify('Cópia criada no catálogo.'); } catch (error) { notify(error.message, true); }
  }));
  list.querySelectorAll('[data-test-delete]').forEach(button => button.addEventListener('click', async () => {
    const item = savedTests[Number(button.dataset.testDelete)];
    const ok = await confirmModal({ title: 'Excluir teste salvo', message: `Excluir o teste "${item.name}" do catálogo? O histórico será preservado.`, confirmText: 'Excluir', danger: true });
    if (!ok) return;
    try { await api('/api/tests/delete', post({ id: item.id })); if (loadedHttpTest?.id === item.id) { loadedHttpTest = null; updateTestContext('http'); } if (loadedScriptTest?.id === item.id) { loadedScriptTest = null; updateTestContext('script'); } await loadTests(); notify('Teste removido do catálogo.'); } catch (error) { notify(error.message, true); }
  }));
}
function applyRememberedHttpKeys(config) {
  for (const name of config.queryParamNames || []) addQueryRow(name);
  for (const name of config.headerNames || []) addHeaderRow(name);
  const reminders = [];
  if (config.usesBearer) reminders.push('token Bearer');
  if (config.queryParamNames?.length) reminders.push('valores dos parâmetros de consulta');
  if (config.headerNames?.length) reminders.push('valores dos cabeçalhos');
  if (config.usesJsonBody) reminders.push('corpo JSON');
  if (reminders.length) contextMessage('http', `Preencha novamente: ${reminders.join(', ')}.`);
}
async function prepareTest(item) {
  await loadSystems();
  const config = item.settings;
  if (config.systemId && !systems.find(s => s.id === config.systemId)?.environments.some(e => e.id === config.environmentId)) { notify('O sistema ou ambiente salvo não está disponível. Atualize o cadastro antes de preparar o teste.', true); return; }
  if (item.kind === 'http') {
    form.reset(); $('#query-fields').replaceChildren(); $('#header-fields').replaceChildren(); invalidatePreview();
    systemSelect.value = config.systemId || ''; updateRunEnvironment();
    if (config.systemId) { environmentSelect.value = config.environmentId; updateBase(); form.elements.path.value = config.path || ''; updateRunEnvironment(); }
    else { form.elements.url.value = config.url; form.elements.environment.value = config.environment; form.elements.production.checked = config.production; updateProduction(); }
    for (const key of ['method','vus','duration','ramp','p95','errorPct']) form.elements[key].value = config[key];
    form.elements.expectedStatus.value = config.expectedStatus ?? '';
    form.elements.expectedBody.value = config.expectedBody ?? '';
    updateBodyAvailability(); syncPresetButtons(); loadedHttpTest = item; updateTestContext('http');
    applyRememberedHttpKeys(config);
    navigate('new');
  } else {
    await loadScripts();
    if (!scriptFiles.some(script => script.id === config.scriptId)) { notify('O script salvo não está disponível. Importe-o novamente e atualize o teste.', true); return; }
    scriptForm.reset(); $('#script-vars').replaceChildren(); resetScriptPreview();
    scriptSystem.value = config.systemId || ''; updateScriptSystem();
    if (config.systemId) { scriptEnv.value = config.environmentId; updateScriptBase(); }
    else { scriptForm.elements.url.value = config.url; scriptForm.elements.environment.value = config.environment; scriptForm.elements.production.checked = config.production; updateScriptProduction(); }
    $('#script-select').value = config.scriptId; await showScript();
    for (const name of config.variableNames || []) addScriptVarRow(name);
    loadedScriptTest = item; updateTestContext('script');
    if (config.variableNames?.length) contextMessage('script', 'Informe os valores das variáveis preenchidas antes de revisar.');
    if (currentScript?.hash !== config.scriptHash) contextMessage('script', 'O script mudou desde que o teste foi salvo. Revise o conteúdo e salve novamente se desejar atualizar a referência.');
    navigate('scripts');
  }
}
async function repeatRun(run) {
  await loadSystems();
  const c = run.config || {};
  if (!savedTests.length && c.testId) { try { savedTests = await api('/api/tests'); } catch {} }
  const linked = c.testId ? savedTests.find(t => t.id === c.testId) || null : null;
  if (c.mode === 'script') {
    await loadScripts();
    const matchScript = scriptFiles.find(s => s.hash === c.scriptHash) || (linked ? scriptFiles.find(s => s.id === linked.settings.scriptId) : null) || scriptFiles.find(s => s.name === c.scriptName);
    if (!matchScript) { notify('O script desta execução não está mais disponível no catálogo de scripts.', true); return; }
    scriptForm.reset(); $('#script-vars').replaceChildren(); resetScriptPreview();
    const hasEnv = c.systemId && systems.find(s => s.id === c.systemId)?.environments.some(e => e.id === c.environmentId);
    scriptSystem.value = hasEnv ? c.systemId : ''; updateScriptSystem();
    if (hasEnv) { scriptEnv.value = c.environmentId; updateScriptBase(); }
    else { scriptForm.elements.url.value = c.url || ''; scriptForm.elements.environment.value = c.environment || ''; scriptForm.elements.production.checked = Boolean(c.production); updateScriptProduction(); }
    $('#script-select').value = matchScript.id; await showScript();
    for (const name of linked?.settings?.variableNames || []) addScriptVarRow(name);
    loadedScriptTest = linked; updateTestContext('script');
    navigate('scripts');
    notify('Script carregado para ajuste e nova execução.');
    return;
  }
  form.reset(); $('#query-fields').replaceChildren(); $('#header-fields').replaceChildren(); invalidatePreview();
  const matchedEnv = c.systemId ? systems.find(s => s.id === c.systemId)?.environments.find(e => e.id === c.environmentId) : null;
  systemSelect.value = matchedEnv ? c.systemId : ''; updateRunEnvironment();
  if (matchedEnv) {
    environmentSelect.value = c.environmentId; updateBase();
    let relPath = linked?.settings?.path || '';
    if (!relPath && c.url) {
      try {
        const base = new URL(matchedEnv.url); base.pathname = `${base.pathname.replace(/\/+$/, '')}/`;
        const full = new URL(c.url);
        if (full.origin === base.origin && full.pathname.startsWith(base.pathname)) relPath = full.pathname.slice(base.pathname.length);
      } catch {}
    }
    form.elements.path.value = relPath; updateRunEnvironment();
  } else {
    form.elements.url.value = c.url || ''; form.elements.environment.value = c.environment || ''; form.elements.production.checked = Boolean(c.production); updateProduction();
  }
  for (const key of ['method','vus','duration','ramp','p95','errorPct']) if (c[key] != null) form.elements[key].value = c[key];
  form.elements.expectedStatus.value = c.expectedStatus ?? '';
  form.elements.expectedBody.value = c.expectedBody ?? '';
  updateBodyAvailability(); syncPresetButtons();
  loadedHttpTest = linked; updateTestContext('http');
  if (linked?.settings) applyRememberedHttpKeys(linked.settings);
  navigate('new');
  notify('Configuração carregada para ajuste e nova execução.');
}
