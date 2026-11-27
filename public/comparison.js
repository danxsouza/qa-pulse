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
    warnings.push('Cabeçalhos, autenticação e corpo não são registrados no histórico e podem ser diferentes.');
  }
  if (![base.status, current.status].every(status => status === 'concluído' || status === 'limites excedidos')) warnings.push('Há execução interrompida, com falha ou incompleta; seus resultados podem não ser comparáveis.');
  if (!base.summary?.metrics || !current.summary?.metrics) warnings.push('O resumo final do k6 está ausente em pelo menos uma execução.');
  const left = metricsOf(base), right = metricsOf(current), result = {};
  for (const name of Object.keys(left)) result[name] = { base: left[name], current: right[name], delta: difference(left[name], right[name]), percent: percent(left[name], right[name]) };
  return { metrics: result, warnings, thresholds: { base: thresholdsOf(base), current: thresholdsOf(current) } };
}
