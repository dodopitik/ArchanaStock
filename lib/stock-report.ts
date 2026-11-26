export type StockReportHat = {
  code: string;
  name: string;
  costPrice: number;
  stockQuantity: number;
  status: "AVAILABLE" | "SOLD";
  soldPrice: number | null;
  platform: string;
  boughtAt: string;
  soldAt: string | null;
};

function dateValue(date: string | null): number | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const value = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(value) && new Date(value).toISOString().slice(0, 10) === date ? value : null;
}

export function stockDuration(start: string, end: string | null): number | null {
  const from = dateValue(start);
  const to = dateValue(end);
  if (from === null || to === null || to < from) return null;
  return (to - from) / 86400000;
}

function csvCell(value: string | number | null): string {
  let text = value === null ? "" : String(value);
  // Spreadsheet programs may interpret user-entered text as a formula.
  if (typeof value === "string" && /^[\s\u0000-\u001f]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function createStockReport(hats: StockReportHat[], today: string): string {
  const items = hats.filter((hat) => hat.status === "SOLD" || (hat.status === "AVAILABLE" && hat.stockQuantity > 0));
  const available = items.filter((hat) => hat.status === "AVAILABLE");
  const sold = items.filter((hat) => hat.status === "SOLD");
  const sum = (numbers: number[]) => numbers.reduce((total, number) => total + number, 0);
  const availableUnits = sum(available.map((hat) => hat.stockQuantity));
  const revenue = sum(sold.map((hat) => hat.soldPrice || 0));
  const profit = sum(sold.map((hat) => (hat.soldPrice || 0) - hat.costPrice));
  const durations = sold.map((hat) => stockDuration(hat.boughtAt, hat.soldAt)).filter((duration): duration is number => duration !== null);
  const rows: (string | number | null)[][] = [
    ["LAPORAN STOK & PENJUALAN"],
    ["Tanggal laporan", today],
    [],
    ["RINGKASAN", "Nilai (Rp)", "Satuan", "Keterangan"],
    ["Stok tersedia", availableUnits, "Unit", `${available.length} produk`],
    ["Nilai modal stok", sum(available.map((hat) => hat.costPrice * hat.stockQuantity)), "Rp", "Total modal barang tersisa"],
    ["Stok mandek (>60 hari)", sum(available.filter((hat) => (stockDuration(hat.boughtAt, today) ?? 0) > 60).map((hat) => hat.stockQuantity)), "Unit", "Kandidat evaluasi / promosi"],
    ["Total terjual", sold.length, "Unit", `${sold.filter((hat) => (stockDuration(hat.boughtAt, hat.soldAt) ?? 999) <= 30).length} unit terjual dalam 0-30 hari`],
    ["Omzet penjualan", revenue, "Rp", "Total harga jual tercatat"],
    ["Laba kotor", profit, "Rp", "Omzet dikurangi modal barang"],
    ["Rata-rata durasi jual", durations.length ? Math.round(sum(durations) / durations.length) : null, "Hari", "Penjualan dengan tanggal lengkap"],
    [],
    ["DETAIL BARANG"],
    ["No", "Status", "Kode", "Nama barang", "Unit", "Tanggal masuk", "Tanggal laku", "Durasi (hari)", "Kategori", "Modal/unit (Rp)", "Harga jual (Rp)", "Laba kotor (Rp)", "Platform"],
  ];
  const ordered = [...items].sort((a, b) => {
    if (a.status !== b.status) return a.status === "AVAILABLE" ? -1 : 1;
    const aDuration = stockDuration(a.boughtAt, a.status === "SOLD" ? a.soldAt : today);
    const bDuration = stockDuration(b.boughtAt, b.status === "SOLD" ? b.soldAt : today);
    return (bDuration ?? -1) - (aDuration ?? -1) || a.code.localeCompare(b.code);
  });
  for (const [index, hat] of ordered.entries()) {
    const sold = hat.status === "SOLD";
    const duration = stockDuration(hat.boughtAt, sold ? hat.soldAt : today);
    const category = duration === null ? "Periksa tanggal" : duration <= 30 ? (sold ? "Cepat terjual" : "Stok baru") : duration <= 60 ? (sold ? "Terjual sedang" : "Perlu dipantau") : (sold ? "Lambat terjual" : "Stok lama / mandek");
    rows.push([index + 1, sold ? "Terjual" : "Tersedia", hat.code, hat.name, sold ? 1 : hat.stockQuantity, hat.boughtAt, sold ? hat.soldAt : null, duration, category, hat.costPrice, sold ? hat.soldPrice : null, sold && hat.soldPrice !== null ? hat.soldPrice - hat.costPrice : null, sold ? hat.platform : ""]);
  }
  rows.push([], ["CATATAN"], ["Umur stok", "Baru: 0-30 hari | Perlu dipantau: 31-60 hari | Mandek: lebih dari 60 hari"], ["Sumber tanggal", "Tanggal masuk adalah tanggal pembelian. Riwayat penambahan stok terpisah belum tersedia."], ["Durasi kosong", "Tanggal tidak tersedia atau tanggal laku lebih awal dari tanggal masuk."], ["Laba kotor", "Harga jual dikurangi modal; belum termasuk biaya operasional."]);
  return "\ufeff" + rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}
