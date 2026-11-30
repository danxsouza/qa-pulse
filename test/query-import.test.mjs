import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitQueryInput } from '../public/query-import.js';
import { validateRequest } from '../server.mjs';

test('separa URL completa preservando repetição, valores vazios e caracteres codificados', () => {
  const result = splitQueryInput('https://exemplo.com/api?codpsqetn=8&tag=a%2Bb&tag=a+b&vazio=');
  assert.equal(result.base, 'https://exemplo.com/api');
  assert.deepEqual(result.entries, [{ name: 'codpsqetn', value: '8' }, { name: 'tag', value: 'a+b' }, { name: 'tag', value: 'a b' }, { name: 'vazio', value: '' }]);
  assert.equal(validateRequest({ queryParams: result.entries }, 'GET').query, 'codpsqetn=8&tag=a%2Bb&tag=a+b&vazio=');
  assert.deepEqual(splitQueryInput('/api/rota?pagina=2', { relative: true }), { base: '/api/rota', entries: [{ name: 'pagina', value: '2' }] });
  assert.equal(splitQueryInput('https://exemplo.com/api'), null);
});

test('rejeita entradas que não podem ser representadas sem alterar o formulário', () => {
  for (const input of ['https://exemplo.com/?x=1#topo', 'https://nome:senha@exemplo.com/?x=1', 'https://exemplo.com/?inv%40lido=1', 'https://exemplo.com/?x=%ZZ', 'https://exemplo.com/?x=%FF', 'https://exemplo.com/?x=1&&y=2', 'https://exemplo.com/?x=%0A']) assert.throws(() => splitQueryInput(input));
  assert.throws(() => splitQueryInput('https://exemplo.com/?x=1&y=2', { existingCount: 19 }), /20 parâmetros/);
});
