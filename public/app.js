import { compareRuns, analyzeStability, metricsOf, overviewStats } from './comparison.js';
import { guidedReport } from './guided-report.js';
import { browserReport, browserReportSummary } from './browser-report.js';
import { normalizePageUrl, validatePageForm } from './browser-form.js';
import { splitQueryInput } from './query-import.js';
import { highlightJavaScript } from './highlight.js';

const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const titles = {
  overview: 'Visão geral',
  systems: 'Sistemas',
  tests: 'Catálogo de testes',
  scripts: 'Scripts k6',
  compare: 'Comparar',
  new: 'Novo teste',
  execution: 'Execução',
  history: 'Histórico'
};
const validViews = new Set(Object.keys(titles));

let current = 'overview';
let selected = null;
let running = null;
let records = [];
let systems = [];
let editing = null;
let preview = [];
let scriptFiles = [];
let currentScript = null;
let pendingScript = null;
let savedTests = [];
let loadedHttpTest = null;
let loadedScriptTest = null;
let pendingRequest = null;
let comparePick = [];
let comparisonSignature = '';
let lastLatestSig = '';
let lastExecSig = '';
let lastHistorySig = '';
let lastHistoryTestsFilterSig = '';
let lastOverviewSig = '';
let lastK6Sig = '';
let fieldUid = 0;
const expandedHistoryIds = new Set();
const activeRunTab = new Map();

const form = $('#form');
const previewBox = $('#request-preview');
const systemSelect = $('#run-system');
const environmentSelect = $('#run-environment');
const routeSelect = $('#run-route');
const scriptForm = $('#script-form');
const scriptEditor = $('#script-source');
const scriptHighlight = $('#script-highlight');
function syncScriptHighlight() {
  scriptHighlight.innerHTML = highlightJavaScript(scriptEditor.value) + '\n';
  scriptHighlight.scrollTop = scriptEditor.scrollTop;
  scriptHighlight.scrollLeft = scriptEditor.scrollLeft;
}
scriptEditor.addEventListener('input', syncScriptHighlight);
scriptEditor.addEventListener('scroll', () => {
  scriptHighlight.scrollTop = scriptEditor.scrollTop;
  scriptHighlight.scrollLeft = scriptEditor.scrollLeft;
});
const scriptSystem = $('#script-system');
const scriptEnv = $('#script-environment');
const baseSelect = $('#compare-base');
const currentSelect = $('#compare-current');

function viewFromHash() {
  const raw = window.location.hash.replace(/^#/, '').trim();
  return validViews.has(raw) ? raw : 'overview';
}

function navigate(view, { updateHash = true } = {}) {
  if (!validViews.has(view)) view = 'overview';
  if (view === 'scripts') { view = 'new'; setCreationMode('script'); }
  else if (view === 'new') setCreationMode('visual');
  current = view;
  $('#mobile-menu-toggle').setAttribute('aria-expanded', 'false');
  document.querySelectorAll('.view').forEach(el => { el.hidden = el.id !== `view-${view}`; });
  document.querySelectorAll('.nav').forEach(el => {
    const active = el.dataset.view === view;
    el.classList.toggle('active', active);
    if (active) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
  $('#header-title').textContent = titles[view];
  if (updateHash && window.location.hash !== `#${view}`) {
    window.location.hash = view;
  }
  if (view === 'execution') renderExecution({ force: true });
  if (view === 'history') renderHistory();
  if (view === 'systems') loadSystems();
  if (view === 'tests') loadTests();
  if (view === 'new') loadScripts();
  if (view === 'compare') updateComparisonOptions();
}

$('#mobile-menu-toggle').addEventListener('click', event => {
  const button = event.currentTarget;
  button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') !== 'true'));
});

function setCreationMode(mode) {
  const script = mode === 'script';
  const browser = mode === 'browser';
  form.hidden = script || browser;
  $('#browser-form').hidden = !browser;
  $('#view-scripts').hidden = !script;
  $('#mode-visual').setAttribute('aria-pressed', String(!script && !browser));
  $('#mode-browser').setAttribute('aria-pressed', String(browser));
  $('#mode-script').setAttribute('aria-pressed', String(script));
}
$('#mode-visual').addEventListener('click', () => setCreationMode('visual'));
$('#mode-browser').addEventListener('click', () => setCreationMode('browser'));
$('#mode-script').addEventListener('click', () => { setCreationMode('script'); loadScripts(); });

const browserForm = $('#browser-form');
let pendingBrowser = null;
const browserFieldErrors = { url: '#browser-url-error', environment: '#browser-environment-error', selector: '#browser-selector-error', productionConfirmation: '#browser-confirmation-error' };
function clearBrowserError(name) {
  if (!browserFieldErrors[name]) return;
  $(browserFieldErrors[name]).textContent = '';
  browserForm.elements[name].removeAttribute('aria-invalid');
}
function invalidateBrowserPreview(event) {
  pendingBrowser = null; $('#browser-preview').hidden = true;
  $('#browser-production-warning').hidden = !browserForm.elements.production.checked;
  clearBrowserError(event.target.name);
  if (event.target.name === 'production') clearBrowserError('productionConfirmation');
  $('#browser-error').textContent = '';
}
browserForm.addEventListener('input', invalidateBrowserPreview);
browserForm.addEventListener('change', invalidateBrowserPreview);
browserForm.elements.url.addEventListener('blur', () => { browserForm.elements.url.value = normalizePageUrl(browserForm.elements.url.value); });
browserForm.addEventListener('submit', event => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(browserForm));
  values.production = browserForm.elements.production.checked;
  const { data, errors } = validatePageForm(values);
  if (!errors.url && browserForm.dataset.requiresQuery && !new URL(data.url).search && new URL(data.url).href === browserForm.dataset.requiresQuery) errors.url = 'Esta execução usava parâmetros que não foram salvos. Informe novamente a URL com os parâmetros para repeti-la.';
  browserForm.elements.url.value = data.url;
  for (const name of Object.keys(browserFieldErrors)) {
    clearBrowserError(name);
    if (errors[name]) { $(browserFieldErrors[name]).textContent = errors[name]; browserForm.elements[name].setAttribute('aria-invalid', 'true'); }
  }
  const firstInvalid = Object.keys(browserFieldErrors).find(name => errors[name]);
  if (firstInvalid) { pendingBrowser = null; $('#browser-preview').hidden = true; $('#browser-error').textContent = 'Revise os campos destacados antes de continuar.'; browserForm.elements[firstInvalid].focus(); return; }
  $('#browser-error').textContent = ''; pendingBrowser = data;
  const destination = new URL(data.url);
  const hasQuery = Boolean(destination.search);
  destination.search = '';
  $('#browser-preview-content').innerHTML = `<p><strong>Página:</strong> ${esc(destination.href)} · ${esc(data.environment)}${data.production ? ' · Produção' : ''}</p><p><strong>Parâmetros:</strong> ${hasQuery ? 'incluídos na visita · valores ocultos e não salvos no histórico' : 'nenhum'}</p><p><strong>Interação:</strong> ${data.selector ? `clique em ${esc(data.selector)}` : 'nenhuma; INP pode não ser medido'}</p><p>O navegador poderá seguir redirecionamentos e carregar recursos de outros destinos.</p>`;
  $('#browser-preview').hidden = false;
});
$('#browser-confirm').addEventListener('click', async event => {
  if (!pendingBrowser) return;
  const button = event.currentTarget; button.disabled = true;
  try { running = await api('/api/browser/run', post(pendingBrowser)); selected = running; browserForm.elements.url.value = running.config.url; delete browserForm.dataset.requiresQuery; pendingBrowser = null; $('#browser-preview').hidden = true; $('#browser-preview-content').replaceChildren(); navigate('execution'); await refresh(); }
  catch (error) { $('#browser-error').textContent = error.message; }
  finally { button.disabled = false; }
});

window.addEventListener('hashchange', () => {
  const target = viewFromHash();
  if (target !== current) navigate(target, { updateHash: false });
});

document.querySelectorAll('[data-view],[data-go]').forEach(el => el.addEventListener('click', () => navigate(el.dataset.view || el.dataset.go)));

const savedTheme = localStorage.getItem('qa-pulse-theme') || 'light';
document.documentElement.dataset.theme = savedTheme;

function updateThemeButton() {
  const isDark = document.documentElement.dataset.theme === 'dark';
  const label = $('#theme-label');
  const btn = $('#theme');
  if (label) label.textContent = isDark ? 'Escuro' : 'Claro';
  if (btn) {
    btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');
    btn.setAttribute('aria-label', isDark ? 'Tema escuro ativo. Alternar para tema claro' : 'Tema claro ativo. Alternar para tema escuro');
  }
}

$('#theme').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('qa-pulse-theme', next);
  updateThemeButton();
});

form.elements.production.addEventListener('change', updateProduction);

async function api(path, options) {
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Não foi possível concluir a operação.');
  return result;
}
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

const loadPresets = {
  smoke: { vus: 1, duration: 5, ramp: 0 },
  padrao: { vus: 10, duration: 30, ramp: 5 },
  estresse: { vus: 50, duration: 60, ramp: 15 },
  pico: { vus: 100, duration: 30, ramp: 5 }
};

function readStages() {
  return [...$('#load-stages').querySelectorAll('.stage-row')].map(row => {
    const value = row.querySelector('.stage-duration').value;
    return { duration: value === '' ? '' : Number(value) * Number(row.querySelector('.stage-unit').value), target: row.querySelector('.stage-target').value };
  });
}
function setLoadMode(mode) {
  const staged = mode === 'stages';
  $('#load-mode').value = staged ? 'stages' : 'simple';
  $('#simple-load').hidden = staged;
  $('#staged-load').hidden = !staged;
  for (const input of $('#simple-load').querySelectorAll('input')) input.disabled = staged;
  for (const input of $('#load-stages').querySelectorAll('input, select')) input.disabled = !staged;
  syncPresetButtons();
}
function addLoadStage(stage = { duration: 30, target: 5 }) {
  const list = $('#load-stages');
  if (list.children.length >= 20) { $('#form-error').textContent = 'O limite é de 20 etapas.'; return; }
  const row = document.createElement('div');
  row.className = 'stage-row';
  const seconds = Number(stage.duration);
  const unit = seconds > 0 && seconds % 3600 === 0 ? 3600 : seconds > 0 && seconds % 60 === 0 ? 60 : 1;
  row.innerHTML = `<strong class="stage-number"></strong><label>Duração<input class="stage-duration" type="number" min="1" max="${3600 / unit}" step="1" required value="${esc(seconds / unit)}"></label><label>Unidade<select class="stage-unit"><option value="1">Segundos</option><option value="60">Minutos</option><option value="3600">Horas</option></select></label><label>VUs ao final<input class="stage-target" type="number" min="0" max="200" step="1" required value="${esc(stage.target)}"></label><button type="button" class="button subtle">Remover etapa</button>`;
  row.querySelector('.stage-unit').value = String(unit);
  row.querySelector('.stage-unit').addEventListener('change', event => { row.querySelector('.stage-duration').max = 3600 / Number(event.target.value); });
  const renumber = () => [...list.children].forEach((item, index) => { item.querySelector('.stage-number').textContent = `Etapa ${index + 1}`; item.querySelector('.stage-duration').setAttribute('aria-label', `Duração da etapa ${index + 1}`); item.querySelector('.stage-unit').setAttribute('aria-label', `Unidade de duração da etapa ${index + 1}`); item.querySelector('.stage-target').setAttribute('aria-label', `VUs ao final da etapa ${index + 1}`); item.querySelector('button').setAttribute('aria-label', `Remover etapa ${index + 1}`); });
  row.querySelector('button').addEventListener('click', () => { row.remove(); if (!list.children.length) addLoadStage(); renumber(); invalidatePreview(); });
  list.append(row);
  renumber();
  row.querySelectorAll('input, select').forEach(input => { input.disabled = $('#load-mode').value !== 'stages'; });
  invalidatePreview();
}
function restoreLoadProfile(config) {
  $('#load-stages').replaceChildren();
  if (Array.isArray(config.stages) && config.stages.length) {
    for (const stage of config.stages) addLoadStage(stage);
    setLoadMode('stages');
  } else {
    addLoadStage();
    setLoadMode('simple');
  }
}
$('#load-mode').addEventListener('change', () => { setLoadMode($('#load-mode').value); invalidatePreview(); });
$('#add-load-stage').addEventListener('click', () => addLoadStage({ duration: 30, target: Number(readStages().at(-1)?.target) || 0 }));

function updateLoadSummary() {
  const box = $('#load-profile-summary');
  if (!box) return;
  if ($('#load-mode').value === 'stages') {
    const stages = readStages();
    const valid = stages.length && stages.every(s => s.duration !== '' && s.target !== '' && Number.isInteger(Number(s.duration)) && Number(s.duration) >= 1 && Number(s.duration) <= 3600 && Number.isInteger(Number(s.target)) && Number(s.target) >= 0 && Number(s.target) <= 200);
    const total = stages.reduce((sum, s) => sum + Number(s.duration), 0), peak = Math.max(0, ...stages.map(s => Number(s.target)));
    if (!valid || total > 3600 || !peak) { box.textContent = 'Informe etapas válidas: duração total até 3600 s e ao menos uma etapa com VUs.'; $('#load-chart').replaceChildren(); return; }
    box.textContent = `Tempo total estimado: ${total} s · pico de ${peak} VUs · ${stages.length} etapa(s)`;
    let time = 0;
    const points = [`0,${(100 - 90 / peak).toFixed(2)}`];
    for (const stage of stages) { time += Number(stage.duration); points.push(`${(time / total * 100).toFixed(2)},${(100 - Number(stage.target) / peak * 90).toFixed(2)}`); }
    $('#load-chart').innerHTML = `<svg viewBox="0 0 100 110" preserveAspectRatio="none" role="img" aria-label="Perfil de ${total} segundos, com pico de ${peak} usuários virtuais"><polyline points="${points.join(' ')}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke"/></svg><span>0 s</span><span>${total} s</span>`;
    return;
  }
  const vus = Number(form.elements.vus.value);
  const duration = Number(form.elements.duration.value);
  const ramp = Number(form.elements.ramp.value);
  if (!Number.isFinite(vus) || vus < 1 || !Number.isFinite(duration) || duration < 1 || !Number.isFinite(ramp) || ramp < 0) {
    box.textContent = 'Informe valores válidos para calcular o tempo total estimado.';
    return;
  }
  const total = ramp + duration;
  box.innerHTML = `Tempo total estimado: <strong>${total} s</strong> (${ramp} s de subida → ${duration} s no patamar com <strong>${vus} VU${vus === 1 ? '' : 's'}</strong>)`;
}

function syncPresetButtons() {
  const vus = Number(form.elements.vus.value), duration = Number(form.elements.duration.value), ramp = Number(form.elements.ramp.value);
  document.querySelectorAll('.preset-btn').forEach(btn => {
    const preset = loadPresets[btn.dataset.preset];
    const active = Boolean($('#load-mode').value === 'simple' && preset && preset.vus === vus && preset.duration === duration && preset.ramp === ramp);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  updateLoadSummary();
}

function invalidatePreview() { pendingRequest = null; previewBox.hidden = true; $('#generated-script-preview').hidden = true; syncPresetButtons(); }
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

const tokenToggleBtn = $('#toggle-token-visibility');
function setTokenVisibility(visible) {
  form.elements.token.type = visible ? 'text' : 'password';
  tokenToggleBtn.textContent = visible ? 'Ocultar' : 'Mostrar';
  tokenToggleBtn.setAttribute('aria-pressed', visible ? 'true' : 'false');
}
tokenToggleBtn.addEventListener('click', () => setTokenVisibility(form.elements.token.type === 'password'));

$('#format-json-btn').addEventListener('click', () => {
  $('#form-error').textContent = '';
  const raw = form.elements.jsonBody.value.trim();
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw);
    form.elements.jsonBody.value = JSON.stringify(parsed, null, 2);
    invalidatePreview();
  } catch {
    $('#form-error').textContent = 'O corpo precisa conter JSON válido.';
    form.elements.jsonBody.focus();
  }
});

function addKeyValueRow(container, { rowClass, nameLabel, nameClass, namePlaceholder, patternAttr = '', valueClass, maxLen, limitMessage, initialName = '', initialValue = '', defaultType = 'password', valueRequired = true, onChange = invalidatePreview, errorTarget = '#form-error' }) {
  if (container.children.length >= 20) { $(errorTarget).textContent = limitMessage; return; }
  const uid = `kv-val-${++fieldUid}`;
  const row = document.createElement('div');
  row.className = `header-row ${rowClass}`.trim();
  const isVisible = defaultType === 'text';
  row.innerHTML = `<label>${nameLabel}<input class="${nameClass}" maxlength="100" ${patternAttr} required placeholder="${namePlaceholder}" value="${esc(initialName)}"></label><div class="field-block"><label for="${uid}">Valor</label><div class="input-action-wrap"><input id="${uid}" class="${valueClass}" type="${defaultType}" maxlength="${maxLen}" autocomplete="off" ${valueRequired ? 'required' : ''}><button type="button" class="button subtle icon-toggle toggle-secret-btn" aria-label="Mostrar ou ocultar valor" aria-pressed="${isVisible ? 'true' : 'false'}">${isVisible ? 'Ocultar' : 'Mostrar'}</button></div></div><button type="button" class="button subtle remove-row-btn">Remover</button>`;
  const valInput = row.querySelector(`.${valueClass}`);
  valInput.value = initialValue;
  const toggleBtn = row.querySelector('.toggle-secret-btn');
  toggleBtn.addEventListener('click', () => {
    const show = valInput.type === 'password';
    valInput.type = show ? 'text' : 'password';
    toggleBtn.textContent = show ? 'Ocultar' : 'Mostrar';
    toggleBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
  });
  row.querySelector('.remove-row-btn').addEventListener('click', () => { row.remove(); onChange(); });
  container.append(row);
  onChange();
}

