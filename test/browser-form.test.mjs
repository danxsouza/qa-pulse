import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePageUrl, validatePageForm } from '../public/browser-form.js';

test('completa o endereço com HTTPS e preserva protocolos HTTP explícitos', () => {
  assert.equal(normalizePageUrl('  www.exemplo.com.br  '), 'https://www.exemplo.com.br');
  assert.equal(normalizePageUrl('localhost:4317'), 'https://localhost:4317');
  assert.equal(normalizePageUrl('http://localhost:4317'), 'http://localhost:4317');
  assert.deepEqual(validatePageForm({ url: 'www.exemplo.com.br', environment: '  teste  ' }).errors, {});
});

test('retorna erros em português para campos obrigatórios, URL inválida e produção', () => {
  const missing = validatePageForm({ url: '', environment: '', production: true });
  assert.match(missing.errors.url, /Informe o endereço/);
  assert.match(missing.errors.environment, /Informe o ambiente/);
  assert.match(missing.errors.productionConfirmation, /Digite producao/);
  for (const url of ['ftp://exemplo.com', 'https://user:pass@exemplo.com', 'https://exemplo.com/#trecho', 'https://']) {
    assert.ok(validatePageForm({ url, environment: 'teste' }).errors.url, url);
  }
  assert.deepEqual(validatePageForm({ url: 'http://localhost:4317', environment: 'teste', production: true, productionConfirmation: 'PRODUÇÃO' }).errors, {});
  assert.deepEqual(validatePageForm({ url: 'https://exemplo.com/?q=teste&pagina=2', environment: 'teste' }).errors, {});
});
