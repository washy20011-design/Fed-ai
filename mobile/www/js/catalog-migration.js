import {DEFAULT_QUICK_MODELS} from './config.js';
// Separate from the encrypted envelope version: AES-GCM AAD stays compatible.
export const CATALOG_VERSION = 353536;
export function migrateSlots() { return [...DEFAULT_QUICK_MODELS]; }
export function migrateCatalogSettings(input = {}) {
  if (input.catalogVersion >= CATALOG_VERSION) return input;
  const result = {...input, catalogVersion: CATALOG_VERSION, quickModels: [...DEFAULT_QUICK_MODELS]};
  if (input.modelsRouting) result.modelsRouting = {...input.modelsRouting, quickModels: [...DEFAULT_QUICK_MODELS]};
  delete result.slotModels;
  return result;
}
export function clearObsoleteModelCache() {
  try { globalThis.localStorage?.removeItem('systemModels'); } catch { /* Storage may be unavailable. */ }
}
