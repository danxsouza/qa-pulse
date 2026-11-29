import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isProductionConfirmed } from '../public/production-confirmation.js';
import { validateBrowserTest } from '../browser-test.mjs';
import { validatePageForm } from '../public/browser-form.js';
import { validate } from '../server.mjs';

test('confirmação aceita acentos opcionais, maiúsculas e espaços externos', () => {
  for (const value of ['producao', 'PRODUÇÃO', ' Produção ', 'PrOdUcAo', 'produc\u0327a\u0303o']) assert.equal(isProductionConfirmed(value), true, value);
  for (const value of ['', 'prod', 'produção extra', 'produçao!', null, true]) assert.equal(isProductionConfirmed(value), false, String(value));
});

test('testes HTTP e de página continuam exigindo confirmação de produção', () => {
  const http = { url: 'https://example.com/', method: 'GET', environment: 'produção', production: true, vus: 1, duration: 1, ramp: 0, p95: 500, errorPct: 1 };
  const browser = { url: http.url, environment: http.environment, production: true };
  for (const confirmation of ['producao', 'PRODUÇÃO']) {
    assert.equal(validate({ ...http, productionConfirmation: confirmation }).production, true);
    assert.equal(validateBrowserTest({ ...browser, productionConfirmation: confirmation }).production, true);
    assert.deepEqual(validatePageForm({ ...browser, productionConfirmation: confirmation }).errors, {});
  }
  assert.throws(() => validate(http), /confirmar/);
  assert.throws(() => validateBrowserTest(browser), /confirmar/);
  assert.ok(validatePageForm(browser).errors.productionConfirmation);
});
