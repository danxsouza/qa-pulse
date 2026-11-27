import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export function createTestCatalog(path) {
  let queue = Promise.resolve();
  async function list() {
    try { const value = JSON.parse(await readFile(path, 'utf8')); if (!Array.isArray(value)) throw new Error(); return value; }
    catch (error) { if (error.code === 'ENOENT') return []; throw new Error('Não foi possível ler o catálogo de testes.'); }
  }
  async function mutate(action) {
    const task = queue.then(async () => {
      const items = await list(); const result = action(items);
      await mkdir(dirname(path), { recursive: true });
      const temporary = `${path}.${randomUUID()}.tmp`;
      try { await writeFile(temporary, `${JSON.stringify(items, null, 2)}\n`, { mode: 0o600 }); await rename(temporary, path); }
      catch (error) { await unlink(temporary).catch(() => {}); throw error; }
      return result;
    });
    queue = task.catch(() => {}); return task;
  }
  return {
    list,
    async get(id) { const value = (await list()).find(item => item.id === id); if (!value) throw new Error('Teste salvo não encontrado.'); return value; },
    save(input) { return mutate(items => {
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (!name || name.length > 80) throw new Error('Informe um nome de teste com até 80 caracteres.');
      const old = input.id ? items.find(item => item.id === input.id) : null;
      if (input.id && !old) throw new Error('Teste salvo não encontrado.');
      if (items.some(item => item.id !== old?.id && item.name.toLocaleLowerCase('pt-BR') === name.toLocaleLowerCase('pt-BR'))) throw new Error('Já existe um teste com esse nome.');
      const item = { id: old?.id || randomUUID(), name, kind: input.kind, settings: input.settings, createdAt: old?.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() };
      if (old) items.splice(items.indexOf(old), 1, item); else items.push(item);
      return item;
    }); },
    remove(id) { return mutate(items => { const i = items.findIndex(item => item.id === id); if (i < 0) throw new Error('Teste salvo não encontrado.'); items.splice(i, 1); return { ok: true }; }); }
  };
}