const addQueryRow = (initialName = '', { initialValue = '', allowEmpty = false } = {}) => addKeyValueRow($('#query-fields'), {
  rowClass: 'query-row',
  nameLabel: 'Nome do parâmetro',
  nameClass: 'query-name',
  namePlaceholder: 'Ex.: status',
  patternAttr: 'pattern="[A-Za-z0-9_.\\-]{1,100}"',
  valueClass: 'query-value',
  maxLen: 2048,
  limitMessage: 'O limite é de 20 parâmetros de consulta.',
  initialName,
  initialValue,
  valueRequired: !allowEmpty,
  defaultType: 'text'
});

const addHeaderRow = (initialName = '') => addKeyValueRow($('#header-fields'), {
  rowClass: '',
  nameLabel: 'Nome do cabeçalho',
  nameClass: 'header-name',
  namePlaceholder: 'Ex.: Accept',
  valueClass: 'header-value',
  maxLen: 4096,
  limitMessage: 'O limite é de 20 cabeçalhos.',
  initialName,
  defaultType: 'password'
});

$('#add-query').addEventListener('click', () => addQueryRow());
$('#add-header').addEventListener('click', () => addHeaderRow());

function separateQuery(field) {
  try {
    const result = splitQueryInput(field.value, { existingCount: $('#query-fields').children.length, relative: field === form.elements.path });
    if (!result) return true;
    field.value = result.base;
    for (const entry of result.entries) addQueryRow(entry.name, { initialValue: entry.value, allowEmpty: true });
    $('#advanced-request').open = true;
    $('#query-import-error').textContent = '';
    field.removeAttribute('aria-invalid');
    $('#query-import-status').textContent = `${result.entries.length} parâmetro(s) separado(s) e adicionado(s) à requisição. Os valores não serão salvos no histórico.`;
    $('#query-import-status').hidden = false;
    invalidatePreview();
    return true;
  } catch (error) {
    $('#query-import-status').hidden = true;
    $('#query-import-error').textContent = error.message;
    field.setAttribute('aria-invalid', 'true');
    return false;
  }
}
function separateCurrentQuery() { return separateQuery(systemSelect.value ? form.elements.path : form.elements.url); }
for (const field of [form.elements.url, form.elements.path]) {
  field.addEventListener('input', () => { field.removeAttribute('aria-invalid'); $('#query-import-error').textContent = ''; $('#query-import-status').hidden = true; });
  field.addEventListener('blur', () => separateQuery(field));
  field.addEventListener('paste', () => setTimeout(() => separateQuery(field), 0));
}
form.addEventListener('reset', () => {
  $('#query-import-error').textContent = ''; $('#query-import-status').hidden = true;
  for (const field of [form.elements.url, form.elements.path]) field.removeAttribute('aria-invalid');
});

form.addEventListener('submit', event => {
  event.preventDefault(); $('#form-error').textContent = '';
  if (!separateCurrentQuery()) return;
  const data = Object.fromEntries(new FormData(form));
  if ($('#load-mode').value === 'stages') data.stages = readStages();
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
  const load = data.stages ? data.stages.map((s, i) => `${i + 1}: ${esc(s.duration)} s → ${esc(s.target)} VUs`).join(' · ') : `${esc(data.vus)} VUs · ${esc(data.ramp)} s de rampa · ${esc(data.duration)} s no patamar`;
  if (data.stages && (data.stages.reduce((sum, s) => sum + Number(s.duration), 0) > 3600 || !data.stages.some(s => Number(s.target) > 0))) { $('#form-error').textContent = 'A duração total deve ser de até 3600 s e ao menos uma etapa precisa ter VUs.'; pendingRequest = null; return; }
  $('#request-preview-content').innerHTML = `<dl class="preview-list"><div><dt>Destino</dt><dd>${esc(data.method)} ${esc(destination)}</dd></div><div><dt>Ambiente</dt><dd>${system ? `${esc(system.name)} · ` : ''}${esc(env?.name || data.environment)}${(env?.production ?? data.production) ? ' · Produção' : ''}</dd></div><div><dt>Carga</dt><dd>${load}</dd></div><div><dt>Limites</dt><dd>p95 &lt; ${esc(data.p95)} ms · erros ≤ ${esc(data.errorPct)}%${checksSummary.length ? ` · verificações: ${esc(checksSummary.join(', '))}` : ''}</dd></div><div><dt>Autenticação</dt><dd>${data.token ? 'Bearer configurado · valor oculto' : 'Sem token Bearer'}</dd></div><div><dt>Parâmetros de consulta</dt><dd>${queryNames.length ? `${queryNames.map(esc).join(', ')} · valores ocultos` : 'Nenhum'}</dd></div><div><dt>Cabeçalhos</dt><dd>${headerNames.length ? `${headerNames.map(esc).join(', ')} · valores ocultos` : 'Nenhum'}</dd></div><div><dt>Corpo</dt><dd>${data.jsonBody?.trim() ? 'JSON configurado · conteúdo oculto' : 'Sem corpo'}</dd></div></dl>`;
  previewBox.hidden = false; previewBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});
form.addEventListener('invalid', event => {
  if ($('#advanced-request').contains(event.target)) $('#advanced-request').open = true;
}, true);

async function generateScript() {
  if (!separateCurrentQuery()) throw new Error('Revise a URL e os parâmetros destacados acima.');
  const data = Object.fromEntries(new FormData(form));
  if ($('#load-mode').value === 'stages') data.stages = readStages();
  data.production = form.elements.production.checked;
  data.queryParams = [...document.querySelectorAll('#query-fields .query-row')].map(row => ({ name: row.querySelector('.query-name').value, value: row.querySelector('.query-value').value }));
  data.headers = [...document.querySelectorAll('#header-fields .header-row')].map(row => ({ name: row.querySelector('.header-name').value, value: row.querySelector('.header-value').value }));
  return api('/api/scripts/from-http', post(data));
}

