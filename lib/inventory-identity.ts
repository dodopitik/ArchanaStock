/** Derive the SKU from the database primary key, independent of loaded row counts. */
export function inventoryCode(id: string) {
  return `HT-${id.replace(/-/g, "").toUpperCase()}`;
}
