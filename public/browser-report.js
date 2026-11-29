const definitions = [
  { key: 'lcp', label: 'Carregamento do conteúdo principal (LCP)', good: 2500, poor: 4000, unit: 'ms', explanation: 'Quanto tempo levou para o maior elemento de conteúdo visível aparecer, como uma imagem ou um bloco de texto. Quanto menor, melhor.', reference: 'Bom: até 2,5 segundos · Precisa melhorar: acima de 2,5 até 4 segundos · Ruim: acima de 4 segundos.', action: 'Verifique se imagens estão grandes, se arquivos atrasam a exibição da página e se a resposta inicial do servidor está lenta.' },
  { key: 'inp', label: 'Resposta ao clique (INP estimado)', good: 200, poor: 500, unit: 'ms', explanation: 'Tempo estimado entre o clique escolhido e a próxima atualização visual. Quanto menor, mais rápida tende a parecer a resposta. Este teste observa apenas uma interação; 1.000 ms correspondem a 1 segundo.', reference: 'Bom: até 200 ms · Precisa melhorar: acima de 200 até 500 ms · Ruim: acima de 500 ms.', action: 'Investigue se o clique dispara processamento demorado em JavaScript ou uma atualização visual pesada.' },
  { key: 'cls', label: 'Estabilidade visual (CLS)', good: 0.1, poor: 0.25, unit: '', explanation: 'Indica o quanto os elementos visíveis mudaram de posição inesperadamente. Por exemplo, um botão que se desloca quando uma imagem carrega. Quanto mais próximo de zero, melhor.', reference: 'Bom: até 0,1 · Precisa melhorar: acima de 0,1 até 0,25 · Ruim: acima de 0,25. O CLS é uma pontuação, não um tempo.', action: 'Reserve espaço para imagens e outros conteúdos antes de carregarem e verifique elementos inseridos acima do conteúdo visível.' }
];
export function browserReport(run) {
  if (run?.config?.mode !== 'browser') return null;
  const final = run.status === 'concluído';
  return definitions.map(def => {
    const raw = run.browserVitals?.[def.key];
    const value = final && typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : null;
    return { ...def, value, rating: value == null ? 'Não medido' : value <= def.good ? 'Bom' : value <= def.poor ? 'Precisa melhorar' : 'Ruim' };
  });
}

export function browserReportSummary(run, cards = browserReport(run)) {
  if (!cards) return null;
  if (run.status === 'executando') return { title: 'Teste em andamento', description: 'Aguarde o navegador terminar a visita para ver os resultados.' };
  if (run.status !== 'concluído') return { title: 'Não foi possível concluir a avaliação', description: 'Os indicadores não foram classificados porque a execução não terminou normalmente.' };
  const measured = cards.filter(card => card.value != null);
  const attention = measured.filter(card => card.rating !== 'Bom');
  const missing = cards.filter(card => card.value == null);
  if (!measured.length) return { title: 'Sem métricas disponíveis', description: 'O teste terminou, mas o navegador não forneceu indicadores para esta visita.' };
  const description = `${measured.length} de ${cards.length} indicadores medidos${attention.length ? ` · ${attention.length} ${attention.length === 1 ? 'precisa' : 'precisam'} de atenção` : ' · todos os medidos estão na faixa boa'}${missing.length ? ` · ${missing.length} não ${missing.length === 1 ? 'medido' : 'medidos'}` : ''}.`;
  return { title: attention.length ? 'Há indicadores para investigar' : missing.length ? 'Resultados bons, avaliação incompleta' : 'Indicadores medidos na faixa boa', description };
}
