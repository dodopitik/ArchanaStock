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

Setelah transaksi tersimpan, data dimuat ulang. Perubahan dari perangkat lain
terlihat setelah Refresh. Waktu pemeriksaan tampil di halaman. Batas waktu
pemuatan mengecualikan baris baru yang dibuat setelah pemuatan dimulai; ini bukan
snapshot transaksi PostgreSQL untuk perubahan pada baris lama. Untuk pelaporan
yang harus konsisten pada tingkat transaksi saat banyak kasir menulis bersamaan,
langkah berikutnya adalah agregat/snapshot dan penjualan/retur atomik di database.

SKU baru dibuat oleh server dari UUID primary key, dengan format `HT-...`.
SKU lama tidak diganti otomatis karena sebagian sudah dipakai dalam bukti
transaksi. Baris SOLD memang berbagi SKU dengan stok asal: jangan memasang
constraint unik SKU pada seluruh tabel hats atau menghapus transaksi berdasarkan
SKU saja. Hapus stok ditolak jika barang SOLD atau memiliki riwayat penjualan.
Koreksi SOLD dan penghapusan hanya dapat dilakukan Owner melalui API aplikasi.

Owner dapat memilih **Unduh Cadangan Lengkap** untuk menyimpan seluruh data
barang, penjualan, pengeluaran, dan pengaturan pembagian profit di browser itu.
Simpan salinan di lokasi terpisah secara berkala. Cadangan ini tidak mencakup
file foto aslinya, akun/password Supabase, atau pengaturan dari browser lain;
tautan foto tetap tersimpan. Cadangan tidak dipulihkan otomatis.

Pemeriksaan dan cadangan data server juga tersedia melalui CLI:

```bash
npm test
npm run data:verify -- --owner-id UUID_PEMILIK_WORKSPACE
npm run data:backup -- --owner-id UUID_PEMILIK_WORKSPACE
```

Di Windows PowerShell gunakan `npm.cmd` jika `npm.ps1` tidak meneruskan argumen
setelah `--`. `data:verify` hanya membaca data; `data:backup` menulis JSON baru
ke folder `backups/` yang diabaikan Git. Opsi `--output PATH.json` memilih lokasi
lain dan file yang sudah ada tidak akan ditimpa. CLI tidak dapat membaca
pengaturan pembagian profit yang disimpan di localStorage browser.

Tidak ada migrasi skema yang diperlukan untuk perbaikan ini. Log audit permanen,
retensi backup terjadwal, pembatasan perubahan langsung melalui RLS, dan transaksi
database atomik tetap membutuhkan pengaturan/migrasi tersendiri; perlindungan API
di atas tidak menggantikan audit database atau backup bawaan Supabase.
