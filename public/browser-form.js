import { isProductionConfirmed } from './production-confirmation.js';

// A URL sem protocolo recebe HTTPS; protocolos explícitos continuam sujeitos à validação.
export function normalizePageUrl(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return '';
  return /^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`;
}

export function validatePageForm(input) {
  const url = normalizePageUrl(input.url);
  const environment = typeof input.environment === 'string' ? input.environment.trim() : '';
  const selector = typeof input.selector === 'string' ? input.selector.trim() : '';
  const errors = {};
  if (!url) errors.url = 'Informe o endereço da página, por exemplo: https://exemplo.com.';
  else {
    try {
      const parsed = new URL(url);
      if (!['http:', 'https:'].includes(parsed.protocol)) errors.url = 'Use um endereço que comece com http:// ou https://.';
      else if (parsed.username || parsed.password || parsed.search || parsed.hash) errors.url = 'A URL não pode conter credenciais, parâmetros de consulta ou fragmentos.';
    } catch { errors.url = 'Informe um endereço válido, por exemplo: https://exemplo.com.'; }
  }
  if (!environment) errors.environment = 'Informe o ambiente, por exemplo: homologação ou produção.';
  else if (environment.length > 80) errors.environment = 'O ambiente deve ter no máximo 80 caracteres.';
  if (selector.length > 300 || /[\x00-\x1f\x7f]/.test(selector)) errors.selector = 'Informe um seletor válido com até 300 caracteres, sem quebras de linha.';
  if (input.production && !isProductionConfirmed(input.productionConfirmation)) errors.productionConfirmation = 'Digite producao para confirmar o teste em produção.';
  return { data: { url, environment, selector, production: Boolean(input.production), productionConfirmation: input.productionConfirmation || '' }, errors };
}