$('#show-generated-script').addEventListener('click', async () => {
  $('#form-error').textContent = '';
  try {
    const generated = await generateScript();
    $('#generated-script-source').textContent = generated.source;
    $('#generated-script-preview').hidden = false;
    $('#generated-script-preview').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (error) { $('#form-error').textContent = error.message; }
});
form.addEventListener('input', () => { $('#generated-script-preview').hidden = true; });
form.addEventListener('change', () => { $('#generated-script-preview').hidden = true; });
$('#edit-generated-script').addEventListener('click', async () => {
  try {
    if ($('#script-source').value && (!currentScript || $('#script-source').value !== currentScript.source)) {
      const accepted = await confirmModal({ title: 'Substituir texto do editor?', message: 'O texto não salvo será perdido. O teste visual será preservado.', confirmText: 'Substituir' });
      if (!accepted) return;
    }
    const generated = await generateScript();
    $('#script-select').value = '';
    currentScript = null;
    loadedScriptTest = null;
    updateTestContext('script');
    $('#script-name').value = 'teste-gerado.js';
    $('#script-source').value = generated.source;
    syncScriptHighlight();
    scriptSystem.value = '';
    updateScriptSystem();
    scriptForm.elements.url.value = generated.target.url;
    scriptForm.elements.environment.value = generated.target.environment;
    scriptForm.elements.production.checked = generated.target.production;
    updateScriptProduction();
    $('#script-vars').replaceChildren();
    addScriptVarRow('PULSE_REQUEST');
    const input = $('#script-vars .var-value');
    input.maxLength = 131072;
    input.value = JSON.stringify(generated.request);
    scriptForm.elements.trusted.checked = false;
    resetScriptPreview();
    setCreationMode('script');
    $('#script-source').focus();
  } catch (error) { $('#form-error').textContent = error.message; }
});

$('#confirm-run').addEventListener('click', async () => {
  if (!pendingRequest) return;
  const button = $('#confirm-run'); button.disabled = true; $('#form-error').textContent = '';
  try {
    running = await api('/api/run', post(pendingRequest)); selected = running;
    form.elements.token.value = ''; setTokenVisibility(false); form.elements.jsonBody.value = '';
    $('#query-fields').replaceChildren(); $('#header-fields').replaceChildren(); invalidatePreview();
    navigate('execution'); await refresh();
  } catch (error) { $('#form-error').textContent = error.message; invalidatePreview(); $('#form-error').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  finally { button.disabled = false; }
});

$('#stop').addEventListener('click', async () => {
  $('#stop').disabled = true;
  try { await api('/api/stop', post({})); }
  catch (error) { notify(error.message, true); }
  finally { $('#stop').disabled = false; }
});

function statusBadgeClass(status) {
  if (status === 'concluído') return 'ok';
  if (status === 'executando') return 'live';
  if (status === 'limites excedidos') return 'warn';
  if (status === 'falhou') return 'bad';
  return 'neutral';
}

function methodBadgeClass(method, isScript = false) {
  if (isScript) return 'method-script';
  const m = String(method || '').toUpperCase();
  if (m === 'POST') return 'method-post';
  if (m === 'PUT' || m === 'PATCH') return 'method-put';
  if (m === 'DELETE') return 'method-delete';
  return 'method-get';
}

function formatRunTitle(run) {
  const c = run.config || {};
  if (c.mode === 'browser') return `<span class="method-badge method-script">PÁGINA</span><span class="url-text">${esc(c.url || '')}</span>${c.hasQuery ? '<span class="hint">Parâmetros informados · não salvos</span>' : ''}`;
  if (c.mode === 'script') {
    return `<span class="method-badge method-script">SCRIPT</span><span class="run-title-text">${esc(c.scriptName || 'Script k6')}</span><span class="url-text run-declared-url">destino declarado: ${esc(c.url || '')}</span>`;
  }
  const method = String(c.method || 'HTTP').toUpperCase();
  return `<span class="method-badge ${methodBadgeClass(method)}">${esc(method)}</span><span class="url-text">${esc(c.url || '')}</span>`;
}

function metricVal(metric, key) {
  const v = metric?.[key] ?? metric?.values?.[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function formatBytes(bytes) {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  const abs = Math.abs(bytes);
  if (abs < 1000) return `${bytes.toFixed(0)} B`;
  if (abs < 1e6) return `${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(bytes / 1e3)} KB`;
  if (abs < 1e9) return `${new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(bytes / 1e6)} MB`;
  return `${new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(bytes / 1e9)} GB`;
}

function formatBytesRate(bytesPerSec) {
  if (bytesPerSec == null || !Number.isFinite(bytesPerSec)) return '—';
  return `${formatBytes(bytesPerSec)}/s`;
}

function formatMs(val, digits = 1) {
  if (val == null || !Number.isFinite(val)) return '—';
  const maxDigits = val > 0 && val < 0.1 ? 3 : digits;
  return `${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: maxDigits }).format(val)} ms`;
}

function formatCompactMs(val) {
  if (val == null || !Number.isFinite(val)) return '—';
  if (val === 0) return '0';
  if (val < 1) return val.toFixed(2);
  if (val < 10) return val.toFixed(1);
  return val.toFixed(0);
}

const HELP_CATALOG = {
  ov_runs: {
    title: 'Execuções locais',
    what: 'Total de testes de carga salvos nesta máquina.',
    how: 'Indica seu histórico acumulado. Cada execução gera métricas e diagnóstico próprio.'
  },
  ov_pass: {
    title: 'Aprovação nos limites',
    what: 'Percentual de execuções com limites avaliados que atenderam a todos eles.',
    how: 'Reúne testes e limites diferentes. Falhas de execução são contadas separadamente.',
    tip: 'Consulte o Histórico para analisar cada teste no seu contexto.'
  },
  ov_p95: {
    title: 'Último p95 final',
    what: 'P95 da execução finalizada mais recente com resumo disponível.',
    how: 'O valor pertence apenas à execução identificada abaixo. Compare testes com configurações semelhantes.'
  },
  ov_assets: {
    title: 'Ativos configurados',
    what: 'Soma de testes salvos no catálogo, sistemas cadastrados e scripts k6 importados.',
    how: 'Facilita repetir testes padronizados sem preencher URLs e metas do zero.'
  },
  req_count: {
    title: 'Requisições e Iterações',
    what: 'Total de chamadas HTTP feitas ao destino durante o teste. Cada iteração é uma volta completa do script de cada usuário virtual.',
    how: 'Em testes HTTP simples, 1 iteração = 1 requisição. Em scripts k6 com várias chamadas, 1 iteração gera várias requisições.'
  },
  rps: {
    title: 'Vazão HTTP (req/s)',
    what: 'Quantidade média de requisições por segundo que o sistema respondeu durante o teste.',
    how: 'Quanto maior, mais carga o destino suportou entregar por segundo.',
    tip: 'Se você dobrou os usuários virtuais (VUs) e a vazão parou de subir, o servidor atingiu o limite de capacidade.'
  },
  p95: {
    title: 'Latência p95',
    what: 'Tempo máximo que 95% das requisições levaram para responder (apenas os 5% piores demoraram mais que isso).',
    how: 'Quanto menor, melhor. É melhor que a média pura porque ignora raros picos isolados sem esconder lentidão real.',
    tip: 'Compare com a Mediana: se p95 for muito maior que a mediana, alguns usuários sofrem lentidão intermitente.'
  },
  errors: {
    title: 'Erros HTTP',
    what: 'Porcentagem de requisições que falharam (erro de rede, timeout ou status HTTP >= 400).',
    how: 'O ideal é 0,0%. Qualquer aumento indica instabilidade, limite de taxa (429) ou queda do servidor.',
    tip: 'Confira os chips de "Respostas por status HTTP" logo abaixo para saber o código exato da falha.'
  },
  data_rx: {
    title: 'Dados recebidos',
    what: 'Volume total de dados que o k6 baixou nas respostas do servidor e a velocidade média (KB/s).',
    how: 'Serve para medir o tamanho das respostas (payloads JSON, HTML, arquivos).'
  },
  data_tx: {
    title: 'Dados enviados',
    what: 'Volume total de dados enviados pelo teste ao servidor (requisições, cabeçalhos e corpo JSON).',
    how: 'Útil em testes de POST/PUT para acompanhar a largura de banda consumida no upload.'
  },
  chart_latency: {
    title: 'Gráfico de Latência HTTP',
    what: 'Evolução segundo a segundo do tempo de resposta: linha sólida = p95 (95% mais rápidas), linha tracejada = Média.',
    how: '↓ Quanto mais baixa e reta a linha, melhor. A linha tracejada vermelha marca o limite configurado.',
    tip: 'Se a linha subir progressivamente ao longo do teste, o servidor está acumulando fila sob carga.'
  },
  chart_rps_vus: {
    title: 'Vazão (req/s) e VUs ativos',
    what: 'Cruza quantos usuários virtuais simultâneos estavam rodando (linha tracejada) com quantas requisições por segundo foram entregues (linha sólida).',
    how: '↑ Em um sistema saudável, quando os VUs sobem na rampa, a vazão (req/s) acompanha subindo junto.'
  },
  chart_errors: {
    title: 'Gráfico de Erros HTTP',
    what: 'Percentual de requisições com erro em cada segundo da execução.',
    how: '↓ O ideal é a linha ficar colada no 0% abaixo da linha pontilhada de limite.',
    tip: 'Picos apenas no final do teste geralmente significam esgotamento de memória, conexões ou rate limit.'
  },
  chart_transfer: {
    title: 'Taxa de Transferência de Rede',
    what: 'Quantidade de dados baixados (Recebido) e enviados (Enviado) por segundo durante o teste.',
    how: 'Ajuda a identificar se respostas muito pesadas estão saturando a banda de rede.'
  },
  chart_iteration: {
    title: 'Duração da Iteração',
    what: 'Tempo total para um usuário virtual completar um ciclo inteiro do teste (chamada HTTP + espera/processamento do script).',
    how: '↓ Quanto menor, mais rápido cada usuário conclui a jornada.',
    tip: 'Em testes HTTP simples, acompanha de perto a Latência HTTP.'
  },
  chart_percentiles: {
    title: 'Distribuição por Percentis',
    what: 'Compara em barras a resposta mais rápida (Mín), a típica (Mediana), a Média, p90, p95 e a pior de todas (Máx).',
    how: '↓ Barras baixas e parecidas entre Med e p95 indicam estabilidade. Uma barra Máx muito alta mostra um pico isolado.'
  },
  chart_iter_rate: {
    title: 'Taxa de Iterações',
    what: 'Quantidade de ciclos completos concluídos por segundo por todos os VUs juntos.',
    how: '↑ Quanto maior, maior o ritmo de execução do teste.'
  },
  waterfall: {
    title: 'Decomposição do Tempo HTTP (Waterfall)',
    what: 'Divide o tempo médio de uma requisição nas 6 etapas reais do protocolo HTTP.',
    how: 'Mostra visualmente qual etapa está consumindo mais tempo: rede/TLS, processamento do servidor (TTFB) ou download.',
    tip: 'Se "Espera / TTFB" dominar a barra, otimize backend/banco. Se "Handshake TLS" ou "Conexão" dominar, avalie rede/keep-alive.'
  },
  http_req_blocked: {
    title: 'Bloqueio de Conexão (blocked)',
    what: 'Tempo que a requisição esperou na fila local antes de conseguir abrir uma conexão TCP/DNS.',
    how: '↓ Ideal próximo de 0 ms. Picos no primeiro segundo são normais ao abrir o pool de conexões.'
  },
  http_req_connecting: {
    title: 'Conexão TCP (connecting)',
    what: 'Tempo gasto no aperto de mão de rede (TCP handshake) até o servidor aceitar a conexão.',
    how: '↓ Ideal próximo de 0 ms após as conexões serem reutilizadas (keep-alive). Valores altos indicam latência de rede ou distância geográfica.'
  },
  http_req_tls_handshaking: {
    title: 'Handshake TLS/SSL (tls)',
    what: 'Tempo da negociação de criptografia HTTPS/certificado com o servidor.',
    how: '↓ Só ocorre na abertura de novas conexões HTTPS; deve cair para 0 ms quando a conexão é reutilizada.'
  },
  http_req_sending: {
    title: 'Envio da Requisição (sending)',
    what: 'Tempo gasto enviando cabeçalhos e corpo (JSON) daqui até o servidor.',
    how: '↓ Costuma ficar abaixo de 1 ms. Só sobe se você enviar payloads muito grandes ou houver gargalo de upload.'
  },
  http_req_waiting: {
    title: 'Espera / TTFB (waiting)',
    what: 'Time To First Byte: tempo que o servidor demorou processando (código, APIs, banco de dados) até devolver o 1º byte.',
    how: '↓ É o indicador mais direto da velocidade do backend/servidor.',
    tip: 'Se este tempo estiver alto, o problema está no servidor ou banco de dados, não na rede.'
  },
  http_req_receiving: {
    title: 'Recebimento da Resposta (receiving)',
    what: 'Tempo baixando os dados da resposta depois que o primeiro byte chegou.',
    how: '↓ Valores baixos indicam respostas leves. Se estiver alto, a resposta pode estar grande demais ou sem compressão (gzip).'
  },
  col_min: { title: 'Mínimo (Mín)', what: 'Menor tempo registrado entre todas as requisições.', how: 'Representa o melhor cenário possível durante o teste.' },
  col_med: { title: 'Mediana (Med)', what: 'O valor exatamente do meio: 50% foram mais rápidas e 50% mais lentas.', how: 'É a melhor referência do que o usuário comum experimenta.' },
  col_avg: { title: 'Média', what: 'Soma de todos os tempos dividida pelo número de requisições.', how: 'Pode ser puxada para cima por poucos casos muito lentos.' },
  col_p90: { title: 'Percentil 90 (p90)', what: '90% das requisições responderam neste tempo ou menos.', how: 'Mostra o limite de experiência da grande maioria dos usuários.' },
  col_p95: { title: 'Percentil 95 (p95)', what: '95% das requisições responderam neste tempo ou menos.', how: 'Métrica padrão de mercado para validar metas (SLAs) de performance.' },
  col_max: { title: 'Máximo (Máx)', what: 'O maior tempo registrado em todo o teste (pior requisição isolada).', how: 'Útil para detectar travamentos pontuais ou cold start.' },
  http_req_duration: { title: 'Duração total (http_req_duration)', what: 'Soma de envio + espera no servidor (TTFB) + recebimento da resposta.', how: 'É o tempo total percebido pela aplicação para completar a chamada HTTP.' },
  'http_req_duration{expected_response:true}': { title: 'Duração de respostas esperadas', what: 'Igual à duração total, mas considerando apenas respostas válidas (status 2xx/esperados).', how: 'Evita que erros rápidos (ex.: 404 ou 500 instantâneos) mascarem a latência real.' },
  iteration_duration: { title: 'Duração da iteração', what: 'Tempo total do ciclo completo executado pelo usuário virtual no script.', how: 'Inclui requisição HTTP, preparação e eventuais pausas configuradas.' },
  http_reqs: { title: 'Requisições HTTP', what: 'Contagem total e taxa por segundo de chamadas HTTP realizadas.', how: 'Indica o volume entregue pelo servidor.' },
  iterations: { title: 'Iterações concluídas', what: 'Quantas vezes a função principal do teste foi executada do início ao fim.', how: 'Mede ciclos de jornada completos.' },
  data_received: { title: 'Dados recebidos', what: 'Total de bytes baixados das respostas HTTP e taxa média.', how: 'Ajuda a estimar consumo de banda de saída do servidor.' },
  data_sent: { title: 'Dados enviados', what: 'Total de bytes enviados nas requisições e taxa média.', how: 'Ajuda a estimar tráfego de entrada enviado ao servidor.' },
  http_req_failed: { title: 'Taxa de falha HTTP', what: 'Proporção de requisições que falharam ou retornaram erro.', how: 'Ideal manter em 0%.' },
  vus: { title: 'Usuários virtuais (VUs)', what: 'Quantidade de usuários simultâneos simulados no momento final e faixa min/máx.', how: 'Cada VU executa requisições em loop durante o teste.' },
  vus_max: { title: 'VUs máximos alocados', what: 'Total máximo de usuários virtuais reservados pelo k6 para o cenário.', how: 'Reflete o pico de concorrência configurado na carga.' },
  checks: { title: 'Verificações (Checks)', what: 'Asserções funcionais configuradas (status HTTP esperado ou trecho no corpo).', how: 'Mostra quantas respostas passaram na validação de conteúdo.' }
};

function helpTip(key, { align = '' } = {}) {
  const item = HELP_CATALOG[key];
  if (!item) return '';
  return `<span class="help-wrap${align ? ` ${align}` : ''}"><button type="button" class="help-btn" aria-label="Entenda: ${esc(item.title)}">ⓘ</button><span class="help-popover" role="tooltip"><strong class="help-title">${esc(item.title)}</strong><span class="help-row"><b>O que é:</b> ${esc(item.what)}</span><span class="help-row"><b>Como ler:</b> ${esc(item.how)}</span>${item.tip ? `<span class="help-row"><b>Na prática:</b> ${esc(item.tip)}</span>` : ''}</span></span>`;
}

function hydrateOverviewHelp() {
  const map = {
    'kpi-total-runs': 'ov_runs',
    'kpi-pass-rate': 'ov_pass',
    'kpi-avg-p95': 'ov_p95',
    'kpi-assets': 'ov_assets'
  };
  for (const [id, key] of Object.entries(map)) {
    const labelEl = $(`#${id}`)?.previousElementSibling;
    if (labelEl && !labelEl.querySelector('.help-wrap')) {
      labelEl.insertAdjacentHTML('beforeend', helpTip(key, { align: id === 'kpi-assets' ? 'align-right' : '' }));
    }
  }
}

const chartExpandAttributes = title => `data-chart-expand tabindex="0" role="button" aria-label="Ampliar gráfico: ${esc(title)}"`;
const chartDialog = $('#chart-dialog');
const chartDialogContent = $('#chart-dialog-content');
let chartObserver = null;
let chartOpener = null;
let chartSource = null;

function showExpandedChart(card) {
  const copy = card.cloneNode(true);
  copy.querySelectorAll('.help-wrap').forEach(el => el.remove());
  const expanded = copy.querySelector('[data-chart-expand]');
  if (expanded) { expanded.removeAttribute('data-chart-expand'); expanded.removeAttribute('tabindex'); expanded.setAttribute('role', 'img'); expanded.setAttribute('aria-label', expanded.querySelector('title')?.textContent || 'Gráfico ampliado'); }
  chartDialogContent.replaceChildren(copy);
}

function openChart(card) {
  const button = card.querySelector('[data-chart-expand]');
  if (!button || chartDialog.contains(card)) return;
  chartOpener = button;
  const title = button.getAttribute('aria-label').replace('Ampliar gráfico: ', '');
  $('#chart-dialog-title').textContent = title;
  showExpandedChart(card);
  const root = card.closest('#execution-content, #latest');
  if (root) {
    const index = [...root.querySelectorAll('.chart-card')].indexOf(card);
    chartSource = { root, index, label: button.getAttribute('aria-label') };
    chartObserver = new MutationObserver(() => {
      const updated = root.querySelectorAll('.chart-card')[index];
      if (updated?.querySelector('[data-chart-expand]')?.getAttribute('aria-label') === button.getAttribute('aria-label')) showExpandedChart(updated);
    });
    chartObserver.observe(root, { childList: true, subtree: true });
  }
  chartDialog.showModal();
  $('#chart-dialog-close').focus();
}
document.addEventListener('click', event => {
  const card = event.target.closest('.chart-card');
  if (!card || event.target.closest('button, a')) return;
  openChart(card);
});
document.addEventListener('keydown', event => {
  if (!['Enter', ' '].includes(event.key) || !event.target.matches('[data-chart-expand]')) return;
  event.preventDefault();
  openChart(event.target.closest('.chart-card'));
});
$('#chart-dialog-close').addEventListener('click', () => chartDialog.close());
chartDialog.addEventListener('close', () => {
  chartObserver?.disconnect();
  chartObserver = null;
  chartDialogContent.replaceChildren();
  const updatedButton = chartSource?.root.querySelectorAll('.chart-card')[chartSource.index]?.querySelector('[data-chart-expand]');
  if (chartOpener?.isConnected) chartOpener.focus();
  else if (updatedButton?.getAttribute('aria-label') === chartSource?.label) updatedButton.focus();
  chartOpener = null;
  chartSource = null;
});

function svgChart({ title, caption, latestLabel, points, secondaryPoints = [], threshold = null, thresholdLabel = null, primaryLegend = '', secondaryLegend = '', sharedScale = false, danger = false, helpKey = '', helpAlign = '', direction = '', formatTick = t => `${t}s` }) {
  const left = 6, top = 10, width = 308, height = 88, bottomY = top + height;
  const headHtml = `<figcaption class="chart-head"><div><strong class="chart-title-row">${esc(title)}${helpKey ? helpTip(helpKey, { align: helpAlign }) : ''}</strong><span>${esc(caption)}</span></div><div class="chart-right"><strong class="chart-value">${esc(latestLabel)}</strong>${direction ? `<span class="chart-direction">${esc(direction)}</span>` : ''}</div></figcaption>`;
  if (!points.length) {
    return `<figure class="chart-card${danger ? ' chart-danger' : ''}">${headHtml}<div class="chart-empty">Sem amostras neste gráfico.</div></figure>`;
  }
  const minT = points[0].t, maxT = points[points.length - 1].t, spanT = Math.max(maxT - minT, 1);
  const rawMax = sharedScale && secondaryPoints.length
    ? Math.max(...points.map(p => p.v), ...secondaryPoints.map(p => p.v), threshold ?? 0, 0)
    : Math.max(...points.map(p => p.v), threshold ?? 0, 0);
  const maxVal = rawMax > 0 ? rawMax : 1;
  const xFor = t => (left + ((t - minT) / spanT) * width).toFixed(1);
  const yFor = (v, max) => (top + height - (Math.max(0, v) / max) * height).toFixed(1);
  const gridMarkup = [0.25, 0.5, 0.75]
    .map(ratio => {
      const y = (top + height * ratio).toFixed(1);
      return `<line class="chart-grid" x1="${left}" y1="${y}" x2="${left + width}" y2="${y}" />`;
    })
    .join('');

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
    const rawSecMax = Math.max(...secondaryPoints.map(p => p.v), 0);
    const maxSec = sharedScale ? maxVal : (rawSecMax > 0 ? rawSecMax : 1);
    const secCoords = secondaryPoints.length === 1
      ? `${left},${yFor(secondaryPoints[0].v, maxSec)} ${(left + width).toFixed(1)},${yFor(secondaryPoints[0].v, maxSec)}`
      : secondaryPoints.map(p => `${xFor(p.t)},${yFor(p.v, maxSec)}`).join(' ');
    secondaryMarkup = `<polyline class="chart-line-secondary" points="${secCoords}" />`;
  }
  let thresholdMarkup = '';
  if (threshold != null && Number.isFinite(threshold)) {
    const ty = Number(yFor(threshold, maxVal));
    const labelY = Math.max(top + 9, ty - 3).toFixed(1);
    const tLabel = thresholdLabel ? `Limite: ${thresholdLabel}` : `Limite: ${threshold}`;
    thresholdMarkup = `<line class="chart-threshold" x1="${left}" y1="${ty.toFixed(1)}" x2="${left + width}" y2="${ty.toFixed(1)}" /><text class="chart-threshold-label" x="${left + width}" y="${labelY}" text-anchor="end">${esc(tLabel)}</text>`;
  }
  const legendMarkup = secondaryPoints.length
    ? `<div class="chart-legend"><span class="legend-item"><span class="legend-swatch solid" aria-hidden="true"></span>${esc(primaryLegend || 'Principal')}</span><span class="legend-item"><span class="legend-swatch dashed" aria-hidden="true"></span>${esc(secondaryLegend || 'Secundário')}</span></div>`
    : '';
  return `<figure class="chart-card${danger ? ' chart-danger' : ''}">${headHtml}<svg class="chart-svg" ${chartExpandAttributes(title)} viewBox="0 0 320 120"><title>${esc(`${title}. ${caption}`)}</title>${gridMarkup}<line class="chart-axis" x1="${left}" y1="${bottomY}" x2="${left + width}" y2="${bottomY}" />${thresholdMarkup}<polygon class="chart-area" points="${areaCoords}" />${secondaryMarkup}<polyline class="chart-line" points="${lineCoords}" />${dotMarkup}<text class="chart-label" x="${left}" y="114">${esc(formatTick(minT))}</text><text class="chart-label" x="${left + width}" y="114" text-anchor="end">${esc(formatTick(maxT))}</text></svg>${legendMarkup}</figure>`;
}

function svgPercentileChart({ title, caption, latestLabel, metric, danger = false, helpKey = '', helpAlign = '', direction = '↓ menor é melhor' }) {
  const specs = [
    ['Mín', 'min'],
    ['Med', 'med'],
    ['Méd', 'avg'],
    ['p90', 'p(90)'],
    ['p95', 'p(95)'],
    ['Máx', 'max']
  ];
  const headHtml = `<figcaption class="chart-head"><div><strong class="chart-title-row">${esc(title)}${helpKey ? helpTip(helpKey, { align: helpAlign }) : ''}</strong><span>${esc(caption)}</span></div><div class="chart-right"><strong class="chart-value">${esc(latestLabel)}</strong>${direction ? `<span class="chart-direction">${esc(direction)}</span>` : ''}</div></figcaption>`;
  const bars = specs.map(([label, key]) => ({ label, value: metricVal(metric, key) })).filter(item => item.value != null);
  if (!bars.length) {
    return `<figure class="chart-card${danger ? ' chart-danger' : ''}">${headHtml}<div class="chart-empty">Sem amostras neste gráfico.</div></figure>`;
  }
  const left = 10, top = 24, bottomY = 98, height = bottomY - top, width = 300;
  const rawMax = Math.max(...bars.map(b => b.value), 0);
  const maxVal = rawMax > 0 ? rawMax : 1;
  const step = width / bars.length;
  const barW = Math.min(30, step * 0.56);
  const gridMarkup = [0.25, 0.5, 0.75]
    .map(r => `<line class="chart-grid" x1="${left}" y1="${(top + height * r).toFixed(1)}" x2="${left + width}" y2="${(top + height * r).toFixed(1)}" />`)
    .join('');
  const rectsMarkup = bars.map((b, i) => {
    const cx = left + step * (i + 0.5);
    const x = (cx - barW / 2).toFixed(1);
    const barH = b.value > 0 ? Math.max(2, (b.value / maxVal) * height) : 1;
    const y = (bottomY - barH).toFixed(1);
    return `<rect class="chart-bar" x="${x}" y="${y}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="3" /><text class="chart-bar-val" x="${cx.toFixed(1)}" y="${(bottomY - barH - 5).toFixed(1)}" text-anchor="middle">${esc(formatCompactMs(b.value))}</text><text class="chart-label" x="${cx.toFixed(1)}" y="114" text-anchor="middle">${esc(b.label)}</text>`;
  }).join('');
  return `<figure class="chart-card${danger ? ' chart-danger' : ''}">${headHtml}<svg class="chart-svg" ${chartExpandAttributes(title)} viewBox="0 0 320 120"><title>${esc(`${title}. ${caption}`)}</title>${gridMarkup}<line class="chart-axis" x1="${left}" y1="${bottomY}" x2="${left + width}" y2="${bottomY}" />${rectsMarkup}</svg></figure>`;
}

function svgTransferBarChart({ rxRate, txRate, rxTotal, txTotal }) {
  const rx = rxRate ?? 0, tx = txRate ?? 0;
  const maxVal = Math.max(rx, tx, 1);
  const bottomY = 98, top = 24, height = bottomY - top;
  const bars = [
    { label: 'Recebido', rate: rx, total: rxTotal, cls: 'chart-bar', cx: 95 },
    { label: 'Enviado', rate: tx, total: txTotal, cls: 'chart-bar-secondary', cx: 225 }
  ];
  const markup = bars.map(b => {
    const barH = b.rate > 0 ? Math.max(3, (b.rate / maxVal) * height) : 1;
    const y = (bottomY - barH).toFixed(1);
    return `<rect class="${b.cls}" x="${b.cx - 28}" y="${y}" width="56" height="${barH.toFixed(1)}" rx="4" /><text class="chart-bar-val" x="${b.cx}" y="${(bottomY - barH - 5).toFixed(1)}" text-anchor="middle">${esc(formatBytesRate(b.rate))}</text><text class="chart-label" x="${b.cx}" y="114" text-anchor="middle">${esc(b.label)} (${esc(formatBytes(b.total))})</text>`;
  }).join('');
  return `<figure class="chart-card"><figcaption class="chart-head"><div><strong class="chart-title-row">Taxa de Transferência${helpTip('chart_transfer')}</strong><span>Recebido vs. Enviado</span></div><div class="chart-right"><strong class="chart-value">${esc(formatBytesRate(rx + tx))}</strong><span class="chart-direction">⇄ tráfego de rede</span></div></figcaption><svg class="chart-svg" ${chartExpandAttributes('Taxa de Transferência')} viewBox="0 0 320 120"><title>Taxa de Transferência de Rede</title><line class="chart-axis" x1="10" y1="${bottomY}" x2="310" y2="${bottomY}" />${markup}</svg></figure>`;
}

const HTTP_PHASES = [
  { key: 'http_req_blocked', label: 'Bloqueio (blocked)', p95Key: 'blockedP95', avgKey: 'blockedAvg', cls: 'blocked', desc: 'Espera por slot de conexão TCP' },
  { key: 'http_req_connecting', label: 'Conexão TCP (connecting)', p95Key: 'connectingP95', avgKey: 'connectingAvg', cls: 'connecting', desc: 'Estabelecimento da conexão TCP' },
  { key: 'http_req_tls_handshaking', label: 'Handshake TLS (tls)', p95Key: 'tlsP95', avgKey: 'tlsAvg', cls: 'tls', desc: 'Negociação do certificado SSL/TLS', align: 'align-right' },
  { key: 'http_req_sending', label: 'Envio (sending)', p95Key: 'sendingP95', avgKey: 'sendingAvg', cls: 'sending', desc: 'Envio dos dados da requisição' },
  { key: 'http_req_waiting', label: 'Espera / TTFB (waiting)', p95Key: 'waitingP95', avgKey: 'waitingAvg', cls: 'waiting', desc: 'Tempo até o primeiro byte do servidor' },
  { key: 'http_req_receiving', label: 'Recebimento (receiving)', p95Key: 'receivingP95', avgKey: 'receivingAvg', cls: 'receiving', desc: 'Download do corpo da resposta', align: 'align-right' }
];

function renderOverviewCharts(run) {
  const guide = '<div class="tab-guide"><strong>Como ler esta aba:</strong> acompanhe se a velocidade (<em>Latência</em>) ficou baixa, se a entrega (<em>Vazão</em>) acompanhou os usuários simultâneos e se os <em>Erros</em> permaneceram zerados. Passe o mouse ou clique em <strong>ⓘ</strong> para detalhes.</div>';
  if (!Array.isArray(run.series) || !run.series.length) {
    return `${guide}${run.status === 'executando' ? '<p class="detail-note">Coletando pontos para os gráficos em tempo real...</p>' : ''}`;
  }
  const summaryMetrics = run.summary?.metrics || {};
  const p95Points = run.series.filter(p => p.p95 != null).map(p => ({ t: p.t, v: p.p95 }));
  const avgPoints = run.series.filter(p => p.avg != null).map(p => ({ t: p.t, v: p.avg }));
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

  const cards = [
    svgChart({
      title: 'Latência HTTP',
      caption: run.config.mode === 'script' ? 'Limites definidos no script' : `Limite < ${run.config.p95} ms`,
      latestLabel: lastP95 == null ? '—' : `${lastP95.toFixed(0)} ms`,
      points: p95Points,
      secondaryPoints: avgPoints,
      primaryLegend: 'p95',
      secondaryLegend: 'Média',
      sharedScale: true,
      threshold: run.config.p95,
      thresholdLabel: run.config.p95 != null ? `${run.config.p95} ms` : null,
      danger: p95Danger,
      helpKey: 'chart_latency',
      direction: '↓ menor é melhor'
    }),
    svgChart({
      title: 'Vazão e VUs',
      caption: `Pico ${peakRps.toFixed(1)} req/s · ${peakVus} VUs`,
      latestLabel: `${lastRps.toFixed(1)} req/s`,
      points: rpsPoints,
      secondaryPoints: vuPoints,
      primaryLegend: 'Vazão (req/s)',
      secondaryLegend: 'VUs ativos',
      helpKey: 'chart_rps_vus',
      direction: '↑ maior é melhor'
    }),
    svgChart({
      title: 'Erros HTTP',
      caption: run.config.mode === 'script' ? 'Limites definidos no script' : `Limite ≤ ${run.config.errorPct}%`,
      latestLabel: `${lastErr.toFixed(1)}%`,
      points: errPoints,
      threshold: run.config.errorPct,
      thresholdLabel: run.config.errorPct != null ? `${run.config.errorPct}%` : null,
      danger: errDanger,
      helpKey: 'chart_errors',
      helpAlign: 'align-right',
      direction: '↓ menor é melhor'
    })
  ];

  // 4. Taxa de transferência (data_received / data_sent)
  const hasTransferSeries = run.series.some(p => p.rxRate != null);
  if (hasTransferSeries) {
    const rxPoints = run.series.map(p => ({ t: p.t, v: (p.rxRate || 0) / 1000 }));
    const txPoints = run.series.map(p => ({ t: p.t, v: (p.txRate || 0) / 1000 }));
    const rxAvg = metricVal(summaryMetrics.data_received, 'rate') ?? run.metrics.rxRate;
    const rxTot = metricVal(summaryMetrics.data_received, 'count') ?? run.metrics.dataReceived;
    const txTot = metricVal(summaryMetrics.data_sent, 'count') ?? run.metrics.dataSent;
    cards.push(svgChart({
      title: 'Taxa de Transferência',
      caption: `Rec: ${formatBytes(rxTot)} · Env: ${formatBytes(txTot)}`,
      latestLabel: formatBytesRate(rxAvg),
      points: rxPoints,
      secondaryPoints: txPoints,
      primaryLegend: 'Recebido (KB/s)',
      secondaryLegend: 'Enviado (KB/s)',
      sharedScale: true,
      helpKey: 'chart_transfer',
      direction: '⇄ tráfego de rede'
    }));
  } else if (summaryMetrics.data_received || summaryMetrics.data_sent) {
    cards.push(svgTransferBarChart({
      rxRate: metricVal(summaryMetrics.data_received, 'rate'),
      txRate: metricVal(summaryMetrics.data_sent, 'rate'),
      rxTotal: metricVal(summaryMetrics.data_received, 'count'),
      txTotal: metricVal(summaryMetrics.data_sent, 'count')
    }));
  }

  // 5. Duração da Iteração (iteration_duration)
  const iterP95Points = run.series.filter(p => p.iterP95 != null).map(p => ({ t: p.t, v: p.iterP95 }));
  const iterAvgPoints = run.series.filter(p => p.iterAvg != null).map(p => ({ t: p.t, v: p.iterAvg }));
  if (iterP95Points.length) {
    const lastIter = iterP95Points[iterP95Points.length - 1].v;
    cards.push(svgChart({
      title: 'Duração da Iteração',
      caption: 'Tempo completo de cada iteração',
      latestLabel: `${lastIter.toFixed(0)} ms`,
      points: iterP95Points,
      secondaryPoints: iterAvgPoints,
      primaryLegend: 'p95',
      secondaryLegend: 'Média',
      sharedScale: true,
      helpKey: 'chart_iteration',
      direction: '↓ menor é melhor'
    }));
  } else if (summaryMetrics.iteration_duration) {
    const avgIter = metricVal(summaryMetrics.iteration_duration, 'avg');
    cards.push(svgPercentileChart({
      title: 'Duração da Iteração',
      caption: 'Distribuição final (ms)',
      latestLabel: formatMs(avgIter),
      metric: summaryMetrics.iteration_duration,
      helpKey: 'chart_iteration',
      direction: '↓ menor é melhor'
    }));
  }

  // 6. Percentis de Latência HTTP (resumo final) ou Taxa de Iterações (ao vivo)
  if (summaryMetrics.http_req_duration) {
    const medDur = metricVal(summaryMetrics.http_req_duration, 'med');
    cards.push(svgPercentileChart({
      title: 'Percentis de Latência',
      caption: 'Mín · Med · Média · p90 · p95 · Máx (ms)',
      latestLabel: `Med ${formatMs(medDur, 0)}`,
      metric: summaryMetrics.http_req_duration,
      danger: p95Danger,
      helpKey: 'chart_percentiles',
      helpAlign: 'align-right',
      direction: '↓ menor é melhor'
    }));
  } else if (run.series.some(p => p.iterRate != null)) {
    const iterRatePoints = run.series.map(p => ({ t: p.t, v: p.iterRate || 0 }));
    const lastIterRate = iterRatePoints[iterRatePoints.length - 1]?.v ?? 0;
    cards.push(svgChart({
      title: 'Taxa de Iterações',
      caption: 'Iterações concluídas por segundo',
      latestLabel: `${lastIterRate.toFixed(1)} iter/s`,
      points: iterRatePoints,
      helpKey: 'chart_iter_rate',
      helpAlign: 'align-right',
      direction: '↑ maior é melhor'
    }));
  }

  return `${guide}<div class="charts">${cards.join('')}</div>`;
}

function renderTimingsTab(run) {
  const summaryMetrics = run.summary?.metrics || {};
  const series = Array.isArray(run.series) ? run.series : [];
  const guide = '<div class="tab-guide"><strong>Como ler esta aba:</strong> cada chamada HTTP passa por etapas (conectar na rede, negociar HTTPS, enviar dados, esperar o servidor pensar e baixar a resposta). Aqui você descobre exatamente em qual etapa está o gargalo.</div>';

  const phaseData = HTTP_PHASES.map(phase => {
    const m = summaryMetrics[phase.key];
    let avg = metricVal(m, 'avg');
    let p95 = metricVal(m, 'p(95)');
    let max = metricVal(m, 'max');
    if (avg == null && series.length) {
      const vals = series.map(p => p[phase.avgKey]).filter(v => v != null);
      if (vals.length) avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    }
    if (p95 == null && series.length) {
      const p95Vals = series.map(p => p[phase.p95Key]).filter(v => v != null);
      if (p95Vals.length) p95 = p95Vals[p95Vals.length - 1];
    }
    return { ...phase, metric: m, avg: avg ?? 0, p95, max };
  });

  const totalAvg = phaseData.reduce((acc, p) => acc + p.avg, 0);
  let cursor = 0;
  const segmentsMarkup = totalAvg > 0
    ? phaseData.map(p => {
        if (p.avg <= 0) return '';
        const w = (p.avg / totalAvg) * 600;
        const rect = `<rect class="wf-seg wf-${p.cls}" x="${cursor.toFixed(2)}" y="0" width="${Math.max(w, 1).toFixed(2)}" height="18"><title>${esc(`${p.label}: ${formatMs(p.avg)} (${((p.avg / totalAvg) * 100).toFixed(1)}%)`)}</title></rect>`;
        cursor += w;
        return rect;
      }).join('')
    : '';

  const breakdownHtml = `<div class="timing-breakdown">
    <div class="timing-breakdown-head">
      <strong>Decomposição média do tempo HTTP (Waterfall)${helpTip('waterfall')}</strong>
      <span>Soma média das fases: ${formatMs(totalAvg)}</span>
    </div>
    <div class="waterfall-bar">
      <svg class="waterfall-svg" viewBox="0 0 600 18" preserveAspectRatio="none" role="img" aria-label="Decomposição média das fases HTTP">${segmentsMarkup}</svg>
    </div>
    <div class="waterfall-legend">
      ${phaseData.map(p => {
        const share = totalAvg > 0 ? ((p.avg / totalAvg) * 100).toFixed(1) : '0.0';
        return `<div class="waterfall-item"><span class="wf-dot wf-${p.cls}" aria-hidden="true"></span><div class="waterfall-item-text"><strong>${esc(p.label)} · ${share}%${helpTip(p.key, { align: p.align || '' })}</strong><span>Méd: ${formatMs(p.avg)} · p95: ${formatMs(p.p95)} · Máx: ${formatMs(p.max)}</span></div></div>`;
      }).join('')}
    </div>
  </div>`;

  const chartsMarkup = phaseData.map(phase => {
    const p95Points = series.filter(p => p[phase.p95Key] != null).map(p => ({ t: p.t, v: p[phase.p95Key] }));
    const avgPoints = series.filter(p => p[phase.avgKey] != null).map(p => ({ t: p.t, v: p[phase.avgKey] }));
    if (p95Points.length) {
      const last = p95Points[p95Points.length - 1].v;
      return svgChart({
        title: phase.label,
        caption: phase.desc,
        latestLabel: formatMs(last),
        points: p95Points,
        secondaryPoints: avgPoints,
        primaryLegend: 'p95',
        secondaryLegend: 'Média',
        sharedScale: true,
        helpKey: phase.key,
        helpAlign: phase.align || '',
        direction: '↓ menor é melhor'
      });
    }
    if (phase.metric) {
      return svgPercentileChart({
        title: phase.label,
        caption: `${phase.desc} (ms)`,
        latestLabel: `Méd ${formatMs(metricVal(phase.metric, 'avg'))}`,
        metric: phase.metric,
        helpKey: phase.key,
        helpAlign: phase.align || '',
        direction: '↓ menor é melhor'
      });
    }
    return `<figure class="chart-card"><figcaption class="chart-head"><div><strong class="chart-title-row">${esc(phase.label)}${helpTip(phase.key, { align: phase.align || '' })}</strong><span>${esc(phase.desc)}</span></div><div class="chart-right"><strong class="chart-value">—</strong><span class="chart-direction">↓ menor é melhor</span></div></figcaption><div class="chart-empty">Sem amostras nesta fase.</div></figure>`;
  }).join('');

  return `${guide}${breakdownHtml}<div class="charts">${chartsMarkup}</div>`;
}

const KNOWN_TRENDS = [
  ['http_req_duration', 'Duração total da requisição'],
  ['http_req_duration{expected_response:true}', 'Duração de respostas esperadas'],
  ['http_req_waiting', 'Espera / TTFB do servidor'],
  ['http_req_blocked', 'Bloqueio de conexão TCP'],
  ['http_req_connecting', 'Tempo de conexão TCP'],
  ['http_req_tls_handshaking', 'Handshake SSL/TLS'],
  ['http_req_sending', 'Envio da requisição'],
  ['http_req_receiving', 'Recebimento da resposta'],
  ['iteration_duration', 'Duração da iteração']
];

const KNOWN_OTHER_METRICS = [
  ['http_reqs', 'Requisições HTTP', 'Counter'],
  ['iterations', 'Iterações concluídas', 'Counter'],
  ['data_received', 'Dados recebidos', 'Counter'],
  ['data_sent', 'Dados enviados', 'Counter'],
  ['http_req_failed', 'Taxa de falha HTTP', 'Rate'],
  ['vus', 'Usuários virtuais (VUs)', 'Gauge'],
  ['vus_max', 'VUs máximos alocados', 'Gauge'],
  ['checks', 'Verificações (Checks)', 'Rate']
];

function renderSummaryTab(run) {
  const guide = '<div class="tab-guide"><strong>Como ler esta aba:</strong> compara o caso mais rápido (<em>Mín</em>) e o típico (<em>Mediana</em>) até os 5% mais lentos (<em>p95</em>) e o pior pico isolado (<em>Máx</em>). Passe o mouse ou clique em <strong>ⓘ</strong> para entender qualquer termo.</div>';
  const glossary = `<div class="percentile-glossary" aria-label="Guia rápido das colunas estatísticas">
    <div class="glossary-item"><strong>Mín</strong><span>A resposta mais rápida do teste.</span></div>
    <div class="glossary-item"><strong>Mediana</strong><span>Metade respondeu até este tempo (caso típico).</span></div>
    <div class="glossary-item"><strong>Média</strong><span>Média aritmética (pode subir com picos).</span></div>
    <div class="glossary-item"><strong>p(90)</strong><span>90% responderam até este tempo.</span></div>
    <div class="glossary-item"><strong>p(95)</strong><span>95% responderam até este tempo (meta SLA).</span></div>
    <div class="glossary-item"><strong>Máx</strong><span>A chamada mais lenta de todo o teste.</span></div>
  </div>`;

  const metrics = run.summary?.metrics;
  if (!metrics) {
    return `${guide}<div class="summary-table-card"><p class="hint">${run.status === 'executando' ? 'As tabelas estatísticas finais (mín, mediana, média, p90, p95 e máx) serão exibidas assim que o k6 concluir o resumo.' : 'Resumo estatístico do k6 indisponível para esta execução.'}</p></div>`;
  }

  const trendKeys = new Set(KNOWN_TRENDS.map(([k]) => k));
  const extraTrends = Object.entries(metrics)
    .filter(([k, m]) => !trendKeys.has(k) && metricVal(m, 'avg') != null && metricVal(m, 'p(95)') != null)
    .map(([k]) => [k, k]);
  const trendRows = [...KNOWN_TRENDS, ...extraTrends]
    .filter(([k]) => metrics[k])
    .map(([key, label]) => {
      const m = metrics[key];
      return `<tr><th scope="row"><span class="metric-label-row">${esc(label)}${helpTip(key)}</span><span class="k6-metric-code">${esc(key)}</span></th><td>${formatMs(metricVal(m, 'min'))}</td><td>${formatMs(metricVal(m, 'med'))}</td><td>${formatMs(metricVal(m, 'avg'))}</td><td>${formatMs(metricVal(m, 'p(90)'))}</td><td>${formatMs(metricVal(m, 'p(95)'))}</td><td>${formatMs(metricVal(m, 'max'))}</td></tr>`;
    }).join('');

  const otherKeys = new Set(KNOWN_OTHER_METRICS.map(([k]) => k));
  const extraOthers = Object.entries(metrics)
    .filter(([k]) => !otherKeys.has(k) && !trendKeys.has(k) && !extraTrends.some(([ek]) => ek === k))
    .map(([k, m]) => [k, k, metricVal(m, 'count') != null ? 'Counter' : (metricVal(m, 'rate') != null || metricVal(m, 'passes') != null) ? 'Rate' : 'Gauge']);

  const otherRows = [...KNOWN_OTHER_METRICS, ...extraOthers]
    .filter(([k]) => metrics[k])
    .map(([key, label, kind]) => {
      const m = metrics[key];
      let valText = '—', rateText = '—';
      if (key === 'data_received' || key === 'data_sent') {
        valText = formatBytes(metricVal(m, 'count'));
        rateText = formatBytesRate(metricVal(m, 'rate'));
      } else if (kind === 'Counter') {
        const count = metricVal(m, 'count');
        const rate = metricVal(m, 'rate');
        valText = count == null ? '—' : Number(count).toLocaleString('pt-BR');
        rateText = rate == null ? '—' : `${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(rate)}/s`;
      } else if (kind === 'Rate') {
        const rate = metricVal(m, 'rate') ?? metricVal(m, 'value');
        const passes = metricVal(m, 'passes');
        const fails = metricVal(m, 'fails');
        valText = rate == null ? '—' : `${(rate * 100).toFixed(2)}%`;
        if (passes != null && fails != null) {
          rateText = key === 'http_req_failed'
            ? `${passes.toLocaleString('pt-BR')} falha(s) · ${fails.toLocaleString('pt-BR')} ok`
            : `${passes.toLocaleString('pt-BR')} ok · ${fails.toLocaleString('pt-BR')} falha(s)`;
        }
      } else {
        const val = metricVal(m, 'value');
        const min = metricVal(m, 'min');
        const max = metricVal(m, 'max');
        valText = val == null ? '—' : Number(val).toLocaleString('pt-BR');
        rateText = min != null && max != null ? `mín ${min} · máx ${max}` : '—';
      }
      return `<tr><th scope="row"><span class="metric-label-row">${esc(label)}${helpTip(key)}</span><span class="k6-metric-code">${esc(key)}</span></th><td>${esc(kind)}</td><td>${esc(valText)}</td><td>${esc(rateText)}</td></tr>`;
    }).join('');

  return `${guide}${glossary}<div class="summary-tables-grid">
    <div class="summary-table-card">
      <h3>Métricas de Tempo (Trends)</h3>
      <div class="k6-summary-wrap">
        <table class="k6-summary-table">
          <thead><tr><th scope="col">Métrica</th><th scope="col">Mín${helpTip('col_min')}</th><th scope="col">Mediana${helpTip('col_med')}</th><th scope="col">Média${helpTip('col_avg')}</th><th scope="col">p(90)${helpTip('col_p90')}</th><th scope="col">p(95)${helpTip('col_p95', { align: 'align-right' })}</th><th scope="col">Máx${helpTip('col_max', { align: 'align-right' })}</th></tr></thead>
          <tbody>${trendRows}</tbody>
        </table>
      </div>
    </div>
    <div class="summary-table-card">
      <h3>Contadores, Taxas e VUs (Counters, Rates &amp; Gauges)</h3>
      <div class="k6-summary-wrap">
        <table class="k6-summary-table">
          <thead><tr><th scope="col">Métrica</th><th scope="col">Tipo</th><th scope="col">Valor / Total</th><th scope="col">Taxa / Detalhe</th></tr></thead>
          <tbody>${otherRows}</tbody>
        </table>
      </div>
    </div>
  </div>`;
}

function renderGuidedReport(run) {
  const report = guidedReport(run);
  if (!report) return '';
  const cls = report.verdict === 'Precisa de atenção' ? 'warn' : report.verdict === 'Metas avaliadas atendidas' ? 'ok' : '';
  return `<section class="guided-report insights-box ${cls}" aria-label="Relatório orientado"><div class="insights-head"><strong>Relatório orientado</strong><span>Metas registradas nesta execução</span></div><p class="guided-verdict"><strong>${esc(report.verdict)}</strong></p>${report.limitations.length ? `<ul class="guided-limitations">${report.limitations.map(text => `<li>${esc(text)}</li>`).join('')}</ul>` : ''}<p class="hint">As sugestões ajudam a investigar e não identificam a causa por si só.</p><div class="guided-grid">${report.cards.map(card => `<article class="guided-card"><div class="guided-card-head"><h3>${esc(card.title)}</h3><span class="badge ${card.state === 'acima da meta' || card.state === 'atenção' ? 'warn' : card.state === 'dentro da meta' || card.state === 'sem falhas' ? 'ok' : 'neutral'}">${esc(card.state)}</span></div><p class="guided-result">${esc(card.result)}</p><p>${esc(card.explanation)}</p><p><strong>Próximo passo:</strong> ${esc(card.action)}</p></article>`).join('')}</div></section>`;
}

function renderPlainLanguageInsights(run, { requests, rps, p95, medDur, errors }) {
  const metrics = run.summary?.metrics || {};
  const series = Array.isArray(run.series) ? run.series : [];
  const maxDur = metricVal(metrics.http_req_duration, 'max');
  const insights = [];

  // 1. Veredito geral e limites
  if (run.status === 'executando') {
    insights.push(`<strong>Em andamento:</strong> até agora foram processadas <b>${Number(requests).toLocaleString('pt-BR')} requisições</b> (${Number(rps).toFixed(1)} req/s) com ${errors == null ? '—' : `${errors.toFixed(1)}%`} de erros.`);
  } else if (run.status === 'interrompido') {
    insights.push(`<strong>Teste interrompido:</strong> foram concluídas <b>${Number(requests).toLocaleString('pt-BR')} requisições</b> (média de ${Number(rps).toFixed(1)} req/s) antes da parada manual.`);
  } else if (run.config.mode !== 'script') {
    const p95Limit = Number(run.config.p95);
    const errLimit = Number(run.config.errorPct);
    if (run.status === 'concluído') {
      const margin = p95 != null && p95Limit > 0 ? Math.round(((p95Limit - p95) / p95Limit) * 100) : null;
      const marginText = margin != null && margin > 0 ? ` (${margin}% abaixo do limite de ${p95Limit} ms)` : ` (limite de ${p95Limit} ms)`;
      insights.push(`<strong>Resultado aprovado:</strong> foram registradas <b>${Number(requests).toLocaleString('pt-BR')} requisições</b> (${Number(rps).toFixed(1)} req/s), com <b>${errors != null ? `${errors.toFixed(1)}% de erros` : 'taxa de erros indisponível'}</b>${p95 != null ? ` e p95 de <b>${formatMs(p95, 0)}</b>${marginText}` : '; p95 indisponível'}.`);
    } else {
      const reasons = [];
      if (p95 != null && p95 >= p95Limit) reasons.push(`a latência p95 chegou a ${formatMs(p95, 0)} (acima da meta de ${p95Limit} ms)`);
      if (errors != null && errors > errLimit) reasons.push(`a taxa de erros ficou em ${errors.toFixed(1)}% (acima do máximo de ${errLimit}%)`);
      insights.push(`<strong>${run.status === 'falhou' ? 'Falha na execução' : 'Atenção aos limites'}:</strong> o teste terminou com status <b>${esc(run.status)}</b> após ${Number(requests).toLocaleString('pt-BR')} requisições${run.status === 'limites excedidos' && reasons.length ? `; ${reasons.join(' e ')}` : ''}.`);
    }
  } else {
    insights.push(`<strong>Resumo do script:</strong> executou <b>${Number(requests).toLocaleString('pt-BR')} requisições</b> a ${Number(rps).toFixed(1)} req/s${p95 != null ? `, com p95 em ${formatMs(p95, 0)}` : ''} (status: ${esc(run.status)}).`);
  }

  // 2. Onde o tempo foi gasto (Servidor/TTFB vs Rede/TLS vs Transferência)
  const avgOf = (metricKey, seriesKey) => {
    const fromSummary = metricVal(metrics[metricKey], 'avg');
    if (fromSummary != null) return fromSummary;
    const vals = series.map(p => p[seriesKey]).filter(v => v != null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };
  const waiting = avgOf('http_req_waiting', 'waitingAvg');
  const blocked = avgOf('http_req_blocked', 'blockedAvg');
  const connecting = avgOf('http_req_connecting', 'connectingAvg');
  const tls = avgOf('http_req_tls_handshaking', 'tlsAvg');
  const sending = avgOf('http_req_sending', 'sendingAvg');
  const receiving = avgOf('http_req_receiving', 'receivingAvg');

  if ([waiting, blocked, connecting, tls, sending, receiving].every(value => value != null)) {
    const network = blocked + connecting + tls;
    const transfer = sending + receiving;
    const total = waiting + network + transfer;
    if (total > 0) {
      const waitShare = Math.round((waiting / total) * 100);
      const netShare = Math.round((network / total) * 100);
      if (waitShare >= 60) {
        insights.push(`<strong>Onde o tempo foi gasto:</strong> <b>${waitShare}%</b> do tempo medido (${formatMs(waiting)}) foi de espera pela resposta (<em>TTFB</em>); conexão e transferência somaram ${formatMs(network + transfer)}. A espera pode envolver servidor e rede; a métrica não identifica a causa.`);
      } else if (netShare >= 35) {
        insights.push(`<strong>Onde o tempo foi gasto:</strong> espera por conexão, conexão e TLS somaram <b>${netShare}%</b> do tempo medido (${formatMs(network)}); a espera pela resposta foi ${formatMs(waiting)}. Essas métricas não identificam a causa da demora.`);
      } else {
        insights.push(`<strong>Onde o tempo foi gasto:</strong> espera pela resposta (TTFB): ${formatMs(waiting)}; conexão e TLS: ${formatMs(network)}; transferência: ${formatMs(transfer)}. As métricas não identificam a causa da demora.`);
      }
    }
  }

  // 3. Consistência (Mediana vs p95 vs Máximo)
  if (medDur != null && p95 != null) {
    const spikeNote = maxDur != null && maxDur > p95 * 2
      ? `, com um pico pontual de <b>${formatMs(maxDur, 0)}</b>`
      : '';
    if (p95 <= Math.max(medDur * 1.35, medDur + 15)) {
      insights.push(`<strong>Estabilidade das respostas:</strong> comportamento muito consistente — metade das chamadas terminou em <b>${formatMs(medDur, 0)}</b> e 95% ficaram até <b>${formatMs(p95, 0)}</b>${spikeNote}.`);
    } else {
      insights.push(`<strong>Variação das respostas:</strong> metade das chamadas foi rápida (até <b>${formatMs(medDur, 0)}</b>), mas uma parcela subiu até <b>${formatMs(p95, 0)}</b> no p95${maxDur != null ? ` com pico máximo de ${formatMs(maxDur, 0)}` : ''}, indicando oscilação sob carga.`);
    }
  }

  if (!insights.length) return '';
  const cls = ['limites excedidos', 'falhou'].includes(run.status) ? 'warn' : run.status === 'concluído' ? 'ok' : '';
  return `<div class="insights-box ${cls}"><div class="insights-head"><strong>Leitura rápida do resultado</strong><span>Explicação automática dos números</span></div><ul class="insights-list">${insights.map(item => `<li>${item}</li>`).join('')}</ul></div>`;
}

const statusHints = { erro_rede: 'Erro de rede / timeout', '200': '200 OK', '201': '201 Created', '204': '204 No Content', '400': '400 Bad Request', '401': '401 Não autorizado', '403': '403 Proibido', '404': '404 Não encontrado', '422': '422 Inválido', '429': '429 Rate limit', '500': '500 Erro interno', '502': '502 Bad Gateway', '503': '503 Indisponível', '504': '504 Gateway Timeout' };
const stabilityMeta = { 'estável': { label: 'Estável', cls: 'ok' }, 'instável': { label: 'Instável', cls: 'warn' }, 'regressão': { label: 'Regressão', cls: 'bad' }, 'dados insuficientes': { label: 'Dados insuficientes', cls: 'neutral' } };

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
  if (Array.isArray(run.config.stages) && run.config.stages.length) {
    const stages = run.config.stages, total = stages.reduce((sum, stage) => sum + Number(stage.duration), 0);
    let end = 0, index = stages.findIndex(stage => (end += Number(stage.duration)) > elapsedSec);
    const phase = index < 0 ? 'Finalizando resumo do k6...' : `Etapa ${index + 1} de ${stages.length} · alvo ${stages[index].target} VUs`;
    return `<div class="run-progress"><div class="progress-head"><span><strong>${esc(phase)}</strong></span><span class="hint">${elapsedSec}s / ${total}s</span></div><progress class="progress-bar" max="${total}" value="${Math.min(elapsedSec, total)}"></progress></div>`;
  }
  const ramp = Number(run.config.ramp) || 0, duration = Number(run.config.duration) || 0;
  const totalSec = Math.max(1, ramp + duration);
  const phase = elapsedSec < ramp ? 'Rampa de subida' : elapsedSec < totalSec ? 'Patamar de carga' : 'Finalizando resumo do k6...';
  const clamped = Math.min(elapsedSec, totalSec);
  return `<div class="run-progress"><div class="progress-head"><span><strong>${esc(phase)}</strong></span><span class="hint">${elapsedSec}s / ${totalSec}s</span></div><progress class="progress-bar" max="${totalSec}" value="${clamped}"></progress></div>`;
}

function loadDescription(config) {
  if (Array.isArray(config.stages) && config.stages.length) return `${config.stages.length} etapas · ${config.stages.reduce((sum, s) => sum + Number(s.duration), 0)} s · pico ${Math.max(...config.stages.map(s => Number(s.target)))} VUs`;
  return `${config.vus ?? '—'} VUs · ${config.duration ?? '—'} s no patamar · rampa de ${config.ramp ?? '—'} s`;
}

function summary(run, { actions = true, collapsibleCharts = false } = {}) {
  if (run.config?.mode === 'browser') return browserSummary(run, actions);
  const metrics = run.summary?.metrics || {};
  const duration = metrics.http_req_duration;
  const failed = metrics.http_req_failed;
  const threshold = (metric, name) => { const value = metric?.thresholds?.[name]; return typeof value === 'boolean' ? (value ? 'Excedido' : 'Atingido') : value && typeof value.ok === 'boolean' ? (value.ok ? 'Atingido' : 'Excedido') : 'Indisponível'; };

  const requests = metricVal(metrics.http_reqs, 'count') ?? run.metrics.requests ?? 0;
  const rps = metricVal(metrics.http_reqs, 'rate') ?? run.metrics.rps ?? 0;
  const iterations = metricVal(metrics.iterations, 'count') ?? run.metrics.iterations;
  const iterRate = metricVal(metrics.iterations, 'rate') ?? run.metrics.iterRate;
  const p95 = metricVal(duration, 'p(95)') ?? run.metrics.p95;
  const avgDur = metricVal(duration, 'avg');
  const medDur = metricVal(duration, 'med');
  const finalRate = metricVal(failed, 'rate') ?? metricVal(failed, 'value');
  const errors = finalRate != null ? finalRate * 100 : requests && Number.isFinite(run.metrics.errors) ? (run.metrics.errors / requests) * 100 : null;
  const failedCount = metricVal(failed, 'passes') ?? run.metrics.errors ?? 0;
  const rxBytes = metricVal(metrics.data_received, 'count') ?? run.metrics.dataReceived;
  const rxRate = metricVal(metrics.data_received, 'rate') ?? run.metrics.rxRate;
  const txBytes = metricVal(metrics.data_sent, 'count') ?? run.metrics.dataSent;
  const txRate = metricVal(metrics.data_sent, 'rate') ?? run.metrics.txRate;
  const peakRps = Array.isArray(run.series) && run.series.length ? Math.max(...run.series.map(p => p.rps || 0)) : null;

  const badgeClass = statusBadgeClass(run.status);
  const reportActions = actions
    ? `<div class="run-report-actions"><button type="button" class="button subtle" data-repeat-run="${esc(run.id)}">↻ Ajustar e repetir</button>${run.k6Report ? `<a class="button subtle link-btn" href="/api/runs/${esc(run.id)}/k6-report" target="_blank" rel="noopener">Abrir relatório k6 ↗</a><a class="button subtle link-btn" href="/api/runs/${esc(run.id)}/k6-report?download=1" download="k6-relatorio-${esc(run.id)}.html">Baixar HTML do k6</a>` : ''}</div>`
    : '';

  const currentTab = activeRunTab.get(run.id) || 'overview';
  const insightsHtml = run.config.mode === 'script' ? renderPlainLanguageInsights(run, { requests, rps, p95, medDur, errors }) : renderGuidedReport(run);
  const overviewHtml = `${renderOverviewCharts(run)}${renderDiagnostics(run)}`;
  const timingsHtml = renderTimingsTab(run);
  const summaryTabHtml = renderSummaryTab(run);

  const tabbedBody = `<div class="run-tabs" role="tablist" aria-label="Visualizações da execução">
    <button type="button" class="run-tab${currentTab === 'overview' ? ' active' : ''}" role="tab" aria-selected="${currentTab === 'overview' ? 'true' : 'false'}" data-run-id="${esc(run.id)}" data-run-tab="overview">Visão geral</button>
    <button type="button" class="run-tab${currentTab === 'timings' ? ' active' : ''}" role="tab" aria-selected="${currentTab === 'timings' ? 'true' : 'false'}" data-run-id="${esc(run.id)}" data-run-tab="timings">Tempos HTTP</button>
    <button type="button" class="run-tab${currentTab === 'summary' ? ' active' : ''}" role="tab" aria-selected="${currentTab === 'summary' ? 'true' : 'false'}" data-run-id="${esc(run.id)}" data-run-tab="summary">Resumo estatístico</button>
  </div>
  <div class="run-tabpanel" role="tabpanel" data-run-tabpanel="overview"${currentTab === 'overview' ? '' : ' hidden'}>${overviewHtml}</div>
  <div class="run-tabpanel" role="tabpanel" data-run-tabpanel="timings"${currentTab === 'timings' ? '' : ' hidden'}>${timingsHtml}</div>
  <div class="run-tabpanel" role="tabpanel" data-run-tabpanel="summary"${currentTab === 'summary' ? '' : ' hidden'}>${summaryTabHtml}</div>`;

  const visualDetails = collapsibleCharts
    ? `<details class="run-details" data-run-details="${esc(run.id)}"${expandedHistoryIds.has(run.id) ? ' open' : ''}><summary>Leitura rápida, gráficos, tempos HTTP e resumo estatístico</summary><div class="run-details-body">${insightsHtml}${tabbedBody}</div></details>`
    : `${insightsHtml}${tabbedBody}`;

  const iterSub = iterations != null ? `${Number(iterations).toLocaleString('pt-BR')} iter.${iterRate != null ? ` (${Number(iterRate).toFixed(1)}/s)` : ''}` : '—';
  const rpsSub = peakRps != null ? `Pico ${peakRps.toFixed(1)} req/s · ${run.config.vus ?? run.metrics.vus ?? '—'} VUs` : `${run.config.vus ?? run.metrics.vus ?? '—'} VUs`;
  const durSub = avgDur != null ? `Méd ${formatMs(avgDur, 0)}${medDur != null ? ` · Mediana ${formatMs(medDur, 0)}` : ''}` : 'Percentil 95';

  return `<div class="run-top"><div><h2 class="run-title">${formatRunTitle(run)}</h2><div class="run-meta">${run.config.system ? `${esc(run.config.system)} · ` : ''}${esc(run.config.environment)}${run.config.testName ? ` · Teste: ${esc(run.config.testName)}` : ''}${run.config.production ? ' · Produção' : ''} · ${esc(new Date(run.startedAt).toLocaleString('pt-BR'))}</div></div><span class="badge ${badgeClass}">${run.status === 'executando' ? '<span class="live-dot" aria-hidden="true"></span>' : ''}${esc(run.status)}</span></div>${renderProgress(run)}<div class="metrics six"><div class="metric"><span class="metric-label-row">Requisições${helpTip('req_count')}</span><strong>${Number(requests).toLocaleString('pt-BR')}</strong><span class="metric-sub">${esc(iterSub)}</span></div><div class="metric"><span class="metric-label-row">Vazão HTTP${helpTip('rps')}</span><strong>${Number(rps).toFixed(1)} req/s</strong><span class="metric-sub">${esc(rpsSub)}</span></div><div class="metric"><span class="metric-label-row">Latência p95${helpTip('p95')}</span><strong>${p95 == null ? '—' : `${Number(p95).toFixed(0)} ms`}</strong><span class="metric-sub">${esc(durSub)}</span></div><div class="metric"><span class="metric-label-row">Erros HTTP${helpTip('errors')}</span><strong>${errors == null ? '—' : `${Number(errors).toFixed(1)}%`}</strong><span class="metric-sub">${Number(failedCount).toLocaleString('pt-BR')} falha(s)</span></div><div class="metric"><span class="metric-label-row">Dados recebidos${helpTip('data_rx', { align: 'align-right' })}</span><strong>${esc(formatBytes(rxBytes))}</strong><span class="metric-sub">${esc(formatBytesRate(rxRate))}</span></div><div class="metric"><span class="metric-label-row">Dados enviados${helpTip('data_tx', { align: 'align-right' })}</span><strong>${esc(formatBytes(txBytes))}</strong><span class="metric-sub">${esc(formatBytesRate(txRate))}</span></div></div>${visualDetails}<p class="detail-note">${run.config.mode === 'script' ? 'Carga e limites definidos pelo script. O destino informado é declarado e pode não corresponder às requisições.' : `Carga: ${esc(loadDescription(run.config))}${run.status === 'executando' ? ` · VUs atuais: ${esc(run.metrics.vus)}<br>O p95 ao vivo usa as últimas 10 mil amostras e pode diferir do resultado final do k6.` : `<br>Limites: p95 &lt; ${esc(run.config.p95)} ms — ${threshold(duration, `p(95)<${run.config.p95}`)} · erros ≤ ${esc(run.config.errorPct)}% — ${threshold(failed, `rate<=${run.config.errorPct / 100}`)}${!actions && run.k6Report ? ' · Relatório k6 disponível' : ''}`}`}</p>${reportActions}${run.message ? `<p class="error">${esc(run.message)}</p>` : ''}`;
}

function browserSummary(run, actions = true) {
  const cards = browserReport(run);
  const incomplete = run.status !== 'concluído';
  const summary = browserReportSummary(run, cards);
  const results = cards.map(card => {
    const badge = card.rating === 'Bom' ? 'ok' : card.rating === 'Ruim' ? 'bad' : card.rating === 'Precisa melhorar' ? 'warn' : 'neutral';
    const value = card.value == null ? '—' : `${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: card.unit ? 1 : 3 }).format(card.value)}${card.unit ? ` ${card.unit}` : ''}`;
    const nextStep = incomplete ? 'Os dados só podem ser avaliados após uma execução concluída.' : card.value == null && card.key === 'inp' ? (run.config.selector ? 'O navegador não registrou uma interação mensurável neste clique. Verifique o elemento escolhido e tente novamente; o valor ainda pode ficar indisponível.' : 'Nenhum clique foi configurado. Para tentar medir, use “Ajustar e repetir” e informe o seletor CSS de um elemento que possa ser clicado com segurança.') : card.value == null ? 'O navegador não forneceu esta métrica nesta visita. Verifique se o conteúdo apareceu e tente novamente.' : card.rating === 'Bom' ? 'Resultado na faixa boa nesta visita. Para acompanhar a experiência dos usuários, consulte também dados reais.' : card.action;
    const position = card.value == null ? null : Math.min(100, card.value / (card.poor * 1.25) * 100);
    const goodEnd = card.good / (card.poor * 1.25) * 100;
    const scale = position == null ? '' : `<svg class="vital-scale" viewBox="0 0 100 12" preserveAspectRatio="none" aria-hidden="true"><rect class="vital-scale-good" x="0" y="3" width="${goodEnd.toFixed(2)}" height="6"/><rect class="vital-scale-warn" x="${goodEnd.toFixed(2)}" y="3" width="${(80 - goodEnd).toFixed(2)}" height="6"/><rect class="vital-scale-bad" x="80" y="3" width="20" height="6"/><line class="vital-scale-marker" x1="${Math.max(0.6, Math.min(99.4, position)).toFixed(2)}" x2="${Math.max(0.6, Math.min(99.4, position)).toFixed(2)}" y1="0" y2="12" vector-effect="non-scaling-stroke"/></svg><div class="vital-scale-labels" aria-hidden="true"><span>Bom</span><span>Precisa melhorar</span><span>Ruim</span></div>`;
    const explanation = card.value == null ? (incomplete ? 'Aguardando resultado final.' : card.key === 'inp' && !run.config.selector ? 'Sem interação configurada.' : 'Sem dado disponível nesta visita.') : card.rating === 'Bom' ? 'Dentro da faixa boa para esta medição.' : card.rating === 'Ruim' ? 'Acima da faixa recomendada para esta medição.' : 'Este resultado pode melhorar.';
    const seconds = card.key === 'lcp' && card.value != null ? `<span class="vital-secondary">${esc(new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(card.value / 1000))} segundos</span>` : '';
    const target = card.key === 'lcp' ? 'até 2,5 segundos' : card.key === 'inp' ? 'até 200 ms' : 'até 0,1';
    return `<article class="vital-card"><div class="guided-card-head"><h3>${esc(card.label)}</h3><span class="badge ${badge}">${esc(card.rating)}</span></div><div class="vital-value"><strong>${esc(value)}</strong>${seconds}</div><p class="vital-interpretation">${esc(explanation)} <strong>Faixa boa: ${target}.</strong></p>${scale}<p class="vital-next"><strong>${card.rating === 'Bom' ? 'Acompanhe:' : 'Próximo passo:'}</strong> ${esc(nextStep)}</p><details class="vital-details"><summary>Entenda este indicador e as faixas</summary><p>${esc(card.explanation)}</p><p>${esc(card.reference)}</p></details></article>`;
  }).join('');
  return `<div class="run-top"><div><h2 class="run-title">${formatRunTitle(run)}</h2><div class="run-meta">${esc(run.config.environment)}${run.config.production ? ' · Produção' : ''} · ${esc(new Date(run.startedAt).toLocaleString('pt-BR'))}</div></div><span class="badge ${statusBadgeClass(run.status)}">${esc(run.status)}</span></div><section class="vitals-report" aria-label="Relatório de experiência da página"><div class="vitals-heading"><div><span class="eyebrow">RESULTADO DA VISITA</span><h3>Como foi a experiência da página?</h3></div><span class="badge neutral">Teste de laboratório</span></div><div class="vitals-summary"><strong>${esc(summary.title)}</strong><p>${esc(summary.description)}</p></div><p class="vitals-intro">Veja o resultado de cada indicador. A posição na faixa é uma referência para esta visita; valores menores são melhores.</p><div class="vitals-grid">${results}</div><details class="vitals-context"><summary>Sobre este teste e suas limitações</summary><p>O navegador fez uma visita automatizada em Chromium nesta máquina. “Concluído” indica apenas que o teste terminou. Ele não simula carga nem mede diretamente a experiência real dos usuários. Redirecionamentos e recursos podem acessar outros destinos.</p><p>As faixas oficiais consideram o percentil 75 das visitas reais por tipo de dispositivo. O INP aqui é uma estimativa de uma interação, quando disponível; não representa uma visita completa.</p><a href="https://web.dev/articles/vitals?hl=pt-br" target="_blank" rel="noopener noreferrer">Entenda as referências dos Core Web Vitals ↗</a></details></section>${run.message ? `<p class="error">${esc(run.message)}</p>` : ''}${actions ? `<div class="run-report-actions"><button type="button" class="button subtle" data-repeat-run="${esc(run.id)}">↻ Ajustar e repetir</button></div>` : ''}`;
}

function runSignature(run) {
  if (!run) return 'none';
  const m = run.metrics || {};
  const sLen = Array.isArray(run.series) ? run.series.length : 0;
  const lastS = sLen ? run.series[sLen - 1] : null;
  const sc = run.statusCounts ? JSON.stringify(run.statusCounts) : '';
  const ch = run.checks ? JSON.stringify(run.checks) : '';
  return [
    run.id,
    run.status,
    run.endedAt || '',
    m.requests ?? '',
    m.errors ?? '',
    m.rps ?? '',
    m.p95 ?? '',
    m.vus ?? '',
    m.iterations ?? '',
    m.dataReceived ?? '',
    m.dataSent ?? '',
    run.summary ? 'S' : 'N',
    sLen,
    lastS ? `${lastS.t}:${lastS.rps}:${lastS.p95}:${lastS.errorPct}:${lastS.vus}:${lastS.rxRate ?? ''}` : '',
    run.k6Report ? '1' : '0',
    run.message || '',
    sc,
    ch
  ].join('|');
}

function renderExecution({ force = false } = {}) {
  const run = running || selected;
  $('#stop').hidden = !running;
  const sig = runSignature(run);
  if (!force && sig === lastExecSig) return;
  lastExecSig = sig;
  const area = $('#execution-content');
  area.className = run ? 'card run-card' : 'card empty';
  area.innerHTML = run ? summary(run) : 'Nenhuma execução selecionada.';
}

function setNavCount(selector, count) {
  const el = $(selector);
  if (!el) return;
  el.textContent = count;
  el.hidden = count === 0;
}

function updateOverviewDashboard() {
  setNavCount('#nav-count-tests', savedTests.length);
  setNavCount('#nav-count-scripts', scriptFiles.length);
  setNavCount('#nav-count-systems', systems.length);
  setNavCount('#nav-count-history', records.length);

  const sig = [
    records.length,
    records[0]?.id || '',
    records[0]?.status || '',
    records.slice(0, 10).map(r => `${r.id}:${r.status}`).join(','),
    savedTests.map(t => `${t.id}:${t.name}`).join(','),
    systems.length,
    scriptFiles.length
  ].join('|');
  if (sig === lastOverviewSig) return;
  lastOverviewSig = sig;

  $('#kpi-total-runs').textContent = records.length.toLocaleString('pt-BR');
  $('#kpi-last-run-time').textContent = records[0]
    ? `Última: ${new Date(records[0].startedAt).toLocaleString('pt-BR')}`
    : 'Nenhuma execução';

  const stats = overviewStats(records);
  if (!stats.evaluated) {
    $('#kpi-pass-rate').textContent = '—';
    $('#kpi-pass-detail').textContent = `Sem limites avaliados · ${stats.failures} falha(s) de execução`;
  } else {
    const rate = (stats.passed / stats.evaluated) * 100;
    $('#kpi-pass-rate').textContent = `${rate.toFixed(0)}%`;
    $('#kpi-pass-detail').textContent = `${stats.passed} de ${stats.evaluated} dentro dos limites · ${stats.failures} falha(s) de execução`;
  }

  if (stats.p95 == null) {
    $('#kpi-avg-p95').textContent = '—';
    $('#kpi-p95-detail').textContent = 'Sem resultado final de latência';
  } else {
    $('#kpi-avg-p95').textContent = `${stats.p95.toFixed(0)} ms`;
    $('#kpi-p95-detail').textContent = `${stats.latest.config?.testName || stats.latest.config?.system || stats.latest.config?.environment || 'Teste avulso'} · ${new Date(stats.latest.startedAt).toLocaleString('pt-BR')}`;
  }

  const totalAssets = savedTests.length + systems.length + scriptFiles.length;
  $('#kpi-assets').textContent = totalAssets.toLocaleString('pt-BR');
  $('#kpi-assets-detail').textContent = `${savedTests.length} teste(s) · ${systems.length} sistema(s) · ${scriptFiles.length} script(s)`;

  $('#overview-onboarding').hidden = records.length > 0;

  const quickSection = $('#overview-quick-tests-section');
  const quickContainer = $('#overview-quick-tests');
  if (!savedTests.length) {
    quickSection.hidden = true;
    quickContainer.replaceChildren();
    return;
  }
  quickSection.hidden = false;
  quickContainer.innerHTML = savedTests.slice(0, 3).map(item => {
    const st = analyzeStability(records.filter(r => r.config?.testId === item.id));
    const meta = stabilityMeta[st.classification];
    const isScript = item.kind === 'script';
    const methodLabel = isScript ? 'SCRIPT' : String(item.settings.method || 'HTTP').toUpperCase();
    const detail = isScript ? item.settings.scriptName : loadDescription(item.settings);
    return `<article class="card quick-card"><div class="quick-card-head"><h3>${esc(item.name)}</h3><span class="badge ${meta.cls}">${esc(meta.label)}</span></div><div class="quick-card-meta"><span class="method-badge ${methodBadgeClass(methodLabel, isScript)}">${esc(methodLabel)}</span><span>${esc(detail)}</span></div><div class="quick-card-foot"><span class="hint">${st.total ? `${st.total} execução(ões)` : 'Sem execuções'}</span><button type="button" class="button subtle" data-quick-prepare="${esc(item.id)}">Preparar</button></div></article>`;
  }).join('');
  quickContainer.querySelectorAll('[data-quick-prepare]').forEach(btn => {
    btn.addEventListener('click', () => {
      const found = savedTests.find(t => t.id === btn.dataset.quickPrepare);
      if (found) prepareTest(found);
    });
  });
}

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

function renderCompareBar() {
  const bar = $('#history-compare-bar');
  comparePick = comparePick.filter(id => records.some(r => r.id === id));
  if (!comparePick.length) { bar.hidden = true; bar.replaceChildren(); return; }
  bar.hidden = false;
  bar.innerHTML = `<span>${comparePick.length === 1 ? '1 execução selecionada. Selecione mais uma para comparar.' : '2 execuções selecionadas para comparação.'}</span><div class="test-actions">${comparePick.length === 2 ? '<button id="history-go-compare" class="button primary" type="button">Comparar selecionadas</button>' : ''}<button id="history-clear-compare" class="button subtle" type="button">Limpar seleção</button></div>`;
  $('#history-clear-compare').addEventListener('click', () => { comparePick = []; renderHistory(); });
  $('#history-go-compare')?.addEventListener('click', () => {
    updateComparisonOptions(); baseSelect.value = comparePick[0]; currentSelect.value = comparePick[1]; renderComparison(); navigate('compare');
  });
}

function renderHistory() {
  lastHistorySig = records.map(runSignature).join('||');
  const list = $('#history-list');
  const filter = $('#history-test-filter');
  const selectedFilter = filter.value;
  const linked = new Map();
  for (const run of records) if (run.config?.testId && !linked.has(run.config.testId)) linked.set(run.config.testId, run.config.testName || 'Teste salvo');
  const testsSig = [...linked].map(([id, name]) => `${id}:${name}`).join('|');
  if (testsSig !== lastHistoryTestsFilterSig) {
    lastHistoryTestsFilterSig = testsSig;
    filter.innerHTML = '<option value="">Todos os testes</option>' + [...linked].map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`).join('');
    if (linked.has(selectedFilter)) filter.value = selectedFilter;
  }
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
  if (!visible.length) {
    list.innerHTML = `<div class="card empty">${records.length ? 'Nenhuma execução corresponde aos filtros informados.' : 'Nenhuma execução salva ainda.'}</div>`;
    return;
  }
  list.innerHTML = visible.map(run => {
    const picked = comparePick.includes(run.id);
    if (run.config?.mode === 'browser') return `<article class="card history-item"><details class="history-disclosure" data-run-details="${esc(run.id)}"${expandedHistoryIds.has(run.id) ? ' open' : ''}><summary><span class="history-identity"><strong>${formatRunTitle(run)}</strong><span>${esc(run.config.environment)} · ${esc(new Date(run.startedAt).toLocaleString('pt-BR'))}</span></span><span class="badge ${statusBadgeClass(run.status)}">${esc(run.status)}</span><span class="history-expand-label">Core Web Vitals · Detalhes</span></summary><div class="history-expanded">${browserSummary(run, false)}<div class="history-actions"><button type="button" class="button subtle" data-open-run="${esc(run.id)}">Abrir execução</button><button type="button" class="button subtle danger-subtle" data-delete-run="${esc(run.id)}">Excluir</button></div></div></details><div class="history-actions"><button type="button" class="button subtle" data-repeat-run="${esc(run.id)}">↻ Ajustar e repetir</button></div></article>`;
    const metrics = metricsOf(run);
    const p95 = metrics.p95 ?? run.metrics?.p95;
    const errors = metrics.errorPct ?? (run.metrics?.requests && Number.isFinite(run.metrics?.errors) ? run.metrics.errors / run.metrics.requests * 100 : null);
    return `<article class="card history-item"><details class="history-disclosure" data-run-details="${esc(run.id)}"${expandedHistoryIds.has(run.id) ? ' open' : ''}><summary><span class="history-identity"><strong>${formatRunTitle(run)}</strong><span>${esc(run.config?.system || run.config?.environment || 'Teste avulso')} · ${esc(new Date(run.startedAt).toLocaleString('pt-BR'))}</span></span><span class="badge ${statusBadgeClass(run.status)}">${esc(run.status)}</span><span class="history-compact-metric"><small>p95</small><strong>${p95 == null ? '—' : `${Number(p95).toFixed(0)} ms`}</strong></span><span class="history-compact-metric"><small>Erros HTTP</small><strong>${errors == null ? '—' : `${Number(errors).toFixed(1)}%`}</strong></span><span class="history-expand-label">Detalhes</span></summary><div class="history-expanded">${summary(run, { actions: false })}<div class="history-actions"><button type="button" class="button subtle" data-open-run="${esc(run.id)}">Abrir execução</button>${run.k6Report ? `<a class="button subtle link-btn" href="/api/runs/${esc(run.id)}/k6-report" target="_blank" rel="noopener">Relatório k6 ↗</a>` : ''}<button type="button" class="button subtle danger-subtle" data-delete-run="${esc(run.id)}">Excluir</button></div></div></details><div class="history-actions"><button type="button" class="button subtle" data-pick-compare="${esc(run.id)}" aria-pressed="${picked ? 'true' : 'false'}">${picked ? '✓ Selecionada' : 'Comparar'}</button><button type="button" class="button subtle" data-repeat-run="${esc(run.id)}">↻ Ajustar e repetir</button></div></article>`;
  }).join('');

  list.querySelectorAll('[data-run-details]').forEach(details => details.addEventListener('toggle', () => {
    const id = details.dataset.runDetails;
    if (details.open) expandedHistoryIds.add(id);
    else expandedHistoryIds.delete(id);
  }));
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
      expandedHistoryIds.delete(id);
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
    const previous = running;
    running = status.active;
    records = history;
    $('#nav-running-dot').hidden = !running;
    $('#header-live-pill').hidden = !running;
    if (previous && !running) selected = records.find(run => run.id === previous.id) || previous;

    const k6Sig = `${status.k6.available}|${status.k6.version || ''}`;
    if (k6Sig !== lastK6Sig) {
      lastK6Sig = k6Sig;
      $('#k6-status').textContent = status.k6.available ? status.k6.version : 'Instale o k6 e reinicie o painel.';
      const k6Badge = $('#k6-badge');
      k6Badge.textContent = status.k6.available ? 'Disponível' : 'Não encontrado';
      k6Badge.className = `badge ${status.k6.available ? 'ok' : 'bad'}`;
    }

    const latest = running || records[0];
    const latestSig = runSignature(latest);
    if (latestSig !== lastLatestSig) {
      lastLatestSig = latestSig;
      $('#latest').className = latest ? 'card run-card' : 'card empty';
      $('#latest').innerHTML = latest ? summary(latest) : 'Nenhuma execução ainda. Crie seu primeiro teste para começar.';
    }

    updateOverviewDashboard();

    if (current === 'execution') renderExecution({ force: Boolean(previous && !running) });
    if (current === 'history') {
      const hSig = records.map(runSignature).join('||');
      if (hSig !== lastHistorySig) renderHistory();
    }
    if (current === 'compare') updateComparisonOptions();
  } catch (error) {
    lastK6Sig = '';
    $('#k6-status').textContent = `Não foi possível conectar ao servidor: ${error.message}`;
    const k6Badge = $('#k6-badge');
    k6Badge.textContent = 'Indisponível';
    k6Badge.className = 'badge bad';
  }
}

setInterval(() => {
  if (!running) return;
  for (const container of ['#execution-content', '#latest']) {
    const el = $(`${container} .run-progress`);
    if (el) el.outerHTML = renderProgress(running);
  }
}, 1000);

document.querySelector('main').addEventListener('click', event => {
  const tabBtn = event.target.closest('[data-run-tab]');
  if (tabBtn) {
    const runId = tabBtn.dataset.runId;
    const nextTab = tabBtn.dataset.runTab;
    activeRunTab.set(runId, nextTab);
    const card = tabBtn.closest('.run-card');
    if (card) {
      card.querySelectorAll('[data-run-tab]').forEach(btn => {
        const active = btn.dataset.runTab === nextTab;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      card.querySelectorAll('[data-run-tabpanel]').forEach(panel => {
        panel.hidden = panel.dataset.runTabpanel !== nextTab;
      });
    }
    return;
  }
  const button = event.target.closest('[data-repeat-run]');
  if (!button) return;
  const run = (running && running.id === button.dataset.repeatRun ? running : null) || (selected && selected.id === button.dataset.repeatRun ? selected : null) || records.find(r => r.id === button.dataset.repeatRun);
  if (run) repeatRun(run);
});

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
  const routes = system?.routes || [];
  routeSelect.innerHTML = '<option value="">Digitar caminho manualmente</option>' + routes.map(r => `<option value="${esc(r.path)}">${esc(r.name)} (${esc(r.path)})</option>`).join('');
  if (routes.some(r => r.path === form.elements.path.value.trim())) routeSelect.value = form.elements.path.value.trim();
  $('#run-environment-label').hidden = !system;
  $('#run-route-label').hidden = !routes.length;
  $('#run-path-label').hidden = !system;
  $('#selected-base').hidden = !system;
  $('#manual-fields').hidden = Boolean(system);
  form.elements.url.required = !system;
  form.elements.environment.required = !system;
  for (const control of $('#manual-fields').querySelectorAll('input, select')) control.disabled = Boolean(system);
  updateBase();
}

routeSelect.addEventListener('change', () => { if (routeSelect.value) form.elements.path.value = routeSelect.value; invalidatePreview(); });

function updateBase() {
  const env = systems.find(s => s.id === systemSelect.value)?.environments.find(e => e.id === environmentSelect.value);
  $('#selected-base').textContent = env ? `URL base: ${env.url}${env.production ? ' · Ambiente de produção' : ''}` : '';
  updateProduction();
}

systemSelect.addEventListener('change', updateRunEnvironment);
environmentSelect.addEventListener('change', updateBase);

async function loadSystems() {
  try {
    systems = await api('/api/systems');
    const previous = systemSelect.value;
    systemSelect.innerHTML = '<option value="">URL avulsa</option>' + systems.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
    if (systems.some(s => s.id === previous)) systemSelect.value = previous;
    updateRunEnvironment();
    renderSystems();
    updateOverviewDashboard();
  } catch (error) { $('#system-list').innerHTML = `<div class="error" role="alert">${esc(error.message)}</div>`; }
}

function renderSystems() {
  const list = $('#system-list');
  list.innerHTML = systems.length ? systems.map((s, i) => `<article class="card run-card"><div class="system-head"><h2>${esc(s.name)}</h2><div class="system-actions">${s.routes?.length ? `<button type="button" class="button subtle" data-generate-tests="${i}">＋ Gerar testes no catálogo (${s.routes.length})</button>` : ''}<button type="button" class="button subtle" data-edit="${i}">Editar</button><button type="button" class="button subtle danger-subtle" data-delete="${i}">Excluir</button></div></div>${s.environments.map(e => `<div class="system-env"><div><strong>${esc(e.name)}</strong><p>${esc(e.url)}</p></div>${e.production ? '<span class="badge bad">Produção</span>' : ''}</div>`).join('')}${s.routes?.length ? `<div class="route-list"><span class="hint">${s.routes.length} rota(s) importada(s) do QA Agent</span><div class="route-chips">${s.routes.slice(0, 8).map(r => `<span class="route-chip">${esc(r.path)}</span>`).join('')}${s.routes.length > 8 ? `<span class="route-chip">+${s.routes.length - 8}</span>` : ''}</div></div>` : ''}</article>`).join('') : '<div class="card empty">Nenhum sistema cadastrado. Crie um sistema ou importe do QA Agent.</div>';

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
  list.querySelectorAll('[data-delete]').forEach(b => b.addEventListener('click', async () => {
    const s = systems[Number(b.dataset.delete)];
    const ok = await confirmModal({ title: 'Excluir sistema', message: `Excluir o sistema "${s.name}" do QA Pulse? O histórico será preservado.`, confirmText: 'Excluir', danger: true });
    if (!ok) return;
    try { await api('/api/systems/delete', post({ id: s.id })); await loadSystems(); notify('Sistema excluído.'); }
    catch (error) { notify(error.message, true); }
  }));
}

function environmentRow(env = {}) {
  const row = document.createElement('div');
  row.className = 'env-row';
  row.dataset.id = env.id || '';
  row.innerHTML = `<div class="grid"><label>Nome do ambiente<input class="env-name" maxlength="80" required value="${esc(env.name || '')}" placeholder="Ex.: homologação"></label><label>URL base<input class="env-url" type="url" required value="${esc(env.url || '')}" placeholder="https://exemplo.com/api"></label><label class="wide check"><input class="env-production" type="checkbox" ${env.production ? 'checked' : ''}> Ambiente de produção</label></div><div class="actions"><button class="button subtle remove-env" type="button">Remover ambiente</button></div>`;
  row.querySelector('.remove-env').addEventListener('click', () => row.remove());
  return row;
}

function openSystem(system) {
  editing = system?.id || null;
  const f = $('#system-form');
  f.hidden = false;
  f.elements.name.value = system?.name || '';
  $('#system-form-title').textContent = editing ? 'Editar sistema' : 'Novo sistema';
  $('#system-error').textContent = '';
  $('#environment-fields').replaceChildren(...(system?.environments || [{}]).map(environmentRow));
  f.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

$('#new-system').addEventListener('click', () => openSystem());
$('#cancel-system').addEventListener('click', () => { $('#system-form').hidden = true; });
$('#add-environment').addEventListener('click', () => $('#environment-fields').append(environmentRow()));

$('#system-form').addEventListener('submit', async event => {
  event.preventDefault();
  const systemForm = event.currentTarget;
  $('#system-error').textContent = '';
  const environments = [...document.querySelectorAll('#environment-fields .env-row')].map(row => ({ id: row.dataset.id, name: row.querySelector('.env-name').value, url: row.querySelector('.env-url').value, production: row.querySelector('.env-production').checked }));
  try { await api('/api/systems/save', post({ id: editing, name: systemForm.elements.name.value, environments })); systemForm.hidden = true; await loadSystems(); }
  catch (error) { $('#system-error').textContent = error.message; }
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
    try { await api('/api/import/confirm', post({ systems: chosen })); target.replaceChildren(); await loadSystems(); }
    catch (error) { $('#import-error').textContent = error.message; }
  });
}

function resetScriptPreview() { pendingScript = null; $('#script-run-preview').hidden = true; }
scriptForm.addEventListener('input', resetScriptPreview);
scriptForm.addEventListener('change', resetScriptPreview);

async function loadScripts() {
  try {
    scriptFiles = await api('/api/scripts');
    const selectedScript = $('#script-select').value;
    $('#script-select').innerHTML = '<option value="">Selecione um script</option>' + scriptFiles.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
    if (scriptFiles.some(s => s.id === selectedScript)) $('#script-select').value = selectedScript;
    const oldSystem = scriptSystem.value;
    scriptSystem.innerHTML = '<option value="">Destino avulso</option>' + systems.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
    if (systems.some(s => s.id === oldSystem)) scriptSystem.value = oldSystem;
    updateScriptSystem();
    updateOverviewDashboard();
  } catch (error) { $('#script-error').textContent = error.message; }
}

$('#script-import').addEventListener('submit', async event => {
  event.preventDefault();
  const file = event.currentTarget.elements.file.files[0];
  const error = $('#script-import-error');
  error.textContent = '';
  if (!file || !/\.js$/i.test(file.name) || file.size > 131072) { error.textContent = 'Selecione um arquivo .js de até 128 KB.'; return; }
  if (hasUnsavedScript() && !await confirmModal({ title: 'Substituir texto do editor?', message: 'O texto não salvo será perdido.', confirmText: 'Substituir' })) return;
  try {
    const saved = await api('/api/scripts/import', post({ name: file.name, source: await file.text() }));
    event.target.reset();
    await loadScripts();
    $('#script-select').value = saved.id;
    await showScript();
  } catch (e) { error.textContent = e.message; }
});

async function showScript() {
  resetScriptPreview();
  currentScript = null;
  scriptForm.elements.trusted.checked = false;
  $('#script-source').value = '';
  syncScriptHighlight();
  const id = $('#script-select').value;
  if (!id) return;
  try {
    const script = await api(`/api/scripts/${id}`);
    if ($('#script-select').value !== id) return;
    currentScript = script;
    $('#script-source').value = script.source;
    syncScriptHighlight();
    $('#script-name').value = script.name;
  } catch (error) { $('#script-error').textContent = error.message; }
}
function hasUnsavedScript() {
  const source = $('#script-source').value;
  return Boolean(source && (!currentScript || source !== currentScript.source || $('#script-name').value.trim() !== currentScript.name));
}
$('#script-select').addEventListener('change', async () => {
  if (hasUnsavedScript() && !await confirmModal({ title: 'Substituir texto do editor?', message: 'O texto não salvo será perdido.', confirmText: 'Substituir' })) {
    $('#script-select').value = currentScript?.id || '';
    return;
  }
  await showScript();
});

function invalidateScriptReview() {
  scriptForm.elements.trusted.checked = false;
  resetScriptPreview();
}
$('#script-source').addEventListener('input', invalidateScriptReview);
$('#script-name').addEventListener('input', invalidateScriptReview);
$('#new-script').addEventListener('click', async () => {
  if (hasUnsavedScript() && !await confirmModal({ title: 'Criar novo script?', message: 'O texto não salvo será perdido.', confirmText: 'Criar novo' })) return;
  $('#script-select').value = '';
  currentScript = null;
  loadedScriptTest = null;
  updateTestContext('script');
  $('#script-name').value = 'novo-teste.js';
  $('#script-source').value = '';
  syncScriptHighlight();
  invalidateScriptReview();
  $('#script-source').focus();
});
$('#save-script-source').addEventListener('click', async () => {
  $('#script-error').textContent = '';
  try {
    const saved = await api('/api/scripts/import', post({ name: $('#script-name').value.trim(), source: $('#script-source').value }));
    await loadScripts();
    $('#script-select').value = saved.id;
    await showScript();
    notify('Nova versão do script salva. Revise o código antes de executar.');
  } catch (error) { $('#script-error').textContent = error.message; }
});

$('#script-to-visual').addEventListener('click', async () => {
  const error = $('#script-error'); error.textContent = '';
  try {
    const profile = await api('/api/scripts/to-http', post({ source: $('#script-source').value }));
    const variableRows = [...$('#script-vars').querySelectorAll('.header-row')];
    const vars = variableRows.filter(row => row.querySelector('.var-name').value.trim().toUpperCase() === 'PULSE_REQUEST');
    if (vars.length !== 1 || variableRows.length !== 1 || !vars[0].querySelector('.var-value').value) throw new Error('Para converter, informe somente a variável PULSE_REQUEST original com os dados da requisição.');
    let request;
    try { request = JSON.parse(vars[0].querySelector('.var-value').value); } catch { throw new Error('PULSE_REQUEST precisa conter os dados JSON originais da requisição.'); }
    if (!request || Array.isArray(request) || typeof request !== 'object' || Object.keys(request).some(k => !['headers', 'body', 'query'].includes(k)) || !request.headers || Array.isArray(request.headers) || typeof request.headers !== 'object' || (request.body !== null && typeof request.body !== 'string') || (request.query !== undefined && typeof request.query !== 'string')) throw new Error('PULSE_REQUEST possui dados que o formulário não consegue representar.');
    const entries = Object.entries(request.headers), auth = entries.filter(([key]) => key.toLowerCase() === 'authorization');
    if (auth.length > 1 || (auth.length && (typeof auth[0][1] !== 'string' || !auth[0][1].startsWith('Bearer ')))) throw new Error('A autenticação do script não pode ser representada no formulário.');
    const query = request.query || '', params = new URLSearchParams(query);
    if (params.toString() !== query) throw new Error('Os parâmetros da requisição não podem ser convertidos sem alteração.');
    const headers = entries.filter(([key]) => key.toLowerCase() !== 'authorization').map(([name, value]) => ({ name, value }));
    const queryParams = [...params].map(([name, value]) => ({ name, value }));
    const system = systems.find(s => s.id === scriptSystem.value), env = system?.environments.find(e => e.id === scriptEnv.value);
    const target = env ? { url: env.url, environment: env.name, production: env.production } : { url: scriptForm.elements.url.value, environment: scriptForm.elements.environment.value, production: scriptForm.elements.production.checked };
    const data = { ...profile, ...target, token: auth.length ? auth[0][1].slice(7) : '', jsonBody: request.body || '', headers, queryParams };
    const verified = await api('/api/scripts/from-http', post(data));
    const sameHeaders = obj => JSON.stringify(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b)));
    if (sameHeaders(verified.request.headers) !== sameHeaders(request.headers) || verified.request.body !== request.body || (verified.request.query || '') !== query) throw new Error('Os dados da requisição seriam alterados pela conversão.');
    const confirmed = await confirmModal({ title: 'Criar teste visual?', message: 'A configuração visual atual será substituída. O script e seus dados permanecem no editor.', confirmText: 'Criar teste visual' });
    if (!confirmed) return;
    form.reset(); setTokenVisibility(false); $('#query-fields').replaceChildren(); $('#header-fields').replaceChildren();
    systemSelect.value = ''; updateRunEnvironment();
    form.elements.url.value = verified.target.url; form.elements.environment.value = verified.target.environment; form.elements.production.checked = verified.target.production; updateProduction();
    for (const key of ['method', 'p95', 'errorPct', 'expectedStatus', 'expectedBody']) form.elements[key].value = profile[key];
    updateBodyAvailability();
    form.elements.token.value = data.token; form.elements.jsonBody.value = data.jsonBody;
    for (const entry of queryParams) { addQueryRow(entry.name); $('#query-fields .query-row:last-child .query-value').value = entry.value; }
    for (const entry of headers) { addHeaderRow(entry.name); $('#header-fields .header-row:last-child .header-value').value = entry.value; }
    $('#advanced-request').open = Boolean(data.token || data.jsonBody || queryParams.length || headers.length);
    restoreLoadProfile(profile);
    loadedHttpTest = null; updateTestContext('http'); invalidatePreview();
    setCreationMode('visual');
    notify('Teste visual criado a partir do script. Revise a configuração antes de executar.');
  } catch (err) { error.textContent = err.message; }
});

function updateScriptProduction() {
  const env = systems.find(s => s.id === scriptSystem.value)?.environments.find(e => e.id === scriptEnv.value);
  const production = scriptSystem.value ? env?.production : scriptForm.elements.production.checked;
  $('#script-production-warning').hidden = !production;
  scriptForm.elements.productionConfirmation.required = Boolean(production);
}

function updateScriptSystem() {
  const system = systems.find(s => s.id === scriptSystem.value), old = scriptEnv.value;
  scriptEnv.innerHTML = system ? system.environments.map(e => `<option value="${esc(e.id)}">${esc(e.name)}${e.production ? ' · Produção' : ''}</option>`).join('') : '';
  if (system?.environments.some(e => e.id === old)) scriptEnv.value = old;
  $('#script-environment-label').hidden = !system;
  $('#script-base').hidden = !system;
  $('#script-manual').hidden = !!system;
  for (const input of $('#script-manual').querySelectorAll('input')) input.disabled = !!system;
  updateScriptBase();
}

function updateScriptBase() {
  const env = systems.find(s => s.id === scriptSystem.value)?.environments.find(e => e.id === scriptEnv.value);
  $('#script-base').textContent = env ? `URL declarada: ${env.url}${env.production ? ' · Produção' : ''}` : '';
  updateScriptProduction();
}

scriptSystem.addEventListener('change', updateScriptSystem);
scriptEnv.addEventListener('change', updateScriptBase);
scriptForm.elements.production.addEventListener('change', updateScriptProduction);

const addScriptVarRow = (initialName = '') => addKeyValueRow($('#script-vars'), {
  rowClass: '',
  nameLabel: 'Nome da variável',
  nameClass: 'var-name',
  namePlaceholder: 'Ex.: API_TOKEN',
  valueClass: 'var-value',
  maxLen: initialName.toUpperCase() === 'PULSE_REQUEST' ? 131072 : 4096,
  limitMessage: 'O limite é de 20 variáveis.',
  initialName,
  defaultType: 'password',
  valueRequired: false,
  onChange: resetScriptPreview,
  errorTarget: '#script-error'
});

$('#add-script-var').addEventListener('click', () => addScriptVarRow());

scriptForm.addEventListener('submit', event => {
  event.preventDefault(); $('#script-error').textContent = '';
  if (!currentScript || currentScript.id !== $('#script-select').value) { $('#script-error').textContent = 'Selecione e revise um script.'; return; }
  if ($('#script-source').value !== currentScript.source || $('#script-name').value.trim() !== currentScript.name) { $('#script-error').textContent = 'Salve a nova versão do script antes de revisar a execução.'; return; }
  const data = Object.fromEntries(new FormData(scriptForm));
  data.hash = currentScript.hash;
  if (loadedScriptTest) data.testId = loadedScriptTest.id;
  data.trusted = scriptForm.elements.trusted.checked;
  data.production = scriptForm.elements.production.checked;
  data.variables = [...document.querySelectorAll('#script-vars .header-row')].map(row => ({ name: row.querySelector('.var-name').value, value: row.querySelector('.var-value').value }));
  const system = systems.find(s => s.id === data.systemId), env = system?.environments.find(e => e.id === data.environmentId);
  pendingScript = data;
  $('#script-preview-content').innerHTML = `<dl class="preview-list"><div><dt>Script revisado</dt><dd>${esc(currentScript.name)} · SHA-256 ${esc(currentScript.hash)}</dd></div><div><dt>Sistema e ambiente declarado</dt><dd>${system ? `${esc(system.name)} · ` : ''}${esc(env?.name || data.environment)}${(env?.production ?? data.production) ? ' · Produção' : ''}</dd></div><div><dt>URL declarada</dt><dd>${esc(env?.url || data.url)}</dd></div><div><dt>Variáveis</dt><dd>PULSE_BASE_URL${data.variables.map(v => `, ${esc(v.name)}`).join('')} · valores ocultos</dd></div><div><dt>Carga e limites</dt><dd>Definidos pelo script</dd></div></dl>`;
  $('#script-run-preview').hidden = false;
});

$('#script-confirm').addEventListener('click', async () => {
  if (!pendingScript) return;
  const button = $('#script-confirm'); button.disabled = true;
  try {
    running = await api('/api/scripts/run', post(pendingScript));
    selected = running;
    $('#script-vars').replaceChildren();
    scriptForm.elements.trusted.checked = false;
    resetScriptPreview();
    navigate('execution');
    await refresh();
  } catch (error) { $('#script-error').textContent = error.message; resetScriptPreview(); }
  finally { button.disabled = false; }
});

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
    select.innerHTML = '<option value="">Selecione uma execução</option>' + records.filter(r => r.config?.mode !== 'browser').map(r => `<option value="${esc(r.id)}">${esc(comparisonLabel(r))}</option>`).join('');
    if (records.some(r => r.id === old)) select.value = old;
  }
  renderComparison();
}

baseSelect.addEventListener('change', renderComparison);
currentSelect.addEventListener('change', renderComparison);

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
  const config = script ? `Script: ${esc(c.scriptName || 'não registrado')}<br>SHA-256: ${esc(c.scriptHash || 'não registrado')}<br>Destino declarado: ${esc(c.url || 'não registrado')}` : `Método: ${esc(c.method || 'não registrado')}<br>Destino: ${esc(c.url || 'não registrado')}<br>Carga: ${esc(loadDescription(c))}<br>Limites configurados: p95 &lt; ${esc(c.p95 ?? '—')} ms · erros ≤ ${esc(c.errorPct ?? '—')}%`;
  return `<div class="card"><h2>${esc(name)}</h2><p class="detail-note">${esc(comparisonLabel(run))}</p><p class="detail-note">Sistema: ${esc(c.system || 'não registrado')}<br>Ambiente: ${esc(c.environment || 'não registrado')}<br>Produção: ${typeof c.production === 'boolean' ? (c.production ? 'Sim' : 'Não') : 'não registrado'}<br>${config}</p></div>`;
}

function deltaPresentation(delta, betterDirection) {
  if (delta == null) return { cls: 'delta-neutral', arrow: '' };
  if (delta === 0 || !betterDirection) return { cls: 'delta-neutral', arrow: '' };
  const improved = (betterDirection === 'down' && delta < 0) || (betterDirection === 'up' && delta > 0);
  const arrow = delta > 0 ? '▲ ' : '▼ ';
  return { cls: improved ? 'delta-good' : 'delta-bad', arrow };
}

function renderComparison() {
  const result = $('#compare-result'), help = $('#compare-help');
  if (records.length < 2) { help.textContent = 'São necessárias ao menos duas execuções no histórico.'; result.replaceChildren(); return; }
  if (!baseSelect.value || !currentSelect.value) { help.textContent = 'A diferença é calculada como comparação menos referência.'; result.replaceChildren(); return; }
  if (baseSelect.value === currentSelect.value) { help.textContent = 'Selecione duas execuções diferentes.'; result.replaceChildren(); return; }
  const base = records.find(r => r.id === baseSelect.value), currentRun = records.find(r => r.id === currentSelect.value);
  if (!base || !currentRun) { help.textContent = 'Uma das execuções selecionadas não está mais disponível.'; result.replaceChildren(); return; }
  const comparison = compareRuns(base, currentRun);
  help.textContent = 'A diferença é calculada como comparação menos referência; a variação percentual usa a referência como base.';
  const defs = [
    ['p95', 'Latência p95', ' ms', 2, 'down'],
    ['rps', 'Vazão média', ' req/s', 2, 'up'],
    ['requests', 'Requisições', '', 0, null],
    ['errorPct', 'Taxa de erros', '%', 2, 'down'],
    ['duration', 'Duração total observada', ' s', 2, null]
  ];
  const rows = defs.map(([key, label, unit, digits, better]) => {
    const m = comparison.metrics[key], deltaUnit = key === 'errorPct' ? ' p.p.' : unit;
    const show = value => value == null ? 'Indisponível' : `${formatNumber(value, digits)}${unit}`;
    const relative = m.base === 0 && m.current != null ? 'não calculável (referência zero)' : m.percent == null ? 'indisponível' : formatDelta(m.percent, '%');
    const { cls, arrow } = deltaPresentation(m.delta, better);
    return `<tr><th scope="row">${label}</th><td>${show(m.base)}</td><td>${show(m.current)}</td><td><span class="delta-value ${cls}">${arrow}${formatDelta(m.delta, deltaUnit, digits)}</span><br><span class="hint">${relative}</span></td></tr>`;
  }).join('');
  result.innerHTML = `<div class="compare-context">${contextCard(base, 'Referência')}${contextCard(currentRun, 'Comparação')}</div><div class="notice compare-warnings"><strong>Pontos para avaliar</strong><ul>${comparison.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div><div class="card form-card"><h2>Métricas finais</h2><p>Latência, vazão, requisições e erros vêm do resumo final do k6. A duração é o tempo observado entre início e encerramento no painel.</p><div class="compare-table-wrap"><table class="compare-table"><thead><tr><th scope="col">Métrica</th><th scope="col">Referência</th><th scope="col">Comparação</th><th scope="col">Diferença · variação</th></tr></thead><tbody>${rows}</tbody></table></div></div><div class="compare-context compare-thresholds"><div class="card form-card"><h2>Limites · referência</h2>${thresholdList(comparison.thresholds.base)}</div><div class="card form-card"><h2>Limites · comparação</h2>${thresholdList(comparison.thresholds.current)}</div></div>`;
}

function updateTestContext(kind) {
  const item = kind === 'http' ? loadedHttpTest : loadedScriptTest;
  const context = kind === 'http' ? $('#http-test-context') : $('#script-test-context');
  const button = kind === 'http' ? $('#save-http-test') : $('#save-script-test');
  context.hidden = !item;
  context.textContent = item ? `Preparando teste salvo: ${item.name}. Alterações feitas aqui valem para esta execução; salve para atualizar o catálogo.` : '';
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
    ...($('#load-mode').value === 'stages' ? { stages: readStages() } : {}),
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
  if (kind === 'http' && !separateCurrentQuery()) return;
  if (kind === 'script' && (!currentScript || hasUnsavedScript())) {
    $('#script-error').textContent = 'Salve a versão atual do script antes de salvar o teste no catálogo.';
    return;
  }
  const item = kind === 'http' ? loadedHttpTest : loadedScriptTest;
  const formElement = kind === 'http' ? form : scriptForm;
  const name = await promptModal({ title: item ? 'Atualizar teste no catálogo' : 'Salvar teste no catálogo', message: 'Apenas a configuração e os nomes das chaves são salvos. Valores sensíveis não são gravados.', inputLabel: 'Nome do teste', initialValue: item?.name || '', confirmText: 'Salvar' });
  if (name === null) return;
  const error = kind === 'http' ? $('#form-error') : $('#script-error');
  error.textContent = '';
  try {
    const saved = await api('/api/tests/save', post({ id: item?.id, name, kind, settings: testSettings(formElement, kind) }));
    if (kind === 'http') loadedHttpTest = saved; else loadedScriptTest = saved;
    updateTestContext(kind);
    error.textContent = '';
    contextMessage(kind, 'Teste salvo no catálogo.');
    await loadTests();
    notify('Teste salvo no catálogo.');
  } catch (err) { error.textContent = err.message; }
}

function contextMessage(kind, message) {
  const context = kind === 'http' ? $('#http-test-context') : $('#script-test-context');
  context.hidden = false;
  context.textContent = `${message} ${context.textContent}`;
}

$('#detach-http-test').addEventListener('click', () => { loadedHttpTest = null; invalidatePreview(); updateTestContext('http'); });
$('#detach-script-test').addEventListener('click', () => { loadedScriptTest = null; resetScriptPreview(); updateTestContext('script'); });
$('#save-http-test').addEventListener('click', () => saveTest('http'));
$('#save-script-test').addEventListener('click', () => saveTest('script'));

async function loadTests() {
  try {
    savedTests = await api('/api/tests');
    renderTests();
    updateOverviewDashboard();
  } catch (error) { $('#test-list').innerHTML = `<div class="error" role="alert">${esc(error.message)}</div>`; }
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
    const isScript = item.kind === 'script';
    const methodLabel = isScript ? 'SCRIPT' : String(item.settings.method || 'HTTP').toUpperCase();
    return `<article class="card run-card"><div class="system-head"><div><div class="diag-chips"><span class="method-badge ${methodBadgeClass(methodLabel, isScript)}">${esc(methodLabel)}</span><h2>${esc(item.name)}</h2><span class="badge ${meta.cls}">${esc(meta.label)}</span></div><p class="run-meta">${isScript ? `Script k6 · ${esc(item.settings.scriptName)}` : esc(loadDescription(item.settings))}</p><p class="run-meta">${item.settings.systemId ? `Sistema e ambiente cadastrados${item.settings.path ? ` · ${esc(item.settings.path)}` : ''}` : `${esc(item.settings.environment)} · ${esc(item.settings.url)}`}</p>${keysInfo ? `<p class="run-meta">${esc(keysInfo)}</p>` : ''}<p class="run-meta">${esc(stats)}</p></div><div class="test-actions"><button type="button" class="button primary" data-prepare="${index}">Preparar</button>${st.total ? `<button type="button" class="button subtle" data-test-trend="${index}">Ver tendência</button>` : ''}<button type="button" class="button subtle" data-test-edit="${index}">Editar</button><button type="button" class="button subtle" data-test-copy="${index}">Duplicar</button><button type="button" class="button subtle danger-subtle" data-test-delete="${index}">Excluir</button></div></div></article>`;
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
    try { await api('/api/tests/save', post({ name, kind: item.kind, settings: item.settings })); await loadTests(); notify('Cópia criada no catálogo.'); }
    catch (error) { notify(error.message, true); }
  }));
  list.querySelectorAll('[data-test-delete]').forEach(button => button.addEventListener('click', async () => {
    const item = savedTests[Number(button.dataset.testDelete)];
    const ok = await confirmModal({ title: 'Excluir teste salvo', message: `Excluir o teste "${item.name}" do catálogo? O histórico será preservado.`, confirmText: 'Excluir', danger: true });
    if (!ok) return;
    try {
      await api('/api/tests/delete', post({ id: item.id }));
      if (loadedHttpTest?.id === item.id) { loadedHttpTest = null; updateTestContext('http'); }
      if (loadedScriptTest?.id === item.id) { loadedScriptTest = null; updateTestContext('script'); }
      await loadTests();
      notify('Teste removido do catálogo.');
    } catch (error) { notify(error.message, true); }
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
  if (reminders.length) { $('#advanced-request').open = true; contextMessage('http', `Preencha novamente: ${reminders.join(', ')}.`); }
}

async function prepareTest(item) {
  await loadSystems();
  const config = item.settings;
  if (config.systemId && !systems.find(s => s.id === config.systemId)?.environments.some(e => e.id === config.environmentId)) { notify('O sistema ou ambiente salvo não está disponível. Atualize o cadastro antes de preparar o teste.', true); return; }
  if (item.kind === 'http') {
    form.reset(); $('#advanced-request').open = false; setTokenVisibility(false); $('#query-fields').replaceChildren(); $('#header-fields').replaceChildren(); invalidatePreview();
    systemSelect.value = config.systemId || ''; updateRunEnvironment();
    if (config.systemId) { environmentSelect.value = config.environmentId; updateBase(); form.elements.path.value = config.path || ''; updateRunEnvironment(); }
    else { form.elements.url.value = config.url; form.elements.environment.value = config.environment; form.elements.production.checked = config.production; updateProduction(); }
    for (const key of ['method', 'vus', 'duration', 'ramp', 'p95', 'errorPct']) form.elements[key].value = config[key];
    form.elements.expectedStatus.value = config.expectedStatus ?? '';
    form.elements.expectedBody.value = config.expectedBody ?? '';
    updateBodyAvailability(); restoreLoadProfile(config); syncPresetButtons(); loadedHttpTest = item; updateTestContext('http');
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
  if (run.config?.mode === 'browser') {
    browserForm.reset();
    for (const name of Object.keys(browserFieldErrors)) clearBrowserError(name);
    for (const key of ['url', 'environment', 'selector']) browserForm.elements[key].value = run.config[key] || '';
    if (run.config.hasQuery) browserForm.dataset.requiresQuery = run.config.url; else delete browserForm.dataset.requiresQuery;
    browserForm.elements.production.checked = Boolean(run.config.production);
    $('#browser-production-warning').hidden = !run.config.production;
    $('#browser-preview').hidden = true; pendingBrowser = null; $('#browser-error').textContent = '';
    navigate('new'); setCreationMode('browser');
    notify(run.config.hasQuery ? 'Informe novamente os parâmetros na URL: eles não foram salvos no histórico.' : 'Teste de página carregado para revisão.'); return;
  }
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
  form.reset(); $('#advanced-request').open = false; setTokenVisibility(false); $('#query-fields').replaceChildren(); $('#header-fields').replaceChildren(); invalidatePreview();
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
  for (const key of ['method', 'vus', 'duration', 'ramp', 'p95', 'errorPct']) if (c[key] != null) form.elements[key].value = c[key];
  form.elements.expectedStatus.value = c.expectedStatus ?? '';
  form.elements.expectedBody.value = c.expectedBody ?? '';
  updateBodyAvailability(); restoreLoadProfile(c); syncPresetButtons();
  loadedHttpTest = linked; updateTestContext('http');
  if (linked?.settings) applyRememberedHttpKeys(linked.settings);
  navigate('new');
  notify('Configuração carregada para ajuste e nova execução.');
}

// Initialization
updateThemeButton();
restoreLoadProfile({});
hydrateOverviewHelp();
updateBodyAvailability();
syncPresetButtons();
const initialView = viewFromHash();
if (initialView !== 'overview') navigate(initialView, { updateHash: false });
Promise.all([loadSystems(), loadTests(), loadScripts()]).then(() => updateOverviewDashboard());
refresh();
setInterval(refresh, 2000);

document.addEventListener('click', event => {
  const helpBtn = event.target.closest('.help-btn');
  if (helpBtn) {
    event.preventDefault();
    event.stopPropagation();
    const wrap = helpBtn.closest('.help-wrap');
    const wasOpen = wrap?.classList.contains('open');
    document.querySelectorAll('.help-wrap.open').forEach(el => el.classList.remove('open'));
    if (wrap && !wasOpen) {
      wrap.classList.add('open');
      helpBtn.focus();
    }
    return;
  }
  if (!event.target.closest('.help-popover')) {
    document.querySelectorAll('.help-wrap.open').forEach(el => el.classList.remove('open'));
  }
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    document.querySelectorAll('.help-wrap.open').forEach(el => el.classList.remove('open'));
    if (document.activeElement?.classList?.contains('help-btn')) {
      document.activeElement.blur();
    }
  }
});
