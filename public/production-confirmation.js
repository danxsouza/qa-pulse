export function isProductionConfirmed(value) {
  return typeof value === 'string' && value.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase() === 'producao';
}
