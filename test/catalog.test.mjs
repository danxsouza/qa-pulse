import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCatalog, previewAgent, resolveTarget, cleanRoutePath } from '../catalog.mjs';
import { validate } from '../server.mjs';

async function fixture(t) { const dir = await mkdtemp(join(tmpdir(), 'qa-pulse-catalog-')); t.after(() => rm(dir, { recursive: true, force: true })); return dir; }
const env = { name: 'Produção', url: 'https://example.com/api', production: true };
test('salva e edita sistemas, impede duplicação e mantém IDs', async t => {
  const dir = await fixture(t); const catalog = createCatalog(join(dir, 'sistemas.json'));
  const first = await catalog.save({ name: 'Loja', environments: [env] });
  const updated = await catalog.save({ ...first, name: 'Loja nova', environments: [{ ...first.environments[0], url: 'https://example.com/v2' }] });
  assert.equal(updated.environments[0].id, first.environments[0].id);
  await assert.rejects(catalog.save({ name: 'loja NOVA', environments: [env] }), /Já existe/);
  assert.equal((await catalog.read()).length, 1);
  await catalog.remove(first.id); assert.deepEqual(await catalog.read(), []);
});
test('importação é somente leitura, filtra URLs e não grava parcialmente em conflito', async t => {
  const dir = await fixture(t); const profiles = join(dir, 'sistemas'); await mkdir(profiles);
  const profile = JSON.stringify({ nome: 'Loja', ambientes: { homologacao: { url: 'https://example.com/api' }, producao: { url: 'https://example.com' }, preproducao: { url: 'https://example.com/pre' }, invalido: { url: 'https://user:secret@example.com/' } }, token: 'NAO_IMPORTAR' });
  await writeFile(join(profiles, 'loja.json'), profile); await writeFile(join(profiles, 'invalido.json'), '{');
  const result = await previewAgent(dir);
  assert.equal(await readFile(join(profiles, 'loja.json'), 'utf8'), profile);
  assert.equal(result.systems[0].environments.length, 3);
  assert.deepEqual(result.systems[0].environments.map(e => e.production), [false, true, false]);
  assert.ok(!JSON.stringify(result).includes('NAO_IMPORTAR')); assert.deepEqual(result.ignored, ['invalido.json']);
  const catalog = createCatalog(join(dir, 'out', 'sistemas.json'));
  await catalog.import(result.systems);
  await assert.rejects(catalog.import([{ name: 'Outro', environments: [env] }, ...result.systems]), /Nenhum sistema foi importado/);
  assert.equal((await catalog.read()).length, 1);
});
test('destino cadastrado determina produção e impede escapar da URL base', () => {
  const systems = [{ id: 's', name: 'Loja', environments: [{ ...env, id: 'e' }] }];
  const input = { systemId: 's', environmentId: 'e', path: 'produtos', production: false, environment: 'falso', url: 'https://outro.test', method: 'GET', vus: 1, duration: 1, ramp: 0, p95: 100, errorPct: 1 };
  const target = resolveTarget(systems, input);
  assert.equal(target.url, 'https://example.com/api/produtos'); assert.equal(target.production, true);
  assert.throws(() => validate(target), /confirmar/);
  assert.equal(validate({ ...target, productionConfirmation: 'PRODUÇÃO' }).system, 'Loja');
  for (const path of ['../outro', '//outro.test', 'https://outro.test/', 'a?token=x']) assert.throws(() => resolveTarget(systems, { ...input, path }));
});
test('importa apiUrl e extrai rotas estáticas do QA Agent ignorando caminhos inválidos', async t => {
  const dir = await fixture(t);
  await mkdir(join(dir, 'sistemas'));
  await mkdir(join(dir, 'routes', 'acme', 'loja'), { recursive: true });
  await writeFile(join(dir, 'sistemas', 'acme-loja.json'), JSON.stringify({
    nome: 'acme-loja',
    ambientes: {
      homologacao: { url: 'https://front.example.test/', apiUrl: 'https://api.example.test/v1/' },
      igual: { url: 'https://mesma.example.test/', apiUrl: 'https://mesma.example.test/' }
    }
  }));
  await writeFile(join(dir, 'routes', 'acme', 'loja', 'PedidosRotas.ts'), `
    export const PedidosRotas = {
      listar: "api/pedidos",
      detalhe: (id: number) => \`api/pedidos/\${id}\`,
      raiz: "/",
      relativo: "./",
      escapa: "../segredo",
      duplicado: "/api/pedidos",
      criar: "api/pedidos/criar"
    };
  `);
  const result = await previewAgent(dir);
  assert.deepEqual(result.systems[0].environments.map(e => [e.name, e.url]), [
    ['homologacao', 'https://front.example.test/'],
    ['homologacao (API)', 'https://api.example.test/v1/'],
    ['igual', 'https://mesma.example.test/']
  ]);
  assert.deepEqual(result.systems[0].routes, [
    { name: 'listar', path: 'api/pedidos' },
    { name: 'criar', path: 'api/pedidos/criar' }
  ]);
  for (const bad of ['', '/', './', '../a', 'a?b=1', 'a#b']) assert.throws(() => cleanRoutePath(bad));
});
