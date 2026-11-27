const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const titles = { overview: 'Visão geral', new: 'Novo teste', execution: 'Execução', history: 'Histórico' };
let current = 'overview', selected = null, running = null, records = [];
function navigate(view) {
  current = view;
  document.querySelectorAll('.view').forEach(el => { el.hidden = el.id !== `view-${view}`; });
  document.querySelectorAll('.nav').forEach(el => { el.classList.toggle('active', el.dataset.view === view); });
  $('#header-title').textContent = titles[view];
  if (view === 'execution') renderExecution();
}
document.querySelectorAll('[data-view],[data-go]').forEach(el => el.addEventListener('click', () => navigate(el.dataset.view || el.dataset.go)));
const theme = localStorage.getItem('qa-pulse-theme') || 'light';
document.documentElement.dataset.theme = theme;
$('#theme').addEventListener('click', () => { const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'; document.documentElement.dataset.theme = next; localStorage.setItem('qa-pulse-theme', next); });
const form = $('#form');
form.elements.production.addEventListener('change', () => { $('#production-warning').hidden = !form.elements.production.checked; form.elements.productionConfirmation.required = form.elements.production.checked; });
async function api(path, options) { const response = await fetch(path, options); const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Não foi possível concluir a operação.'); return result; }
const post = data => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
form.addEventListener('submit', async event => {
  event.preventDefault();
  $('#form-error').textContent = '';
  const data = Object.fromEntries(new FormData(form)); data.production = form.elements.production.checked;
  const submit = form.querySelector('[type=submit]'); submit.disabled = true;
  try { running = await api('/api/run', post(data)); selected = running; navigate('execution'); await refresh(); }
  catch (error) { $('#form-error').textContent = error.message; }
  finally { submit.disabled = false; }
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
  return `<div class="run-top"><div><h2>${esc(run.config.method)} ${esc(run.config.url)}</h2><div class="run-meta">${esc(run.config.environment)}${run.config.production ? ' · Produção' : ''} · ${esc(new Date(run.startedAt).toLocaleString('pt-BR'))}</div></div><span class="badge ${badge}">${esc(run.status)}</span></div><div class="metrics"><div class="metric"><span>Requisições</span><strong>${Number(requests).toLocaleString('pt-BR')}</strong></div><div class="metric"><span>Vazão média</span><strong>${Number(rps).toFixed(1)} req/s</strong></div><div class="metric"><span>Latência p95</span><strong>${p95 == null ? '—' : `${Number(p95).toFixed(0)} ms`}</strong></div><div class="metric"><span>Erros HTTP</span><strong>${errors == null ? '—' : `${Number(errors).toFixed(1)}%`}</strong></div></div><p class="detail-note">Carga: ${esc(run.config.vus)} VUs · ${esc(run.config.duration)} s no patamar · rampa de ${esc(run.config.ramp)} s${run.status === 'executando' ? ` · VUs atuais: ${esc(run.metrics.vus)}<br>O p95 ao vivo usa as últimas 10 mil amostras e pode diferir do resultado final do k6.` : `<br>Limites: p95 &lt; ${esc(run.config.p95)} ms — ${threshold(duration, `p(95)<${run.config.p95}`)} · erros ≤ ${esc(run.config.errorPct)}% — ${threshold(failed, `rate<=${run.config.errorPct / 100}`)}`}</p>${run.message ? `<p class="error">${esc(run.message)}</p>` : ''}`;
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
