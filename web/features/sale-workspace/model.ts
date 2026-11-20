import type { Page } from '@contracts/contracts-catalog/listings/v1';
const uuid = (value:unknown):value is string=>typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const record = (value:unknown):value is Record<string,unknown>=>!!value && typeof value === 'object' && !Array.isArray(value);
export function validCatalogPage(value:unknown):value is Page {
  if (!record(value) || !Array.isArray(value.items) || value.items.length>20 || !record(value.counts)) return false;
  if (value.next_cursor !== null && !uuid(value.next_cursor)) return false;
  if (!['draft','published','publication_pending'].every(status=>Number.isSafeInteger((value.counts as Record<string,unknown>)[status]) && Number((value.counts as Record<string,unknown>)[status])>=0)) return false;
  if (new Set(value.items.map(row=>record(row)?row.id:null)).size !== value.items.length) return false;
  return value.items.every(row=>record(row) && uuid(row.id) && Number.isSafeInteger(row.revision) && Number(row.revision)>0 && ['draft','published','publication_pending'].includes(String(row.status)) && record(row.facts) && ['brand','model','reference'].every(key=>typeof (row.facts as Record<string,unknown>)[key] === 'string' && String((row.facts as Record<string,unknown>)[key]).length<=300));
}
