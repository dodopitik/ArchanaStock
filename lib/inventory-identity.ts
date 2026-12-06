/** Display a compact reference without changing the stored unique code. */
export function displayInventoryCode(code: string) {
  return /^HT-[0-9A-F]{32}$/i.test(code) ? `${code.slice(0, 15)}…` : code;
}

/** Derive the SKU from the database primary key, independent of loaded row counts. */
export function inventoryCode(id: string) {
  return `HT-${id.replace(/-/g, "").toUpperCase()}`;
}
