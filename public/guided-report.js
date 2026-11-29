const finite = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const metric = (data, name, key) => finite(data?.[name]?.[key]) ?? finite(data?.[name]?.values?.[key]);
const configNumber = value => value == null || value === '' ? null : Number.isFinite(Number(value)) ? Number(value) : null;
const number = (value, digits = 1) => new Intl.NumberFormat('pt-BR', { maximumFractionDigits: digits }).format(value);

// This report is deliberately restricted to the visual HTTP mode and final k6 data.
export function guidedReport(run) {
  if (!run || run.config?.mode === 'script') return null;
  const config = run.config || {};
  const metrics = run.summary?.metrics;
  const finished = ['concluído', 'limites excedidos'].includes(run.status);
  const reliable = finished && Boolean(metrics);
  const requests = metric(metrics, 'http_reqs', 'count');
  const p95 = metric(metrics, 'http_req_duration', 'p(95)');
  const rate = metric(metrics, 'http_req_failed', 'rate') ?? metric(metrics, 'http_req_failed', 'value');
  const errors = rate == null ? null : rate * 100;
  const p95Limit = configNumber(config.p95);
  const errorLimit = configNumber(config.errorPct);
  const cards = [];
  const limitations = [];
  if (!finished) limitations.push(run.status === 'executando' ? 'Execução em andamento: aguarde o resumo final para avaliar as metas.' : 'Execução incompleta ou interrompida: os resultados não permitem uma conclusão final.');
  if (finished && !metrics) limitations.push('O resumo final do k6 não está disponível; não é possível avaliar as metas.');
  if (requests === 0) limitations.push('Nenhuma requisição foi registrada no resumo final.');
  else if (requests != null && requests < 100) limitations.push(`A amostra tem ${number(requests, 0)} requisição(ões). Menos de 100 é um alerta indicativo: repita o teste para ter mais confiança, conforme o cenário.`);
  if (requests == null && reliable) limitations.push('A quantidade de requisições não está disponível para avaliar a amostra.');
  const usable = reliable && requests != null && requests > 0;

  const latencyState = !usable || p95 == null || p95Limit == null ? 'indisponível' : p95 < p95Limit ? 'dentro da meta' : 'acima da meta';
  cards.push({ title: 'Latência p95', state: latencyState,
    result: p95 == null ? 'Resultado final indisponível.' : `${number(p95)} ms${p95Limit == null ? ' · meta não informada' : ` · meta: menos de ${number(p95Limit)} ms`}`,
    explanation: 'O p95 é o tempo em que até 95% das requisições terminaram; não representa o carregamento visual de uma página.',
    action: latencyState === 'acima da meta' ? 'Compare com uma execução de carga e destino semelhantes. Investigue a espera pela resposta e as dependências da aplicação.' : latencyState === 'dentro da meta' ? 'Mantenha a meta alinhada ao objetivo do sistema e acompanhe testes comparáveis.' : 'Confira o resumo final e a meta configurada antes de avaliar a latência.' });

  const errorState = !usable || errors == null || errorLimit == null ? 'indisponível' : errors <= errorLimit ? 'dentro da meta' : 'acima da meta';
  const status = run.statusCounts || {};
  const hints = [];
  if (status['401'] > 0 || status['403'] > 0) hints.push('Confira autenticação e permissões para respostas 401 ou 403.');
  if (status['404'] > 0) hints.push('Confira o endereço e a rota das respostas 404.');
  if (status['429'] > 0) hints.push('Verifique limites de requisições e a carga aplicada para respostas 429.');
  if (Object.entries(status).some(([code, count]) => Number(code) >= 500 && count > 0)) hints.push('Investigue os registros da aplicação e de suas dependências para respostas 5xx.');
  if (status.erro_rede > 0) hints.push('Verifique conectividade, DNS e tempo limite para erros de rede.');
  cards.push({ title: 'Erros HTTP', state: errorState,
    result: errors == null ? 'Taxa final indisponível.' : `${number(errors, 2)}%${errorLimit == null ? ' · meta não informada' : ` · meta: até ${number(errorLimit, 2)}%`}`,
    explanation: 'A taxa segue a definição de falha HTTP configurada no k6; verificações de conteúdo são avaliadas separadamente.',
    action: hints.length ? hints.join(' ') : errorState === 'acima da meta' ? 'Confira a distribuição de respostas e os registros do destino para investigar as falhas.' : errorState === 'dentro da meta' ? 'Acompanhe os códigos de resposta e as verificações de conteúdo.' : 'Confira o resumo final e a meta configurada antes de avaliar os erros.' });

  const checks = Object.entries(run.checks || {});
  const checkFailures = checks.reduce((sum, [, value]) => sum + (finite(value?.fails) ?? 0), 0);
  const checkCount = checks.reduce((sum, [, value]) => sum + (finite(value?.fails) ?? 0) + (finite(value?.passes) ?? 0), 0);
  const expectedChecks = config.expectedStatus != null || Boolean(config.expectedBody);
  const checksComplete = (!config.expectedStatus || (run.checks?.['status HTTP esperado']?.passes ?? 0) + (run.checks?.['status HTTP esperado']?.fails ?? 0) > 0)
    && (!config.expectedBody || (run.checks?.['corpo contém trecho esperado']?.passes ?? 0) + (run.checks?.['corpo contém trecho esperado']?.fails ?? 0) > 0);
  cards.push({ title: 'Verificações', state: !reliable || !checkCount ? 'indisponível' : checkFailures ? 'atenção' : !checksComplete ? 'indisponível' : 'sem falhas',
    result: checkCount ? `${number(checkFailures, 0)} falha(s) em ${number(checkCount, 0)} verificações.${checksComplete ? '' : ' Há verificações configuradas sem resultado.'}` : expectedChecks ? 'Nenhum resultado de verificação disponível.' : 'Nenhuma verificação configurada ou registrada.',
    explanation: 'As verificações avaliam o status ou o conteúdo esperado; não alteram automaticamente o resultado dos limites de performance.',
    action: checkFailures ? 'Confira as verificações com falha e compare as respostas com o status ou trecho esperado.' : checkCount ? 'Confira se as verificações cobrem o comportamento necessário.' : 'Se necessário, configure o status esperado ou um trecho do corpo antes de repetir.' });

  const rps = metric(metrics, 'http_reqs', 'rate');
  cards.push({ title: 'Vazão', state: 'informativo', result: rps == null ? 'Vazão média final indisponível.' : `${number(rps)} requisições por segundo, em média.`,
    explanation: 'A vazão depende da carga, do cenário e do tempo de resposta; não há uma meta universal.',
    action: 'Compare com a capacidade desejada e com execuções de configuração semelhante.' });
  const waiting = metric(metrics, 'http_req_waiting', 'avg');
  if (waiting != null) cards.push({ title: 'Espera pela resposta', state: 'informativo', result: `Média de ${number(waiting)} ms até o primeiro byte.`,
    explanation: 'A espera pode envolver a aplicação, suas dependências e a rede; ela não identifica a causa isoladamente.',
    action: 'Compare os tempos HTTP com uma execução semelhante e investigue aplicação, dependências e rede quando a espera estiver elevada.' });

  let verdict = 'Dados insuficientes';
  if (usable && (latencyState === 'acima da meta' || errorState === 'acima da meta' || checkFailures > 0)) verdict = 'Precisa de atenção';
  else if (usable && latencyState === 'dentro da meta' && errorState === 'dentro da meta' && (!expectedChecks || checksComplete)) verdict = 'Metas avaliadas atendidas';
  if (run.status === 'limites excedidos' && usable) verdict = 'Precisa de atenção';
  return { verdict, cards, limitations };
}
