import { test } from 'node:test';
import assert from 'node:assert/strict';
import { highlightJavaScript } from '../public/highlight.js';

test('destaca JavaScript e mantém HTML do usuário como texto', () => {
  const source = `import http from 'k6/http';\nconst url = "https://example.com/<script>"; // comentário\nconst vus = 10;`;
  const html = highlightJavaScript(source);
  assert.match(html, /class="syntax-keyword">import/);
  assert.match(html, /class="syntax-string">&quot;https:\/\/example.com\/&lt;script&gt;&quot;/);
  assert.match(html, /class="syntax-comment">\/\/ comentário/);
  assert.match(html, /class="syntax-number">10/);
  assert.ok(!html.includes('<script>'));
});

test('destaca comentários multilinha e aceita código incompleto', () => {
  const html = highlightJavaScript('/* duas\nlinhas */\nconst texto = `valor');
  assert.match(html, /class="syntax-comment">\/\* duas\nlinhas \*\//);
  assert.match(html, /class="syntax-string">`valor/);
  assert.equal(highlightJavaScript(''), '');
});
