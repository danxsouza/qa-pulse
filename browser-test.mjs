import { isProductionConfirmed } from './public/production-confirmation.js';

export function validateBrowserTest(input) {
  let parsed;
  try { parsed = new URL(input.url); } catch { throw new Error('Informe uma URL HTTP ou HTTPS válida.'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.hash) throw new Error('Use uma URL HTTP ou HTTPS sem credenciais ou fragmentos.');
  const hasQuery = Boolean(parsed.search);
  parsed.search = '';
  const url = parsed.href;
  const environment = typeof input.environment === 'string' ? input.environment.trim() : '';
  if (!environment || environment.length > 80 || typeof input.production !== 'boolean') throw new Error('Informe o ambiente e sua classificação.');
  if (input.production && !isProductionConfirmed(input.productionConfirmation)) throw new Error('Digite producao para confirmar a execução em produção.');
  const selector = typeof input.selector === 'string' ? input.selector.trim() : '';
  if (selector.length > 300 || /[\x00-\x1f\x7f]/.test(selector)) throw new Error('Seletor de interação inválido.');
  return { mode: 'browser', method: 'BROWSER', url, environment, production: input.production, ...(hasQuery ? { hasQuery: true } : {}), ...(selector ? { selector } : {}) };
}

export function browserScript() {
  return `import { browser } from 'k6/browser';
import { Trend } from 'k6/metrics';
const interactionDuration = new Trend('pulse_browser_interaction_inp');
export const options = { scenarios: { page: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '60s', options: { browser: { type: 'chromium' } } } } };
export default async function () {
  const page = await browser.newPage();
  try {
    const response = await page.goto(__ENV.PULSE_PAGE_URL, { waitUntil: 'load', timeout: 30000 });
    if (!response || response.status() >= 400) throw new Error('A página não retornou uma resposta bem-sucedida.');
    await page.waitForTimeout(3000);
    if (__ENV.PULSE_PAGE_SELECTOR) {
      await page.evaluate(() => { window.__pulseInteractionEntries = []; try { const observer = new PerformanceObserver(list => { for (const entry of list.getEntries()) if (entry.interactionId) window.__pulseInteractionEntries.push(entry.duration); }); observer.observe({ type: 'event', durationThreshold: 16 }); window.__pulseInteractionObserver = observer; } catch {} });
      await page.locator(__ENV.PULSE_PAGE_SELECTOR).click({ timeout: 5000 });
      await page.waitForTimeout(1000);
      const measured = await page.evaluate(() => { const entries = window.__pulseInteractionEntries || []; return entries.length ? Math.max(...entries) : null; });
      if (measured !== null) interactionDuration.add(measured);
    }
  } finally { await page.close(); }
}
`;
}
