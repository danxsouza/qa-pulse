// As métricas finais vêm do resumo k6; amostras parciais não substituem valores ausentes.
const finite = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const valueOf = (metric, key) => finite(metric?.[key]) ?? finite(metric?.values?.[key]);
const difference = (base, current) => base == null || current == null ? null : current - base;
const percent = (base, current) => base == null || current == null || base === 0 ? null : ((current - base) / Math.abs(base)) * 100;
export function metricsOf(run) {
  const metrics = run?.summary?.metrics || {};
  const rate = valueOf(metrics.http_req_failed, 'rate');
  const start = Date.parse(run?.startedAt), end = Date.parse(run?.endedAt);
  return {
    p95: valueOf(metrics.http_req_duration, 'p(95)'),
    rps: valueOf(metrics.http_reqs, 'rate'),
    requests: valueOf(metrics.http_reqs, 'count'),
    errorPct: rate == null ? null : rate * 100,
    duration: Number.isFinite(start) && Number.isFinite(end) && end >= start ? (end - start) / 1000 : null
  };
}
export function thresholdsOf(run) {
  if (!run?.summary?.metrics) return null;
  const result = [];
  for (const [metric, data] of Object.entries(run.summary.metrics)) {
    for (const [name, state] of Object.entries(data?.thresholds || {})) {
      const ok = typeof state === 'boolean' ? !state : typeof state?.ok === 'boolean' ? state.ok : null;
      result.push({ metric, name, ok });
    }
  }
  return result.sort((a, b) => `${a.metric}:${a.name}`.localeCompare(`${b.metric}:${b.name}`));
}
export function overviewStats(runs = []) {
  const evaluated = runs.filter(run => {
    if (!['concluído', 'limites excedidos'].includes(run.status)) return false;
    const thresholds = thresholdsOf(run);
    return thresholds?.length && thresholds.every(item => item.ok != null);
  });
  const passed = evaluated.filter(run => thresholdsOf(run).every(item => item.ok)).length;
  const failures = runs.filter(run => run.status === 'falhou').length;
  const latest = runs.find(run => ['concluído', 'limites excedidos'].includes(run.status) && metricsOf(run).p95 != null) ?? null;
  return { evaluated: evaluated.length, passed, failures, latest, p95: latest ? metricsOf(latest).p95 : null };
}
export function compareRuns(base, current) {
  if (!base || !current || !base.id || !current.id || base.id === current.id) throw new Error('Selecione duas execuções diferentes.');
  const a = base.config || {}, b = current.config || {};
  const warnings = [];
  const compare = (key, label) => {
    const left = a[key], right = b[key];
    if (left == null || right == null || left === '' || right === '') warnings.push(`${label}: informação ausente em pelo menos uma execução.`);
    else if (left !== right) warnings.push(`${label}: os valores são diferentes.`);
  };
  compare('system', 'Sistema'); compare('environment', 'Ambiente'); compare('url', 'Destino'); compare('production', 'Classificação de produção');
  const scriptA = a.mode === 'script', scriptB = b.mode === 'script';
  if (scriptA !== scriptB) warnings.push('Tipo de teste: uma execução usa script k6 e a outra usa o formulário HTTP.');
  else if (scriptA) {
    compare('scriptHash', 'Código do script (SHA-256)');
    warnings.push('Em scripts, o destino é declarado e o código pode usar outros destinos; variáveis e opções efetivas não são registradas integralmente.');
  } else {
    compare('method', 'Método HTTP'); compare('vus', 'Usuários virtuais'); compare('duration', 'Duração do patamar'); compare('ramp', 'Rampa'); compare('p95', 'Limite de latência'); compare('errorPct', 'Limite de erros');
    const profile = c => Array.isArray(c.stages) ? c.stages : [...(Number(c.ramp) ? [{ duration: Number(c.ramp), target: Number(c.vus) }] : []), { duration: Number(c.duration), target: Number(c.vus) }];
    if (JSON.stringify(profile(a)) !== JSON.stringify(profile(b))) warnings.push('Perfil de carga: as etapas são diferentes.');
    warnings.push('Cabeçalhos, autenticação e corpo não são registrados no histórico e podem ser diferentes.');
  }
  if (![base.status, current.status].every(status => status === 'concluído' || status === 'limites excedidos')) warnings.push('Há execução interrompida, com falha ou incompleta; seus resultados podem não ser comparáveis.');
  if (!base.summary?.metrics || !current.summary?.metrics) warnings.push('O resumo final do k6 está ausente em pelo menos uma execução.');
  const left = metricsOf(base), right = metricsOf(current), result = {};
  for (const name of Object.keys(left)) result[name] = { base: left[name], current: right[name], delta: difference(left[name], right[name]), percent: percent(left[name], right[name]) };
  return { metrics: result, warnings, thresholds: { base: thresholdsOf(base), current: thresholdsOf(current) } };
}
export function analyzeStability(runs = []) {
  const list = Array.isArray(runs) ? runs : [];
  const total = list.length;
  const passed = list.filter(r => r?.status === 'concluído').length;
  const exceeded = list.filter(r => r?.status === 'limites excedidos').length;
  const failed = list.filter(r => r?.status === 'falhou' || r?.status === 'interrompido').length;
  const recentWindow = [...list].sort((a, b) => Date.parse(a?.startedAt || 0) - Date.parse(b?.startedAt || 0)).slice(-10);
  const points = recentWindow
    .filter(r => r?.status === 'concluído' || r?.status === 'limites excedidos')
    .map(r => {
      const m = metricsOf(r);
      const reqs = r?.metrics?.requests;
      return {
        id: r.id,
        startedAt: r.startedAt,
        status: r.status,
        p95: m.p95 ?? finite(r?.metrics?.p95),
        rps: m.rps ?? finite(r?.metrics?.rps),
        errorPct: m.errorPct ?? (reqs ? (r.metrics.errors / reqs) * 100 : null)
      };
    });
  const withP95 = points.filter(p => p.p95 != null);
  const latest = withP95[withP95.length - 1] ?? null;
  const previous = withP95.length >= 2 ? withP95[withP95.length - 2] : null;
  const p95DeltaPct = percent(previous?.p95 ?? null, latest?.p95 ?? null);
  let classification = 'dados insuficientes';
  if (withP95.length >= 2) {
    if (latest.status === 'limites excedidos' || (previous.p95 > 0 && ((latest.p95 - previous.p95) / previous.p95) > 0.2) || ((latest.errorPct ?? 0) - (previous.errorPct ?? 0) > 1)) {
      classification = 'regressão';
    } else if (recentWindow.some(r => r?.status === 'concluído') && recentWindow.some(r => r?.status === 'limites excedidos' || r?.status === 'falhou')) {
      classification = 'instável';
    } else {
      classification = 'estável';
    }
  }
  return { total, passed, exceeded, failed, classification, p95DeltaPct, points };
}
