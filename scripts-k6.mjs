import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const hashSource = source => createHash('sha256').update(source, 'utf8').digest('hex');
export function validateVariables(input) {
  if (!Array.isArray(input) || input.length > 20) throw new Error('Informe no máximo 20 variáveis.');
  const vars = Object.create(null), seen = new Set();
  for (const entry of input) {
    if (!entry || typeof entry.name !== 'string' || typeof entry.value !== 'string') throw new Error('Variável inválida.');
    const name = entry.name.trim(), upper = name.toUpperCase();
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,79}$/.test(name) || upper.startsWith('K6_') || upper.startsWith('QA_PULSE_') || upper === 'PULSE_BASE_URL' || seen.has(upper)) throw new Error('Nome de variável inválido, duplicado ou reservado.');
    if (entry.value.length > (upper === 'PULSE_REQUEST' ? 131072 : 4096) || entry.value.includes('\0')) throw new Error('Valor de variável inválido.');
    seen.add(upper); vars[name] = entry.value;
  }
  return vars;
}
export function createScripts(dir) {
  async function get(id) {
    if (!idPattern.test(id || '')) throw new Error('Script inválido.');
    try { const value = JSON.parse(await readFile(join(dir, `${id}.json`), 'utf8')); if (value.id !== id || typeof value.source !== 'string' || value.hash !== hashSource(value.source)) throw new Error(); return value; }
    catch { throw new Error('Script não encontrado ou inválido.'); }
  }
  return {
    get,
    async list() {
      let entries; try { entries = await readdir(dir); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
      const values = await Promise.all(entries.filter(e => idPattern.test(e.replace(/\.json$/, '')) && e.endsWith('.json')).map(async e => { try { const { source, ...meta } = await get(e.slice(0, -5)); return meta; } catch { return null; } }));
      return values.filter(Boolean).sort((a,b) => b.createdAt.localeCompare(a.createdAt));
    },
    async add(input) {
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      const source = input.source;
      if (!name || name.length > 120 || !/\.js$/i.test(name) || /[\\/\x00-\x1f]/.test(name)) throw new Error('Selecione um arquivo .js com nome válido.');
      if (typeof source !== 'string' || !source.trim() || Buffer.byteLength(source, 'utf8') > 131072 || source.includes('\0')) throw new Error('O script deve conter texto e ter no máximo 128 KB.');
      const record = { id: randomUUID(), name, source, hash: hashSource(source), createdAt: new Date().toISOString() };
      await mkdir(dir, { recursive: true }); await writeFile(join(dir, `${record.id}.json`), JSON.stringify(record), { mode: 0o600, flag: 'wx' });
      return record;
    }
  };
}
