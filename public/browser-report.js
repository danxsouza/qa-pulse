const definitions = [
  { key: 'lcp', label: 'LCP · Conteúdo principal', good: 2500, poor: 4000, unit: 'ms', action: 'Investigue o tempo de resposta, imagens grandes, recursos que bloqueiam a renderização e carregamento do conteúdo principal.' },
  { key: 'inp', label: 'INP estimado · Uma interação', good: 200, poor: 500, unit: 'ms', action: 'Investigue tarefas longas de JavaScript, processamento da interação e renderização no navegador.' },
  { key: 'cls', label: 'CLS · Estabilidade visual', good: 0.1, poor: 0.25, unit: '', action: 'Reserve espaço para imagens e conteúdo carregado depois e revise alterações inesperadas de layout.' }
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
