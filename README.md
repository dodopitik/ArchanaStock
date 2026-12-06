# ArchanaStock

Inventory dan laporan penjualan untuk Archana Caps.

## Tech Stack

- Next.js
- React
- Supabase Auth
- Supabase PostgreSQL
- Tailwind CSS

## Environment Variables

Buat `.env.local` dari `.env.example`:

```env
NEXT_PUBLIC_SUPABASE_URL=your_supabase_project_url
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=your_supabase_publishable_key
SUPABASE_SERVICE_ROLE_KEY=your_supabase_service_role_key
```

`SUPABASE_SERVICE_ROLE_KEY` hanya boleh dipasang di server environment seperti `.env.local` dan Vercel Environment Variables. Jangan expose key ini di frontend atau commit key asli ke Git.

## Database

Jalankan SQL migration di Supabase SQL Editor:

```text
supabase/schema.sql
supabase/migrations/20261206_inventory_integrity.sql
```

## Development

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
```

## Kelengkapan laporan dan cadangan

Stok/penjualan dan pengeluaran dibaca per 250 baris memakai cursor ID unik.
Browser mengambil semua halaman, memeriksa ID duplikat, jumlah baris, serta
mengulang pemeriksaan jumlah ke database sebelum menampilkan laporan. Tidak ada
batas total 1.000 baris. Jika koneksi gagal atau jumlah data berubah selama
pemuatan, halaman meminta muat ulang dan tidak menampilkan angka parsial.
Respons data tidak boleh disimpan di cache bersama.

Klien baru memilih API bertahap melalui `paged=1`. GET tanpa parameter tetap
mengambil seluruh halaman di server agar tab versi lama tidak menerima hanya
halaman pertama setelah deployment. Jika respons versi lama terlalu besar,
API meminta muat ulang aplikasi, bukan mengembalikan sebagian data.

Setelah transaksi tersimpan, aplikasi memakai baris hasil penyimpanan dan
memeriksa kenaikan revisi workspace. Jika kenaikannya mencakup perubahan lain
atau transaksi dicoba ulang, aplikasi mengambil data lengkap. Pada database
lama tanpa revisi, stok langsung menampilkan hasil penyimpanan. Dashboard,
keuangan, laporan, dan ekspor memeriksa data lengkap saat dibuka setelah
perubahan. Refresh dan unduh cadangan selalu mengambil data lengkap.
Waktu pemeriksaan tampil di halaman. Batas waktu
pemuatan mengecualikan baris baru yang dibuat setelah pemuatan dimulai; ini bukan
snapshot transaksi PostgreSQL untuk perubahan pada baris lama. Untuk pelaporan
yang konsisten saat kasir menulis bersamaan, migrasi integritas menambahkan revisi
workspace. Setiap perubahan stok/penjualan/pengeluaran menaikkan revisi dalam
transaksi yang sama. Semua halaman dan kedua koleksi harus memiliki revisi yang
sama. Perubahan nominal tanpa perubahan jumlah baris juga terdeteksi. Jika migrasi
belum dipasang, pembacaan lama masih tersedia dengan pemeriksaan jumlah saja;
penjualan, retur, dan penambahan pengeluaran melalui API baru ditolak dengan pesan
migrasi, tanpa kembali ke alur transaksi terpisah.

SKU baru dibuat oleh server dari UUID primary key, dengan format `HT-...`.
Kode yang duplikat telah dipetakan ulang ke UUID tanpa mengubah primary key atau
hubungan `inventory_hat_id`. Setiap baris stok dan penjualan mempunyai kode sendiri;
hubungan ke produk asal menggunakan ID, bukan kesamaan kode. Migrasi memasang
indeks kode unik per workspace, mengisi kode INSERT di database, dan mengunci
perubahan identitas. Kode lama ke kode baru tersimpan dalam cadangan audit lokal.
Hapus stok ditolak jika barang SOLD atau memiliki riwayat penjualan.
Koreksi SOLD dan penghapusan hanya dapat dilakukan Owner melalui API aplikasi.

Owner dapat memilih **Unduh Cadangan Lengkap** untuk menyimpan seluruh data
barang, penjualan, pengeluaran, dan pengaturan pembagian profit di browser itu.
Simpan salinan di lokasi terpisah secara berkala. Cadangan ini tidak mencakup
file foto aslinya, akun/password Supabase, atau pengaturan dari browser lain;
tautan foto tetap tersimpan. Cadangan tidak dipulihkan otomatis.

Pemeriksaan dan cadangan data server juga tersedia melalui CLI:

```bash
npm test
npm run release:check
npm run data:verify -- --owner-id UUID_PEMILIK_WORKSPACE
npm run data:backup -- --owner-id UUID_PEMILIK_WORKSPACE
npm run data:audit -- --owner-id UUID_PEMILIK_WORKSPACE
npm run data:repair -- --owner-id UUID_PEMILIK_WORKSPACE
```

Di Windows PowerShell gunakan `npm.cmd` jika `npm.ps1` tidak meneruskan argumen
setelah `--`. `data:verify` hanya membaca data; `data:backup` menulis JSON baru
ke folder `backups/` yang diabaikan Git. Opsi `--output PATH.json` memilih lokasi
lain dan file yang sudah ada tidak akan ditimpa. CLI tidak dapat membaca
pengaturan pembagian profit yang disimpan di localStorage browser.

`data:audit` membaca seluruh data dan menyimpan hasilnya di `backups/`. Exit code
2 berarti ada masalah integritas. `data:repair` terlebih dahulu menulis cadangan
dan rencana, lalu hanya memperbaiki kode duplikat/kosong dan stok 1 pada penjualan
legacy menjadi 0. Tidak mengubah harga, tanggal, jumlah transaksi, stok AVAILABLE,
atau primary key. Setiap update memeriksa nilai sebelumnya; konflik menghentikan
proses. Jurnal menyimpan ID yang berhasil diperbaiki. Setelah constraint aktif,
duplikat baru ditolak oleh database, bukan diperbaiki diam-diam oleh aplikasi.

## Transaksi database dan audit

Sebelum rilis, jalankan `npm run release:check` dengan konfigurasi server database
tujuan. Pemeriksaan ini hanya membaca versi migrasi dan akses fungsi revisi.
Jika gagal, tahan rilis agar penjualan dan pengeluaran tetap berjalan pada versi
aplikasi yang sedang aktif. Build lokal tetap dapat dilakukan untuk meninjau kode.

Pasang migrasi integritas sebelum memublikasikan kode server ini. Penjualan,
retur, dan penambahan pengeluaran memakai RPC dengan `request_id` UUID. Kunci
yang sama dengan payload sama mengembalikan hasil sebelumnya; payload berbeda
ditolak. Stok dikunci dengan `FOR UPDATE`, sehingga gagal insert/delete tidak
meninggalkan perubahan stok. Setiap penjualan mewakili satu unit; retur legacy
juga mengembalikan tepat satu unit. Koreksi jumlah stok harus menyertakan
`expected_stock_quantity` dari saat form dibuka agar tidak menimpa penjualan baru.

RPC hanya boleh dieksekusi service role dan memeriksa workspace, status akun,
serta hak Owner dari Auth. Browser tidak boleh INSERT/UPDATE/DELETE langsung ke
`hats` atau `expenses`. API memvalidasi harga/tanggal, jenis transaksi, dan hak
akses. Admin tidak boleh mengubah akun Owner atau menaikkan dirinya menjadi Owner.

`inventory_audit_log` mencatat nilai sebelum/sesudah setiap perubahan hats dan
expenses. RPC transaksi mencatat actor; perubahan lewat query service role biasa
dapat memiliki actor kosong. Log ini bukan arsip yang kebal terhadap administrator
database. `inventory_operations` menyimpan hasil transaksi untuk idempotensi;
jangan menghapusnya selama request lama masih dapat dikirim ulang.

Laba bersih = omzet − modal barang terjual − biaya operasional. Owner draw bukan
biaya operasional; talangan bukan omzet; transfer tabungan bukan laba. Angka
"Laba Setelah Owner Draw" adalah laba tersisa, bukan saldo bank. Estimasi kas
mengasumsikan kas awal 0 dan stok awal dibiayai modal awal. Pengembalian talangan
mengurangi utang, sehingga nilai bersih = total aset − sisa talangan.

Riwayat persentase alokasi masih tersimpan di browser dan belum disinkronkan
antarperangkat/workspace. Penyimpanan terakhir pada tanggal sama berlaku untuk
seluruh penjualan bertanggal itu. Nominal laba total tidak bergantung pengaturan
ini, tetapi alokasi dompet dapat berbeda. Persediaan fisik, saldo bank, ongkos/
potongan marketplace, piutang pencairan, kehilangan stok, dan riwayat restock yang
diubah lewat koreksi perlu dicocokkan dengan bukti sumber. Backup terjadwal dan
pemulihan penuh tetap harus disiapkan terpisah.
