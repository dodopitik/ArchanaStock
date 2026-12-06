import { inventoryCode } from "./inventory-identity";
import { validDate, validRupiah } from "./hat-guards";
import { summarizeFinancialData } from "./financial-summary";

export type AuditHat = {
  id: string; user_id: string; code: string; name: string; status: string;
  cost_price: number; sold_price: number | null; stock_quantity: number;
  bought_at: string; sold_at: string | null; inventory_hat_id: string | null;
};
export type AuditExpense = { id: string; user_id: string; label: string; amount: number; type: string; expense_date: string };
export type AuditIssue = { code: string; ids: string[]; message: string };
export type DataRepair = { id: string; before: { code: string; stock_quantity: number }; after: { code: string; stock_quantity: number } };

/** Repairs identities and the known one-unit legacy sale representation only. Never guesses money or physical stock. */
export function auditWorkspace(hats: AuditHat[], expenses: AuditExpense[], workspaceId: string) {
  const issues: AuditIssue[] = [];
  const issue = (code: string, ids: string[], message: string) => issues.push({ code, ids, message });
  const ids = new Set<string>();
  const byId = new Map(hats.map((hat) => [hat.id, hat]));
  const byCode = new Map<string, AuditHat[]>();
  for (const hat of hats) {
    if (ids.has(hat.id)) issue("duplicate_id", [hat.id], "Primary key berulang pada hasil baca.");
    ids.add(hat.id);
    if (hat.user_id !== workspaceId) issue("wrong_workspace", [hat.id], "Barang berada di workspace berbeda.");
    const code = hat.code?.trim().toUpperCase() || "";
    byCode.set(code, [...(byCode.get(code) || []), hat]);
    if (!code) issue("empty_code", [hat.id], "Kode barang kosong.");
    if (!hat.name?.trim()) issue("empty_name", [hat.id], "Nama barang kosong.");
    if (!validRupiah(hat.cost_price, 1)) issue("invalid_cost", [hat.id], "Harga modal tidak valid.");
    if (!Number.isInteger(hat.stock_quantity) || hat.stock_quantity < 0 || hat.stock_quantity > 2147483647) issue("invalid_stock", [hat.id], "Jumlah stok tidak valid.");
    if (!validDate(hat.bought_at)) issue("invalid_purchase_date", [hat.id], "Tanggal beli tidak valid.");
    if (hat.status === "SOLD") {
      if (!validRupiah(hat.sold_price, 1)) issue("invalid_sale_price", [hat.id], "Harga jual tidak valid.");
      if (!validDate(hat.sold_at) || hat.sold_at! < hat.bought_at) issue("invalid_sale_date", [hat.id], "Tanggal jual kosong atau sebelum tanggal beli.");
      if (hat.stock_quantity !== 0) issue("sold_with_stock", [hat.id], "Satu penjualan harus memiliki stok 0; retur mengembalikan tepat 1 unit.");
    } else if (hat.status === "AVAILABLE") {
      if (hat.sold_price !== null || hat.sold_at !== null || hat.inventory_hat_id !== null) issue("inventory_sale_fields", [hat.id], "Barang stok berisi kolom penjualan.");
    } else issue("invalid_status", [hat.id], "Status tidak dikenal.");
    if (hat.inventory_hat_id) {
      const source = byId.get(hat.inventory_hat_id);
      if (!source || source.status !== "AVAILABLE" || source.user_id !== workspaceId || source.id === hat.id) issue("invalid_sale_link", [hat.id], "Penjualan tidak terhubung ke stok asal yang valid.");
    }
  }
  const duplicates = [...byCode.values()].filter((group) => group.length > 1);
  for (const group of duplicates) issue("duplicate_code", group.map((hat) => hat.id), `Kode ${group[0].code} dipakai ${group.length} baris.`);
  const duplicateIds = new Set(duplicates.flatMap((group) => group.map((hat) => hat.id)));
  const repairs: DataRepair[] = hats.flatMap((hat) => {
    const code = duplicateIds.has(hat.id) || !hat.code?.trim() ? inventoryCode(hat.id) : hat.code;
    const stock_quantity = hat.status === "SOLD" && !hat.inventory_hat_id && hat.stock_quantity === 1 ? 0 : hat.stock_quantity;
    return code !== hat.code || stock_quantity !== hat.stock_quantity
      ? [{ id: hat.id, before: { code: hat.code, stock_quantity: hat.stock_quantity }, after: { code, stock_quantity } }] : [];
  });
  const expenseIds = new Set<string>();
  for (const expense of expenses) {
    if (expenseIds.has(expense.id)) issue("duplicate_expense_id", [expense.id], "Primary key pengeluaran berulang.");
    expenseIds.add(expense.id);
    if (expense.user_id !== workspaceId || !expense.label?.trim() || !validDate(expense.expense_date) || !validRupiah(expense.amount, 1)) issue("invalid_expense", [expense.id], "Workspace, keterangan, tanggal, atau nominal pengeluaran tidak valid.");
  }
  let summary: ReturnType<typeof summarizeFinancialData> | null = null;
  try { summary = summarizeFinancialData(hats.map((hat) => hat.status === "SOLD" && !hat.inventory_hat_id && hat.stock_quantity === 1 ? { ...hat, stock_quantity: 0 } : hat), expenses); }
  catch (error) { issue("financial_data", [], error instanceof Error ? error.message : "Data keuangan tidak valid."); }
  return {
    ok: issues.length === 0, counts: { hats: hats.length, expenses: expenses.length,
      duplicateCodeGroups: duplicates.length, duplicateStockGroups: duplicates.filter((group) => group.filter((hat) => hat.status === "AVAILABLE").length > 1).length,
      legacySales: hats.filter((hat) => hat.status === "SOLD" && !hat.inventory_hat_id).length },
    summary, issues, repairs,
  };
}
