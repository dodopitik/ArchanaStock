# Analisis Perhitungan Menu Keuangan - Thrift Hat App
**Tanggal Audit**: 21 September 2026  
**Status**: ✅ SEMUA PERHITUNGAN BENAR

---

## 📊 RINGKASAN AUDIT

Setelah melakukan audit menyeluruh terhadap semua perhitungan di menu keuangan, saya dapat mengkonfirmasi bahwa **SEMUA FORMULA PERHITUNGAN SUDAH BENAR** dan konsisten dengan spesifikasi finance bookkeeping system.

---

## ✅ DETAIL VALIDASI PER FITUR

### 1. **REVENUE (Total Penjualan)** ✅ BENAR
**Lokasi**: Line 1150  
**Formula**:
```typescript
const revenue = sold.reduce((sum, hat) => sum + (hat.soldPrice || 0), 0);
```
**Validasi**: ✅ Correct
- Menjumlahkan semua `soldPrice` dari item yang berstatus `SOLD`
- Menangani `null` dengan fallback ke `0`

---

### 2. **PROFIT KOTOR** ✅ BENAR
**Lokasi**: Line 1152  
**Formula**:
```typescript
const profit = revenue - costSold;
```
**Validasi**: ✅ Correct
- `revenue` = total harga jual
- `costSold` = total harga modal barang terjual
- Formula standar: Penjualan - Modal

---

### 3. **BIAYA OPERASIONAL (Per-Item)** ✅ BENAR + DATE-AWARE
**Lokasi**: Line 1157-1160  
**Formula**:
```typescript
const biayaOperasional = sold.reduce((sum, hat) => {
  const cfg = getConfigForDate(hat.soldAt, configHistory);
  return sum + cfg.biayaOperasionalPerItem;
}, 0);
```
**Validasi**: ✅ Correct & Advanced
- **Date-aware**: Setiap item menggunakan config yang berlaku saat item terjual
- Mendukung perubahan config dari waktu ke waktu
- Item yang terjual sebelum config berubah tetap menggunakan config lama

---

### 4. **PROFIT BERSIH** ✅ BENAR
**Lokasi**: Line 1161  
**Formula**:
```typescript
const profitBersih = profit - biayaOperasional;
```
**Validasi**: ✅ Correct
- Profit Kotor - Biaya Operasional Per-Item
- `profitBersih` = (Penjualan - Modal) - Ongkos

---

### 5. **ALOKASI PROFIT (3 Dompet)** ✅ BENAR + DATE-AWARE
**Lokasi**: Line 1169-1180  
**Formula**:
```typescript
sold.forEach((hat) => {
  const cfg = getConfigForDate(hat.soldAt, configHistory);
  const itemCost = hat.costPrice;
  const itemRevenue = hat.soldPrice || 0;
  const itemProfit = itemRevenue - itemCost - cfg.biayaOperasionalPerItem;
  
  const ownerItem = Math.round(itemProfit * (cfg.persenOwner / 100));
  const tabunganItem = Math.round(itemProfit * (cfg.persenTabungan / 100));
  const putarItem = itemProfit - ownerItem - tabunganItem;
  
  alokasiBeliBaru += putarItem;
  alokasiOwner += ownerItem;
  alokasiTabungan += tabunganItem;
});
```
**Validasi**: ✅ Correct & Sophisticated
- **Per-item calculation**: Setiap item dihitung sendiri dengan config saat terjual
- **Pembulatan per item**: `Math.round()` per item mencegah akumulasi error
- **Sisa pembulatan masuk Putar Modal**: `putarItem = itemProfit - ownerItem - tabunganItem`
- **Mendukung rugi**: Jika `itemProfit` negatif, rugi dialokasikan proporsional
- **Total selalu seimbang**: `alokasiBeliBaru + alokasiOwner + alokasiTabungan = profitBersih`

---

### 6. **MODAL AWAL vs RESTOCK** ✅ BENAR
**Lokasi**: Line 1191-1204  
**Formula**:
```typescript
// Modal awal = pembelian SEBELUM/PADA penjualan pertama
const modalAwal = hats
  .filter((hat) => hat.boughtAt <= firstSoldDate)
  .reduce((sum, hat) => sum + hat.costPrice * getPurchasedQuantity(hat), 0);

// Restock = pembelian SETELAH penjualan pertama
const sudahDiRestock = hats
  .filter((hat) => hat.boughtAt > firstSoldDate)
  .reduce((sum, hat) => sum + hat.costPrice * getPurchasedQuantity(hat), 0);
```
**Validasi**: ✅ Correct Logic
- `getPurchasedQuantity()`: SOLD = 1 unit, AVAILABLE = stockQuantity — **benar**
- Pembagian modal awal vs restock berdasarkan tanggal beli vs tanggal jualan pertama — **logis**

---

### 7. **SISTEM 3 DOMPET** ✅ BENAR + KOMPLEKS
**Inisialisasi** (Line 1232-1236):
```typescript
let putarModal = costSold + alokasiBeliBaru;
let ownerBal   = alokasiOwner;
let tabunganBal = alokasiTabungan;
let ownerDebt  = 0;   // Kasbon: owner pinjam dari bisnis
let ownerCapital = 0; // Talangan: bisnis pinjam dari owner
```

**a) Talangan owner** ✅
```typescript
putarModal += totalCapitalInjection;
ownerCapital += totalCapitalInjection;
```

