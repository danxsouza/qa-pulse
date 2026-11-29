import { test } from 'node:test';
import assert from 'node:assert/strict';
import { k6FailureMessage } from '../server.mjs';

test('diagnóstico do k6 usa mensagens fixas para causas conhecidas e desconhecidas', () => {
  assert.match(k6FailureMessage({ spawnFailed: true }), /iniciar o k6/);
  assert.match(k6FailureMessage({ code: 104 }), /configuração/);
  assert.match(k6FailureMessage({ code: 107 }), /script/);
  assert.match(k6FailureMessage({ signal: 'SIGTERM' }), /sinal externo/);
  assert.match(k6FailureMessage({ code: 42 }), /código 42/);
  assert.doesNotMatch(k6FailureMessage({ signal: 'segredo-fictício' }), /segredo-fictício/);
});
