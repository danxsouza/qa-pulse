// Split only after validating every parameter so an error never discards part of a URL.
export function splitQueryInput(value, { existingCount = 0, relative = false } = {}) {
  const input = String(value || '').trim();
  const question = input.indexOf('?');
  if (question < 0) return null;
  if (input.includes('#')) throw new Error('Remova o fragmento (#) antes de separar os parâmetros.');
  const base = input.slice(0, question);
  if (!relative) {
    let url;
    try { url = new URL(base); } catch { throw new Error('Informe uma URL HTTP ou HTTPS válida antes dos parâmetros.'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Use uma URL HTTP ou HTTPS sem credenciais.');
  }
  const query = input.slice(question + 1);
  if (!query || query.split('&').some(part => !part)) throw new Error('Revise os parâmetros: há um item vazio após ? ou &.');
  const parts = query.split('&');
  if (parts.length + existingCount > 20) throw new Error('Não foi possível separar: o total excede 20 parâmetros. Nenhum campo foi alterado.');
  const decode = text => {
    try { return decodeURIComponent(text.replace(/\+/g, ' ')); }
    catch { throw new Error('Não foi possível separar: há caracteres codificados inválidos. Nenhum campo foi alterado.'); }
  };
  const entries = parts.map(part => {
    const equals = part.indexOf('=');
    const name = decode(equals < 0 ? part : part.slice(0, equals));
    const parameterValue = decode(equals < 0 ? '' : part.slice(equals + 1));
    if (!/^[A-Za-z0-9_.-]{1,100}$/.test(name)) throw new Error('Não foi possível separar: um nome de parâmetro é inválido. Use letras, números, ponto, hífen ou sublinhado.');
    if (parameterValue.length > 2048 || /[\r\n\x00-\x1f\x7f]/.test(parameterValue)) throw new Error('Não foi possível separar: um valor é inválido ou excede 2048 caracteres.');
    return { name, value: parameterValue };
  });
  return { base, entries };
}
