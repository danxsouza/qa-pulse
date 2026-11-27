import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';

export function cleanUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Informe uma URL HTTP ou HTTPS válida.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Use uma URL HTTP ou HTTPS sem credenciais, parâmetros ou fragmentos.');
  return url.href;
}
const label = (value, name) => { const text = typeof value === 'string' ? value.trim() : ''; if (!text || text.length > 80) throw new Error(`${name} deve ter entre 1 e 80 caracteres.`); return text; };
const key = value => value.trim().toLocaleLowerCase('pt-BR');
export function cleanRoutePath(value) {
  if (typeof value !== 'string') throw new Error('Rota inválida.');
  const cleaned = value.trim().replace(/^\/+/, '');
  if (!cleaned || cleaned === '.' || cleaned === './' || cleaned.length > 200 || cleaned.startsWith('//') || cleaned.includes('\\') || /[?#]/.test(cleaned) || cleaned.split('/').includes('..')) {
    throw new Error('Caminho de rota inválido.');
  }
  return cleaned;
}
function cleanRoutes(items) {
  if (!Array.isArray(items)) return [];
  if (items.length > 50) throw new Error('Informe no máximo 50 rotas.');
  const seen = new Set(), routes = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') throw new Error('Rota inválida.');
    const path = cleanRoutePath(item.path);
    if (seen.has(path)) continue;
    seen.add(path);
    routes.push({ name: label(item.name, 'Nome da rota'), path });
  }
  return routes;
}
export async function readAgentRoutes(folder, systemName) {
  if (typeof folder !== 'string' || !isAbsolute(folder) || typeof systemName !== 'string' || !systemName.trim()) return [];
  const name = systemName.trim();
  const candidates = [];
  const dash = name.indexOf('-');
  if (dash > 0 && dash < name.length - 1) candidates.push(join(folder, 'routes', name.slice(0, dash), name.slice(dash + 1)));
  candidates.push(join(folder, 'routes', name));
  const seen = new Set(), routes = [];
  const pattern = /([A-Za-z0-9_]+)\s*:\s*["']([^"'`$]+)["']/g;
  for (const dir of [...new Set(candidates)]) {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries.filter(e => e.isFile() && /\.(ts|js)$/i.test(e.name)).sort((a, b) => a.name.localeCompare(b.name))) {
      let source;
      try { source = await readFile(join(dir, entry.name), 'utf8'); } catch { continue; }
      for (const match of source.matchAll(pattern)) {
        try {
          const path = cleanRoutePath(match[2]);
          if (seen.has(path)) continue;
          seen.add(path);
          routes.push({ name: label(match[1], 'Nome da rota'), path });
          if (routes.length >= 50) return routes;
        } catch { /* ignore root or unsupported dynamic paths */ }
      }
    }
  }
  return routes;
}
function cleanSystem(input, existing) {
  const name = label(input.name, 'Nome do sistema');
  if (!Array.isArray(input.environments) || !input.environments.length || input.environments.length > 30) throw new Error('Informe entre 1 e 30 ambientes.');
  const seen = new Set();
  const environments = input.environments.map(item => {
    const name = label(item.name, 'Nome do ambiente');
    if (seen.has(key(name))) throw new Error('Os nomes dos ambientes devem ser diferentes.');
    seen.add(key(name));
    if (typeof item.production !== 'boolean') throw new Error('Informe se o ambiente é de produção.');
    const old = existing?.environments.find(env => env.id === item.id);
    return { id: old?.id || randomUUID(), name, url: cleanUrl(item.url), production: item.production };
  });
  const routes = Array.isArray(input.routes) ? cleanRoutes(input.routes) : (input.routes === undefined && Array.isArray(existing?.routes) ? cleanRoutes(existing.routes) : []);
  return { id: existing?.id || randomUUID(), name, environments, ...(routes.length ? { routes } : {}) };
}
export function createCatalog(path) {
  let queue = Promise.resolve();
  async function read() { try { const data = JSON.parse(await readFile(path, 'utf8')); if (!Array.isArray(data)) throw new Error('Formato inválido'); return data; } catch (error) { if (error.code === 'ENOENT') return []; throw new Error('Não foi possível ler o cadastro local de sistemas.'); } }
  async function mutate(fn) {
    const task = queue.then(async () => {
      const systems = await read(); const result = fn(systems);
      await mkdir(join(path, '..'), { recursive: true });
      const temp = `${path}.${randomUUID()}.tmp`;
      try { await writeFile(temp, JSON.stringify(systems, null, 2) + '\n', { mode: 0o600 }); await rename(temp, path); }
      catch (error) { const { unlink } = await import('node:fs/promises'); await unlink(temp).catch(() => {}); throw error; }
      return result;
    });
    queue = task.catch(() => {}); return task;
  }
  return {
    read,
    save(input) { return mutate(systems => { const existing = input.id ? systems.find(s => s.id === input.id) : null; if (input.id && !existing) throw new Error('Sistema não encontrado.'); const system = cleanSystem(input, existing); if (systems.some(s => s.id !== system.id && key(s.name) === key(system.name))) throw new Error('Já existe um sistema com esse nome.'); if (existing) systems.splice(systems.indexOf(existing), 1, system); else systems.push(system); return system; }); },
    remove(id) { return mutate(systems => { const index = systems.findIndex(s => s.id === id); if (index < 0) throw new Error('Sistema não encontrado.'); systems.splice(index, 1); return { ok: true }; }); },
    import(items) { return mutate(systems => { if (!Array.isArray(items) || !items.length || items.length > 100) throw new Error('Selecione ao menos um sistema para importar.'); const added = []; for (const item of items) { const system = cleanSystem(item); if (systems.some(s => key(s.name) === key(system.name))) throw new Error(`Já existe um sistema chamado "${system.name}". Nenhum sistema foi importado.`); systems.push(system); added.push(system); } return added; }); }
  };
}
export async function previewAgent(folder) {
  if (typeof folder !== 'string' || !isAbsolute(folder) || folder.length > 4096) throw new Error('Informe o caminho absoluto da pasta do QA Agent.');
  let entries; try { entries = await readdir(join(folder, 'sistemas'), { withFileTypes: true }); } catch { throw new Error('Não foi possível ler a pasta sistemas do QA Agent nesse caminho.'); }
  const systems = [], ignored = [];
  for (const entry of entries.filter(e => e.isFile() && e.name.endsWith('.json')).sort((a,b) => a.name.localeCompare(b.name))) {
    try {
      const data = JSON.parse(await readFile(join(folder, 'sistemas', entry.name), 'utf8'));
      const environments = [];
      for (const [name, value] of Object.entries(data.ambientes || {})) {
        if (!value || typeof value !== 'object') continue;
        const production = key(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '') === 'producao' || key(name) === 'production';
        let mainUrl = null;
        if (typeof value.url === 'string' && value.url.trim()) {
          try { mainUrl = cleanUrl(value.url); environments.push({ name: label(name, 'Ambiente'), url: mainUrl, production }); } catch { /* invalid and sensitive URLs are not imported */ }
        }
        if (typeof value.apiUrl === 'string' && value.apiUrl.trim()) {
          try { const apiUrl = cleanUrl(value.apiUrl); if (apiUrl !== mainUrl) environments.push({ name: label(`${name} (API)`, 'Ambiente'), url: apiUrl, production }); } catch { /* invalid and sensitive URLs are not imported */ }
        }
      }
      if (!environments.length) throw new Error('Sem ambientes com URL válida');
      const systemName = data.nome || entry.name.slice(0, -5);
      const routes = await readAgentRoutes(folder, systemName);
      const system = cleanSystem({ name: systemName, environments, routes });
      systems.push({ name: system.name, environments: system.environments.map(({ id, ...env }) => env), ...(system.routes?.length ? { routes: system.routes } : {}) });
    } catch { ignored.push(entry.name); }
  }
  return { systems, ignored };
}
export function resolveTarget(systems, input) {
  const system = systems.find(s => s.id === input.systemId);
  const environment = system?.environments.find(e => e.id === input.environmentId);
  if (!system || !environment) throw new Error('Sistema ou ambiente não encontrado. Atualize o cadastro e tente novamente.');
  const path = String(input.path || '').trim();
  if (path.startsWith('//') || path.includes('\\') || /[?#]/.test(path)) throw new Error('Informe apenas o caminho do endpoint, sem parâmetros ou fragmentos.');
  const base = new URL(environment.url); base.pathname = `${base.pathname.replace(/\/+$/, '')}/`;
  const target = new URL(path.replace(/^\/+/, ''), base);
  if (target.origin !== base.origin || !target.pathname.startsWith(base.pathname)) throw new Error('O caminho deve permanecer dentro da URL base do ambiente.');
  return { ...input, url: target.href, environment: environment.name, production: environment.production, system: system.name, systemId: system.id, environmentId: environment.id };
}
