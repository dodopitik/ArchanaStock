import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { collectCompleteData, IncompleteDataError } from "../lib/complete-data";
import { readCompleteWorkspace } from "../lib/workspace-data";
import { summarizeFinancialData } from "../lib/financial-summary";
import { inventoryCode } from "../lib/inventory-identity";
import { validDate, validateHatCorrection } from "../lib/hat-guards";

const snapshotAt = "2026-12-05T11:00:00.000Z";
const fixture = (count: number) => Array.from({ length: count }, (_, i) => ({
  id: String(i + 1).padStart(8, "0"), status: i % 2 ? "SOLD" : "AVAILABLE",
  cost_price: 50_000, sold_price: i % 2 ? 100_000 : null, stock_quantity: i % 2 ? 0 : 2,
}));

test("more than 10,000 mixed records remain complete with small server limits and tied timestamps", async () => {
  const source = fixture(10_057);
  for (const limit of [37, 250, 1_000]) {
    const result = await collectCompleteData(async (cursor, snapshot) => {
      assert.ok(!snapshot || snapshot === snapshotAt);
      const remaining = source.filter((r) => !cursor || r.id > cursor);
      const rows = remaining.slice(0, limit);
      return { rows, pagination: { total: source.length, snapshotAt,
        nextCursor: rows.length < remaining.length ? rows.at(-1)!.id : null } };
    }, async () => source.length);
    assert.deepEqual(result.rows, source);
    assert.equal(summarizeFinancialData(result.rows, []).revenue, 5_028 * 100_000);
  }
});

test("empty workspace is complete, not an error", async () => {
  const result = await collectCompleteData(async () => ({ rows: [], pagination: { snapshotAt, total: 0, nextCursor: null } }), async () => 0);
  assert.equal(result.complete, true);
  assert.equal(result.total, 0);
});

test("truncated final page, duplicated IDs, out-of-order IDs and empty continuation cannot become reports", async () => {
  const cases = [
    { rows: fixture(2), total: 3, nextCursor: null },
    { rows: [fixture(1)[0], fixture(1)[0]], total: 2, nextCursor: null },
    { rows: fixture(2).reverse(), total: 2, nextCursor: null },
    { rows: [], total: 2, nextCursor: "anything" },
  ];
  for (const item of cases) {
    await assert.rejects(collectCompleteData(async () => ({ rows: item.rows,
      pagination: { snapshotAt, total: item.total, nextCursor: item.nextCursor } }), async () => item.total), IncompleteDataError);
  }
});

test("changes to counts or snapshot and a failed middle page fail closed", async () => {
  await assert.rejects(collectCompleteData(async () => ({ rows: fixture(2), pagination: { snapshotAt, total: 2, nextCursor: null } }), async () => 1), IncompleteDataError);
  for (const change of ["count", "snapshot", "network"]) {
    let calls = 0;
    await assert.rejects(collectCompleteData(async () => {
      if (++calls === 1) return { rows: fixture(1), pagination: { snapshotAt, total: 2, nextCursor: fixture(1)[0].id } };
      if (change === "network") throw new Error("network failed");
      return { rows: [fixture(2)[1]], pagination: { snapshotAt: change === "snapshot" ? "2026-12-06T00:00:00Z" : snapshotAt,
        total: change === "count" ? 3 : 2, nextCursor: null } };
    }, async () => 2));
  }
});

test("real Supabase query builder reads all pages and keeps workspace and snapshot filters on every request", async () => {
  const owner = "11111111-1111-4111-8111-111111111111";
  const rows = fixture(1_307).map((r) => ({ ...r,
    id: `00000000-0000-4000-8000-${r.id.padStart(12, "0")}`, user_id: owner, created_at: snapshotAt,
  }));
  let requests = 0;
  const client = createClient("https://database.invalid", "test-key", {
    auth: { persistSession: false }, global: { fetch: async (input, init) => {
      requests++;
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.pathname === "/rest/v1/rpc/archana_workspace_revision") return Response.json("1");
      assert.equal(url.searchParams.get("user_id"), `eq.${owner}`);
      assert.equal(url.searchParams.get("created_at"), `lte.${snapshotAt}`);
      if (request.method === "HEAD") return new Response(null, { headers: { "Content-Range": `*/${rows.length}` } });
      assert.equal(url.searchParams.get("order"), "id.asc");
      const after = url.searchParams.get("id")?.slice(3);
      const remaining = rows.filter((r) => !after || r.id > after);
      // Intentionally impose a limit smaller than the app's configured 250 rows.
      const selected = remaining.slice(0, 41);
      return Response.json(selected, { headers: { "Content-Range": `0-${selected.length - 1}/${remaining.length}` } });
    } },
  });
  for (const table of ["hats", "expenses"] as const) {
    const result = await readCompleteWorkspace(client, table, owner, snapshotAt);
    assert.deepEqual(result.rows, rows);
  }
  assert.ok(requests > 60);
});

test("server SKU identity never depends on row count or legacy duplicate codes", () => {
  const ids = Array.from({ length: 10_000 }, () => randomUUID());
  const codes = ids.map(inventoryCode);
  assert.equal(new Set(codes).size, ids.length);
  assert.ok(codes.every((code, i) => code === `HT-${ids[i].replace(/-/g, "").toUpperCase()}`));
});

test("report corrections cannot bypass owner checks by supplying SOLD status", () => {
  assert.ok(validateHatCorrection("SOLD", { status: "SOLD", sold_price: 1 }, false));
  assert.ok(validateHatCorrection("SOLD", { sold_price: 1 }, false));
  assert.ok(validateHatCorrection("AVAILABLE", { sold_price: 1 }, true));
  assert.ok(validateHatCorrection("SOLD", { stock_quantity: 50 }, true));
  assert.ok(validateHatCorrection("SOLD", { sold_price: -1 }, true));
  assert.equal(validateHatCorrection("SOLD", { sold_price: 125_000, sold_at: "2026-12-05" }, true), null);
  assert.equal(validDate("2026-02-30"), false);
  assert.equal(validDate("2028-02-29"), true);
});

test("financial totals include all operational expenses and reject invalid/unsafe money", () => {
  const expenses = Array.from({ length: 1_201 }, (_, i) => ({ id: String(i), amount: 10_000, type: "operational" }));
  const summary = summarizeFinancialData(fixture(2), expenses);
  assert.equal(summary.revenue, 100_000);
  assert.equal(summary.netProfit, 50_000 - 12_010_000);
  assert.throws(() => summarizeFinancialData([{ ...fixture(2)[1], sold_price: null }], []));
  assert.throws(() => summarizeFinancialData(fixture(2), [{ id: "x", amount: NaN, type: "operational" }]));
  assert.throws(() => summarizeFinancialData(fixture(2), [{ id: "x", amount: 1, type: "__proto__" }]));
  assert.throws(() => summarizeFinancialData([{ ...fixture(1)[0], stock_quantity: Number.MAX_SAFE_INTEGER }], []));
});
