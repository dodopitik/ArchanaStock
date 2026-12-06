import assert from "node:assert/strict";
import test from "node:test";
import { summarizeBusinessFinance, type BusinessHat } from "../lib/business-finance";
import { getConfigForDate, getCurrentConfig, validFinanceConfig } from "../lib/finance-config";
import { businessDate } from "../lib/api-input";

const hats: BusinessHat[] = [
  { status: "AVAILABLE", costPrice: 50000, stockQuantity: 1, soldPrice: null, boughtAt: "2026-12-01", soldAt: null },
  { status: "SOLD", costPrice: 50000, stockQuantity: 0, soldPrice: 100001, boughtAt: "2026-12-01", soldAt: "2026-12-03" },
  { status: "AVAILABLE", costPrice: 10000, stockQuantity: 2, soldPrice: null, boughtAt: "2026-12-04", soldAt: null },
];
test("money balances across purchases, sales, loss, operational cost, owner loan repayment and savings transfers", () => {
  for (const price of [20000, 50000, 100001]) for (const draw of [0, 20000, 90000, 200000]) {
    const items = hats.map((hat) => hat.status === "SOLD" ? { ...hat, soldPrice: price } : hat);
    const expenses = [{ type: "operational", amount: 7000 }, { type: "owner_capital", amount: 80000 },
      { type: "owner_draw", amount: draw }, { type: "savings_deposit", amount: 15000 }, { type: "savings_withdraw", amount: 3000 }];
    const stats = summarizeBusinessFinance(items, expenses, []);
    const expectedCash = price + 80000 - 20000 - 7000 - draw;
    assert.equal(stats.cashBisnis, expectedCash);
    assert.equal(stats.totalAsetBisnis, expectedCash + 70000);
    assert.equal(stats.nilaiBersihDariModal, stats.totalAsetBisnis - Math.max(0, 80000 - draw));
    assert.equal(stats.alokasiBeliBaru + stats.alokasiOwner + stats.alokasiTabungan, price - 50000);
    assert.equal(stats.totalPurchaseSummary.value, stats.costSold + stats.stockValue);
    assert.equal(stats.totalPurchaseSummary.purchased, stats.sold + stats.available);
  }
  const base = summarizeBusinessFinance(hats, [], []);
  const transfer = summarizeBusinessFinance(hats, [{ type: "savings_deposit", amount: 9999 }], []);
  assert.equal(transfer.cashBisnis, base.cashBisnis, "internal savings transfers never create money or profit");
  assert.equal(transfer.profitBersih, base.profitBersih);
});

test("configuration rejects invalid allocations, uses latest same-day save and ignores future entries", () => {
  const history = [
    { berlakuMulai: "2026-12-01", persenPutarModal: 70, persenOwner: 20, persenTabungan: 10 },
    { berlakuMulai: "2026-12-01", persenPutarModal: 60, persenOwner: 30, persenTabungan: 10 },
    { berlakuMulai: "2027-01-01", persenPutarModal: 50, persenOwner: 40, persenTabungan: 10 },
  ];
  assert.equal(getConfigForDate("2026-12-06", history).persenOwner, 30);
  assert.equal(getCurrentConfig(history, "2026-12-06").persenOwner, 30);
  assert.equal(validFinanceConfig({ ...history[0], persenOwner: -20, persenPutarModal: 110 }), false);
  assert.equal(validFinanceConfig({ ...history[0], berlakuMulai: "2026-02-30" }), false);
  assert.equal(businessDate(new Date("2026-12-05T18:00:00Z")), "2026-12-06");
});

test("same-count corrections cannot pass the paginated revision check", async () => {
  const { collectCompleteData, IncompleteDataError } = await import("../lib/complete-data");
  let count = 0;
  await assert.rejects(collectCompleteData(async () => ({ rows: [{ id: String(++count) }], pagination: {
    snapshotAt: "2026-12-06T00:00:00Z", total: 2, revision: String(count), nextCursor: count === 1 ? "1" : null,
  } }), async () => 2), IncompleteDataError);
});
