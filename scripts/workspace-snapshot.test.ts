import assert from "node:assert/strict";
import test from "node:test";
import { applyConfirmedChanges, type DbExpense, type DbHat, type WorkspaceSnapshot } from "../lib/workspace-snapshot";
import { fetchWorkspaceSnapshot, IncompleteDataError } from "../lib/complete-data";

const stock: DbHat = { id: "inventory", code: "HT-1", name: "Topi", status: "AVAILABLE",
  cost_price: 40000, stock_quantity: 2, sold_price: null, platform: null, bought_at: "2026-12-06",
  sold_at: null, image_url: null };
const sale: DbHat = { ...stock, id: "sale", status: "SOLD", stock_quantity: 0, sold_price: 80000,
  sold_at: "2026-12-07", inventory_hat_id: stock.id };
const expense: DbExpense = { id: "expense", label: "Plastik", amount: 2000, type: "operational", expense_date: "2026-12-06" };
const base: WorkspaceSnapshot = { hats: [stock], expenses: [expense], revision: "10", snapshotAt: "2026-12-07T01:00:00Z" };
const changes = { hats: { update: [{ ...stock, stock_quantity: 1 }], insert: [sale] } };

test("a confirmed sale, correction and return preserve stock, money and unrelated rows", () => {
  const sold = applyConfirmedChanges(base, "12", changes)!;
  assert.deepEqual(sold.hats, [changes.hats.update[0], sale]);
  assert.equal(sold.expenses, base.expenses);
  const corrected = applyConfirmedChanges(sold, "13", { hats: { update: [{ ...sale, sold_price: 76000 }] } })!;
  assert.equal(corrected.hats[1].sold_price, 76000);
  const returned = applyConfirmedChanges(corrected, "15", { hats: { update: [stock], remove: [sale.id] } })!;
  assert.deepEqual(returned.hats, base.hats);
  assert.equal(returned.needsFullCheck, false);
  const deleted = applyConfirmedChanges(returned, "16", { expenses: { remove: [expense.id] } })!;
  assert.deepEqual(deleted.expenses, []);
  assert.equal(deleted.hats, returned.hats);
  assert.deepEqual(base.hats, [stock]);
  assert.deepEqual(base.expenses, [expense]);
});

test("concurrent changes, incomplete receipts, replays and missing revisions cannot certify totals", () => {
  for (const revision of ["11", "13", "bad", null]) assert.equal(applyConfirmedChanges(base, revision, changes), null);
  const sold = applyConfirmedChanges(base, "12", changes)!;
  assert.equal(applyConfirmedChanges(sold, "14", changes), null, "sale already present");
  assert.equal(applyConfirmedChanges(base, "11", { hats: { remove: ["missing"] } }), null);
  assert.equal(applyConfirmedChanges(base, "11", { hats: { update: [sale] } }), null);
  assert.throws(() => applyConfirmedChanges(base, "11", { hats: { update: [{ ...stock, cost_price: 0 }] } }));
  const legacy = applyConfirmedChanges({ ...base, revision: undefined }, null, { hats: { insert: [{ ...stock, id: "new" }] } })!;
  assert.equal(legacy.needsFullCheck, true);
  assert.equal(legacy.snapshotAt, base.snapshotAt);
  assert.equal(legacy.hats.length, 2);
});

test("full refresh uses one server timestamp for both tables and rejects mixed revisions", async (t) => {
  let differentRevision = false;
  const calls: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input, "https://app.invalid");
    calls.push(url);
    if (calls.length > 1) assert.equal(url.searchParams.get("snapshot"), base.snapshotAt);
    if (url.searchParams.has("countOnly")) return Response.json({ total: 1, snapshotAt: base.snapshotAt, revision: url.searchParams.get("revision") });
    const hats = url.pathname.endsWith("/hats");
    return Response.json({ [hats ? "hats" : "expenses"]: hats ? [stock] : [expense],
      pagination: { snapshotAt: base.snapshotAt, total: 1, nextCursor: null, revision: !hats && differentRevision ? "11" : "10" } });
  });
  assert.deepEqual(await fetchWorkspaceSnapshot("fixture"), base);
  assert.equal(calls.length, 4);
  differentRevision = true;
  calls.length = 0;
  await assert.rejects(fetchWorkspaceSnapshot("fixture"), IncompleteDataError);
});
