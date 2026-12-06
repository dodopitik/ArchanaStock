# Audit integritas stok penjualan dan keuangan

Audit 6 Desember 2026 mencakup kode aplikasi dan validasi data Supabase. Kode
berulang serta stok pada penjualan legacy sudah dinormalkan tanpa mengubah primary
key, hubungan produk, atau nominal keuangan. Rincian transaksi, total keuangan,
dan pemetaan kode lama/baru tersimpan lokal di `backups/`, yang diabaikan Git.

## Status rilis

Server ini memerlukan `supabase/migrations/20261206_inventory_integrity.sql`.
Migrasi harus berhasil dipasang sebelum rilis. Tanpanya, API transaksi baru
mengembalikan 503; tidak kembali ke alur perubahan stok dan penjualan terpisah.

`npm run release:check` hanya membaca database dan menolak rilis apabila migrasi
hilang, versi berbeda, atau fungsi revisi tidak dapat diakses. Build lokal yang
lulus tidak membuktikan kesiapan database produksi.

## Temuan dan perbaikan

| Temuan | Perbaikan |
| --- | --- |
| Kode berulang dan kode SOLD menyalin stok | Kode setiap baris dari UUID, indeks unik per workspace, identitas tidak dapat diedit |
| Penjualan dan pengurangan stok terpisah | RPC PostgreSQL dengan row lock dan rollback transaksi |
| Retur menambah stok sebelum delete berhasil | Retur atomik, urutan kunci konsisten, pengembalian tepat satu unit |
| Retry transaksi mencatat penjualan/pengeluaran lagi | Request UUID dan hasil tersimpan; kunci sama dengan payload berbeda ditolak |
| Form stok lama menimpa penjualan baru | Nilai stok awal wajib cocok, UPDATE memakai compare-and-set |
| Hapus stok dapat menghilangkan hubungan penjualan | Row lock, pemeriksaan riwayat, foreign key RESTRICT |
| Input nominal, jumlah, tanggal, atau jenis tidak valid | Validasi JSON, rupiah bulat, nama, jenis, dan urutan tanggal |
| Perubahan nominal dengan jumlah baris tetap | Revisi workspace diperiksa antar-halaman dan antar-koleksi |
| Penulisan browser melewati aturan API | Migrasi membatasi penulisan langsung dan eksekusi RPC |
| Admin dapat mengubah Owner atau menaikkan hak sendiri | Validasi role dan perlindungan akun Owner |
| Role kosong menghasilkan SQL NULL | Pemeriksaan hak memakai boolean eksplisit dan menolak identitas kosong |
| “Sisa Kas” sebenarnya laba setelah owner draw | Label layar dan cetakan menjadi “Laba Setelah Owner Draw” |
| Pelunasan talangan salah mengurangi nilai bersih | Nilai bersih = total aset dikurangi sisa talangan |
| Konfigurasi tanggal sama memilih simpanan pertama | Simpanan terakhir menang; persentase dan tanggal divalidasi |
| Tanggal bergantung zona hosting | Tanggal default server memakai Asia/Jakarta |
| Dependensi rentan | Pembaruan kompatibel diikuti pemeriksaan dependensi |

## Validasi

Test meliputi autentikasi/workspace, eskalasi Owner, input tidak valid, koreksi
stok lama, pagination lebih dari 10.000 baris, CSV, dan perubahan revisi.
Perhitungan keuangan diuji untuk laba/rugi, operasional, talangan/pelunasan,
owner draw, transfer tabungan, rekonsiliasi unit/modal, dan pembulatan.

PostgreSQL lokal melalui PGlite menguji migrasi dua kali, constraint, idempotensi,
role kosong, retur legacy, audit, dan revisi. Kegagalan insert setelah pengurangan
stok dan kegagalan delete setelah penambahan stok harus membatalkan perubahan.
Pemeriksaan rilis diuji terhadap migrasi hilang/berbeda, izin gagal, serta database
siap tanpa membuat transaksi bisnis percobaan. Migrasi juga telah diuji pada
salinan lokal data; nominal dan jumlah unit/baris diperiksa sebelum/sesudah.

PGlite memakai satu koneksi. Permintaan bersaing melalui antreannya bukan uji
beban PostgreSQL multi-koneksi. Build, lint, dan audit dependensi melengkapi test;
hasilnya tidak menggantikan prasyarat migrasi produksi.

## Batas pencocokan

Laba setelah operasional dihitung dari omzet tercatat dikurangi modal barang
terjual dan biaya operasional tercatat. Owner draw bukan biaya operasional,
talangan bukan omzet, dan transfer tabungan bukan laba.

Kas merupakan estimasi dengan asumsi kas awal nol dan stok awal dibiayai modal
awal. Stok fisik, bank, potongan/pencairan marketplace, piutang, serta transaksi
yang belum diinput tetap memerlukan bukti sumber. Riwayat pembelian/penyesuaian
sebelum log terpasang tidak dapat direkonstruksi secara pasti.

Persentase alokasi dompet masih disimpan di browser, belum disinkronkan atau
dipisahkan per workspace. Alokasi dapat berbeda antarperangkat/akun; laba total
tidak bergantung persentase ini. Sinkronisasi konfigurasi, ledger pembelian/
penyesuaian, saldo awal eksplisit, dan backup terjadwal tetap merupakan pekerjaan
lanjutan. Audit ini tidak menyatakan saldo fisik/bank sudah seluruhnya cocok.