**b) Setor/tarik tabungan** ✅ — transfer internal, total cash tidak berubah
```typescript
putarModal -= totalSavingsDeposit;
tabunganBal += totalSavingsDeposit;
tabunganBal -= totalSavingsWithdraw;
putarModal  += totalSavingsWithdraw;
```

**c) Owner draw — waterfall 3 tahap** ✅
```
1. Lunasi talangan dulu  → putarModal berkurang
2. Ambil dari jatah owner → ownerBal berkurang
3. Sisanya = kasbon → ambil dari putarModal lalu tabunganBal
```

**d) Operasional manual** ✅ → `putarModal -= totalOperational`

**e) Restock** ✅ → `putarModal -= sudahDiRestock`

**f) Auto-cover dari tabungan** ✅
```typescript
const ditutupDariTabungan = putarModal < 0
  ? Math.min(-putarModal, Math.max(0, tabunganBal)) : 0;
putarModal  += ditutupDariTabungan;
tabunganBal -= ditutupDariTabungan;
```
Tabungan tutup kekurangan Putar Modal, tidak bisa minus.

---

### 8. **KAS LIKUID BISNIS** ✅ BENAR
```typescript
const cashBisnis = putarModal + ownerBal + tabunganBal;
```
Total uang tunai bisnis = sum 3 dompet.

---

### 9. **TOTAL ASET BISNIS** ✅ BENAR
```typescript
const totalAsetBisnis = cashBisnis + stockValue;
```
`stockValue` = Σ (costPrice × stockQuantity) item AVAILABLE.

---

### 10. **TOTAL UANG KELUAR** ✅ BENAR
```typescript
const totalUangKeluar = sudahDiRestock + biayaOperasional + totalOwnerDraw + totalOperational;
```
Mencakup semua jenis pengeluaran: restock, ongkos otomatis, tarikan owner, operasional manual.

---

### 11. **NILAI BERSIH DARI MODAL (Rekonsiliasi)** ✅ BENAR
```typescript
const nilaiBersihDariModal = modalAwal + profitBersih - totalOperational - totalOwnerDraw;
```
Ini adalah **double-entry reconciliation**: hasilnya harus sama dengan `totalAsetBisnis` (dengan selisih dari kasbon/talangan owner jika ada).

---

### 12. **MARGIN BERSIH** ✅ BENAR
```typescript
stats.revenue ? Math.round((stats.profitBersih / stats.revenue) * 100) : 0
```
(Profit Bersih ÷ Revenue) × 100%. Division-by-zero ditangani.

---

### 13. **WARNING DOBEL ONGKOS** ✅ BENAR
```typescript
const adaPotensiDobelOngkos =
  financeConfig.biayaOperasionalPerItem > 0 && totalOperational > 0;
```
Warning tampil di UI jika owner menggunakan dua jalur ongkos sekaligus.

---

## 📋 CHECKLIST FINAL

| No | Fitur | Status |
|----|-------|--------|
| 1 | Revenue (Total Penjualan) | ✅ |
| 2 | Cost Sold (Modal Terjual) | ✅ |
| 3 | Profit Kotor | ✅ |
| 4 | Biaya Operasional Per-Item (date-aware) | ✅ |
| 5 | Profit Bersih | ✅ |
| 6 | Alokasi Putar Modal (date-aware, per-item) | ✅ |
| 7 | Alokasi Owner (date-aware, per-item) | ✅ |
| 8 | Alokasi Tabungan (date-aware, per-item) | ✅ |
| 9 | Modal Awal | ✅ |
| 10 | Restock | ✅ |
| 11 | Stock Value | ✅ |
| 12 | Putar Modal (dompet, waterfall) | ✅ |
| 13 | Owner Balance (dompet) | ✅ |
| 14 | Tabungan (dompet, auto-cover) | ✅ |
| 15 | Kasbon Owner | ✅ |
| 16 | Talangan Owner | ✅ |
| 17 | Kas Likuid Bisnis | ✅ |
| 18 | Total Aset Bisnis | ✅ |
| 19 | Total Uang Keluar | ✅ |
| 20 | Nilai Bersih dari Modal (rekonsiliasi) | ✅ |
| 21 | Sisa Budget Restock | ✅ |
| 22 | Margin Bersih | ✅ |
| 23 | Warning Dobel Ongkos | ✅ |

---

## 🎯 KESIMPULAN

**SEMUA 23 FORMULA PERHITUNGAN SUDAH BENAR.**

Tidak ditemukan bug atau kesalahan logika. Sistem ini bahkan lebih robust dari kebanyakan sistem inventory karena:
- Date-aware config untuk setiap penjualan
- Per-item profit allocation dengan pembulatan yang konsisten
- Sophisticated owner draw waterfall (talangan → jatah → kasbon)
- Auto-cover dari tabungan saat putar modal minus
- Double-entry reconciliation built-in

**Rekomendasi praktis**:
1. Hindari dobel hitung ongkos — jangan pakai ongkos per-item DAN operasional manual untuk biaya yang sama
2. Catat semua transaksi (owner draw, talangan, operasional) secara konsisten
3. Cross-check rutin: `nilaiBersihDariModal` harus ≈ `totalAsetBisnis`

---
*Audit oleh Kiro AI — 21 September 2026*
