import { getConfigForDate, type FinanceConfigEntry } from "./finance-config";
export type BusinessHat = { status: string; costPrice: number; stockQuantity: number; soldPrice: number | null; boughtAt: string; soldAt: string | null };
export type BusinessExpense = { type: string; amount: number };
export function getPurchasedQuantity(hat: BusinessHat) { return hat.status === "SOLD" ? 1 : hat.stockQuantity; }
/** Positions reconstructed from recorded purchases; opening cash and physical stock require separate reconciliation. */
export function summarizeBusinessFinance(hats: BusinessHat[], expenses: BusinessExpense[], configHistory: FinanceConfigEntry[]) {
  const available = hats.filter((hat) => hat.status === "AVAILABLE");
  const sold = hats.filter((hat) => hat.status === "SOLD");
  const revenue = sold.reduce((sum, hat) => sum + (hat.soldPrice || 0), 0);
  const costSold = sold.reduce((sum, hat) => sum + hat.costPrice, 0);
  const profit = revenue - costSold;
  const availableCount = available.reduce((sum, hat) => sum + hat.stockQuantity, 0);
  const stockValue = available.reduce((sum, hat) => sum + hat.costPrice * hat.stockQuantity, 0);

  // Finance allocation: profit penuh tiap transaksi memakai persentase yang aktif saat terjual.
  // Profit maupun rugi dialokasikan proporsional. Sisa pembulatan masuk Putar Modal.
  let alokasiBeliBaru = 0;
  let alokasiOwner = 0;
  let alokasiTabungan = 0;
  sold.forEach((hat) => {
    const cfg = getConfigForDate(hat.soldAt, configHistory);
    const itemCost = hat.costPrice;
    const itemRevenue = hat.soldPrice || 0;
    const itemProfit = itemRevenue - itemCost;
    const ownerItem = Math.round(itemProfit * (cfg.persenOwner / 100));
    const tabunganItem = Math.round(itemProfit * (cfg.persenTabungan / 100));
    const putarItem = itemProfit - ownerItem - tabunganItem;
    alokasiBeliBaru += putarItem;
    alokasiOwner += ownerItem;
    alokasiTabungan += tabunganItem;
  });

  // Expenses manual
  const totalOwnerDraw = expenses.filter((e) => e.type === "owner_draw").reduce((sum, e) => sum + e.amount, 0);
  const totalOperational = expenses.filter((e) => e.type === "operational").reduce((sum, e) => sum + e.amount, 0);
  const totalCapitalInjection = expenses.filter((e) => e.type === "owner_capital").reduce((sum, e) => sum + e.amount, 0);
  const totalSavingsDeposit = expenses.filter((e) => e.type === "savings_deposit").reduce((sum, e) => sum + e.amount, 0);
  const totalSavingsWithdraw = expenses.filter((e) => e.type === "savings_withdraw").reduce((sum, e) => sum + e.amount, 0);
  const profitBersih = profit - totalOperational;

  // Restock budget: modal barang terjual + 70% profit bersih
  const soldWithDates = sold.filter((hat) => hat.soldAt);
  const firstSoldDate = soldWithDates.length
    ? soldWithDates.reduce((earliest, hat) => (hat.soldAt! < earliest ? hat.soldAt! : earliest), soldWithDates[0].soldAt!)
    : null;

  // sudahDiRestock = seluruh unit yang dibeli setelah jualan pertama.
  // Row SOLD memiliki stockQuantity 0, tetapi tetap mewakili satu unit yang pernah dibeli.
  const sudahDiRestock = firstSoldDate
    ? hats.filter((hat) => hat.boughtAt > firstSoldDate).reduce((sum, hat) => sum + hat.costPrice * getPurchasedQuantity(hat), 0)
    : 0;

  // Modal awal = total modal seluruh unit yang dibeli SEBELUM/PADA penjualan pertama.
  const modalAwal = firstSoldDate
    ? hats.filter((hat) => hat.boughtAt <= firstSoldDate).reduce((sum, hat) => sum + hat.costPrice * getPurchasedQuantity(hat), 0)
    : hats.reduce((sum, hat) => sum + hat.costPrice * getPurchasedQuantity(hat), 0);

  const summarizePurchaseGroup = (items: BusinessHat[]) => ({
    purchased: items.reduce((sum, hat) => sum + getPurchasedQuantity(hat), 0),
    sold: items.filter((hat) => hat.status === "SOLD").length,
    available: items
      .filter((hat) => hat.status === "AVAILABLE")
      .reduce((sum, hat) => sum + hat.stockQuantity, 0),
    value: items.reduce((sum, hat) => sum + hat.costPrice * getPurchasedQuantity(hat), 0),
  });
  const modalAwalSummary = summarizePurchaseGroup(
    firstSoldDate ? hats.filter((hat) => hat.boughtAt <= firstSoldDate) : hats,
  );
  const restockSummary = summarizePurchaseGroup(
    firstSoldDate ? hats.filter((hat) => hat.boughtAt > firstSoldDate) : [],
  );
  const totalPurchaseSummary = {
    purchased: modalAwalSummary.purchased + restockSummary.purchased,
    sold: modalAwalSummary.sold + restockSummary.sold,
    available: modalAwalSummary.available + restockSummary.available,
    value: modalAwalSummary.value + restockSummary.value,
  };

  const budgetRestock = costSold + alokasiBeliBaru;

  // ===== Model dompet bersaldo nyata =====
  // Tiga dompet: Putar Modal (operasional/restock), Owner (jatah profit), Tabungan.
  // Plus dua posisi owner: Kasbon (owner utang ke bisnis) & Talangan (bisnis utang ke owner).
  let putarModal = costSold + alokasiBeliBaru; // modal terjual balik + jatah putar modal
  let ownerBal = alokasiOwner;
  let tabunganBal = alokasiTabungan;
  let ownerDebt = 0; // Kasbon: owner pinjam dari bisnis
  let ownerCapital = 0; // Talangan: bisnis pinjam dari owner

  // 1) Talangan owner (suntik modal pribadi): uang masuk ke Putar Modal, bisnis berutang ke owner.
  putarModal += totalCapitalInjection;
  ownerCapital += totalCapitalInjection;

  // 2) Setor/tarik tabungan: transfer internal Putar Modal <-> Tabungan.
  putarModal -= totalSavingsDeposit;
  tabunganBal += totalSavingsDeposit;
  tabunganBal -= totalSavingsWithdraw;
  putarModal += totalSavingsWithdraw;

  // 3) Owner draw: lunasi talangan dulu, lalu ambil jatah owner, sisanya jadi kasbon.
  let drawLeft = totalOwnerDraw;
  const repayTalangan = Math.min(drawLeft, ownerCapital);
  ownerCapital -= repayTalangan;
  putarModal -= repayTalangan; // bisnis bayar balik uang yang ditalangi owner
  drawLeft -= repayTalangan;

  const fromOwnerShare = Math.min(drawLeft, Math.max(0, ownerBal));
  ownerBal -= fromOwnerShare;
  drawLeft -= fromOwnerShare;

  let kasbonFromPutar = 0;
  let kasbonFromTabungan = 0;
  if (drawLeft > 0) {
    // Kelebihan tarik = kasbon. Dipinjam dari Putar Modal dulu, lalu Tabungan.
    ownerDebt += drawLeft;
    kasbonFromPutar = Math.min(drawLeft, Math.max(0, putarModal));
    putarModal -= kasbonFromPutar;
    kasbonFromTabungan = drawLeft - kasbonFromPutar;
    tabunganBal -= kasbonFromTabungan;
  }

  // Total owner draw yang membebani dompet Putar Modal (untuk breakdown).
  const ownerDrawDariPutar = repayTalangan + kasbonFromPutar;

  // 4) Pengeluaran operasional manual: keluar dari Putar Modal.
  putarModal -= totalOperational;

  // 5) Restock barang baru (setelah jualan pertama): keluar dari Putar Modal.
  putarModal -= sudahDiRestock;

  // Kalau Putar Modal jebol (minus), tutup dari Tabungan — tapi Tabungan cuma sampai 0,
  // tidak boleh minus. Sisa kekurangan dibiarkan di Putar Modal (minus).
  const ditutupDariTabungan = putarModal < 0 ? Math.min(-putarModal, Math.max(0, tabunganBal)) : 0;
  putarModal += ditutupDariTabungan;
  tabunganBal -= ditutupDariTabungan;

  const cashBisnis = putarModal + ownerBal + tabunganBal;
  const totalAsetBisnis = cashBisnis + stockValue;
  const totalUangKeluar = sudahDiRestock + totalOwnerDraw + totalOperational;
  const nilaiBersihDariModal = totalAsetBisnis - ownerCapital;
  const sisaBudgetRestock = putarModal; // sisa dana yang benar-benar ada untuk restock
  const kelebihanTarik = ownerDebt; // kompat lama: kasbon owner

  return {
    available: availableCount, sold: sold.length, revenue, profit, profitBersih,
    stockValue, costSold, alokasiBeliBaru, alokasiOwner, alokasiTabungan,
    budgetRestock, sudahDiRestock, sisaBudgetRestock, kelebihanTarik, modalAwal,
    totalOwnerDraw, totalOperational, totalCapitalInjection, totalSavingsDeposit, totalSavingsWithdraw,
    putarModal, ownerBal, tabunganBal, ownerDebt, ownerCapital, cashBisnis, totalAsetBisnis,
    totalUangKeluar, nilaiBersihDariModal,
    modalAwalSummary, restockSummary, totalPurchaseSummary,
    ownerDrawDariPutar, ditutupDariTabungan,
  };

}
