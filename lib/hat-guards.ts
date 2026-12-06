export function validRupiah(value: unknown, minimum = 0) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= 2147483647;
}

export function validDate(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function validateHatCorrection(status: string, updates: Record<string, unknown>, owner: boolean, boughtAt?: string) {
  if ("status" in updates) return "Gunakan aksi penjualan atau retur untuk mengubah status barang.";
  if (status === "SOLD" && !owner) return "Hanya Owner yang bisa mengubah laporan SOLD.";
  if (status !== "SOLD" && ("sold_price" in updates || "sold_at" in updates)) return "Catat penjualan melalui aksi SELL.";
  if (status === "SOLD" && "stock_quantity" in updates) return "Stok penjualan tidak boleh diubah. Gunakan retur.";
  if ("cost_price" in updates && !validRupiah(updates.cost_price, 1)) return "Harga modal harus bilangan rupiah bulat lebih dari 0.";
  if ("sold_price" in updates && !validRupiah(updates.sold_price, 1)) return "Harga jual harus bilangan rupiah bulat lebih dari 0.";
  if ("sold_at" in updates && !validDate(updates.sold_at)) return "Tanggal jual tidak valid.";
  if (boughtAt && typeof updates.sold_at === "string" && updates.sold_at < boughtAt) return "Tanggal jual tidak boleh mendahului tanggal beli.";
  if ("name" in updates && (typeof updates.name !== "string" || !updates.name.trim())) return "Nama barang wajib diisi.";
  if ("platform" in updates && typeof updates.platform !== "string") return "Platform tidak valid.";
  if ("image_url" in updates && updates.image_url !== null && typeof updates.image_url !== "string") return "URL foto tidak valid.";
  return null;
}
