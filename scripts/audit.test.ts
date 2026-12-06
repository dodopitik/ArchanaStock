import assert from "node:assert/strict";
import test from "node:test";
import { auditWorkspace, type AuditHat } from "../lib/data-audit";
import { inventoryCode } from "../lib/inventory-identity";

const workspace = "11111111-1111-4111-8111-111111111111";
const fixture = (index: number, overrides: Partial<AuditHat> = {}): AuditHat => ({
  id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, user_id: workspace,
  code: "HT0001", name: "Topi", status: "AVAILABLE", cost_price: 50000,
  sold_price: null, stock_quantity: 2, bought_at: "2026-12-01", sold_at: null, inventory_hat_id: null, ...overrides,
});

test("audit repairs duplicate codes and legacy quantity without changing any money, identity or sales links", () => {
  const source = [fixture(1), fixture(2), fixture(3, { status: "SOLD", sold_price: 120000, stock_quantity: 0, sold_at: "2026-12-05", inventory_hat_id: fixture(1).id }),
    fixture(4, { code: "legacy", status: "SOLD", sold_price: 100000, stock_quantity: 1, sold_at: "2026-12-05" })];
  const before = auditWorkspace(source, [], workspace);
  assert.equal(before.counts.duplicateStockGroups, 1);
  assert.equal(before.repairs.length, 4);
  const repaired = source.map((hat) => ({ ...hat, ...before.repairs.find((repair) => repair.id === hat.id)?.after }));
  const after = auditWorkspace(repaired, [], workspace);
  assert.equal(after.ok, true);
  assert.deepEqual(after.summary, before.summary);
  assert.equal(repaired[2].inventory_hat_id, source[0].id);
  assert.equal(repaired[0].code, inventoryCode(repaired[0].id));
  assert.deepEqual(after.repairs, []);
});

test("audit flags ambiguous quantities, dates, invalid relationships and financial data instead of inventing repairs", () => {
  const result = auditWorkspace([fixture(1, { code: "unique", status: "SOLD", sold_price: -1, stock_quantity: 4, sold_at: "2026-11-30", inventory_hat_id: "missing" })], [], workspace);
  assert.equal(result.ok, false);
  assert.equal(result.repairs.length, 0);
  assert.ok(result.issues.some((issue) => issue.code === "invalid_sale_link"));
  assert.ok(result.issues.some((issue) => issue.code === "invalid_sale_date"));
  assert.equal(result.summary, null);
});
