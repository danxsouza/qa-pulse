const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const titles = { overview: 'Visão geral', systems: 'Sistemas', new: 'Novo teste', execution: 'Execução', history: 'Histórico' };
let current = 'overview', selected = null, running = null, records = [];
function navigate(view) {
  current = view;
  document.querySelectorAll('.view').forEach(el => { el.hidden = el.id !== `view-${view}`; });
  document.querySelectorAll('.nav').forEach(el => { el.classList.toggle('active', el.dataset.view === view); });
  $('#header-title').textContent = titles[view];
  if (view === 'execution') renderExecution();
  if (view === 'systems') loadSystems();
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
function summary(run) {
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
  return `<div class="run-top"><div><h2>${esc(run.config.method)} ${esc(run.config.url)}</h2><div class="run-meta">${run.config.system ? `${esc(run.config.system)} · ` : ""}${esc(run.config.environment)}${run.config.production ? ' · Produção' : ''} · ${esc(new Date(run.startedAt).toLocaleString('pt-BR'))}</div></div><span class="badge ${badge}">${esc(run.status)}</span></div><div class="metrics"><div class="metric"><span>Requisições</span><strong>${Number(requests).toLocaleString('pt-BR')}</strong></div><div class="metric"><span>Vazão média</span><strong>${Number(rps).toFixed(1)} req/s</strong></div><div class="metric"><span>Latência p95</span><strong>${p95 == null ? '—' : `${Number(p95).toFixed(0)} ms`}</strong></div><div class="metric"><span>Erros HTTP</span><strong>${errors == null ? '—' : `${Number(errors).toFixed(1)}%`}</strong></div></div><p class="detail-note">Carga: ${esc(run.config.vus)} VUs · ${esc(run.config.duration)} s no patamar · rampa de ${esc(run.config.ramp)} s${run.status === 'executando' ? ` · VUs atuais: ${esc(run.metrics.vus)}<br>O p95 ao vivo usa as últimas 10 mil amostras e pode diferir do resultado final do k6.` : `<br>Limites: p95 &lt; ${esc(run.config.p95)} ms — ${threshold(duration, `p(95)<${run.config.p95}`)} · erros ≤ ${esc(run.config.errorPct)}% — ${threshold(failed, `rate<=${run.config.errorPct / 100}`)}`}</p>${run.message ? `<p class="error">${esc(run.message)}</p>` : ''}`;
}
function renderExecution() { const run = running || selected; const area = $('#execution-content'); $('#stop').hidden = !running; area.className = run ? 'card run-card' : 'card empty'; area.innerHTML = run ? summary(run) : 'Nenhuma execução selecionada.'; }
function renderHistory() {
  const list = $('#history-list');
  if (!records.length) { list.innerHTML = '<div class="card empty">Nenhuma execução salva ainda.</div>'; return; }
  list.innerHTML = records.map((run, index) => `<button class="card run-card history-button" data-index="${index}" aria-label="Abrir execução ${esc(run.config.environment)} de ${esc(new Date(run.startedAt).toLocaleString('pt-BR'))}">${summary(run)}</button>`).join('');
  list.querySelectorAll('[data-index]').forEach(button => button.addEventListener('click', () => { selected = records[Number(button.dataset.index)]; navigate('execution'); }));
}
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
