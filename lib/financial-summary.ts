type FinancialHat = {
  id: string; status: string; cost_price: number; sold_price: number | null;
  stock_quantity?: number | null;
};
type FinancialExpense = { id: string; amount: number; type: string };

function amount(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Nilai ${label} tidak valid. Periksa data sebelum membuat laporan.`);
  }
  return value;
}

/** Validate the source records as well as the totals, before displaying/exporting money. */
export function summarizeFinancialData(hats: FinancialHat[], expenses: FinancialExpense[]) {
  let revenue = 0, costSold = 0, soldCount = 0, stockValue = 0, stockUnits = 0;
  for (const hat of hats) {
    const cost = amount(hat.cost_price, `modal ${hat.id}`);
    if (hat.status === "SOLD") {
      const price = amount(hat.sold_price, `harga jual ${hat.id}`);
      if (price <= 0) throw new Error(`Harga jual ${hat.id} harus lebih dari 0.`);
      revenue += price;
      costSold += cost;
      soldCount++;
    } else if (hat.status === "AVAILABLE") {
      const quantity = amount(hat.stock_quantity ?? 0, `stok ${hat.id}`);
      stockUnits += quantity;
      stockValue += cost * quantity;
    } else {
      throw new Error(`Status barang ${hat.id} tidak valid.`);
    }
  }
  const expenseTotals: Record<string, number> = {
    operational: 0, owner_draw: 0, owner_capital: 0, savings_deposit: 0, savings_withdraw: 0,
  };
  for (const expense of expenses) {
    if (!Object.hasOwn(expenseTotals, expense.type)) throw new Error("Jenis pengeluaran tidak valid.");
    expenseTotals[expense.type] += amount(expense.amount, `pengeluaran ${expense.id}`);
  }
  for (const value of [revenue, costSold, soldCount, stockValue, stockUnits, ...Object.values(expenseTotals)]) {
    amount(value, "total keuangan");
  }
  const grossProfit = revenue - costSold;
  return {
    soldCount, revenue, costSold, grossProfit, stockValue, stockUnits,
    expenseTotals, netProfit: grossProfit - expenseTotals.operational,
  };
}
