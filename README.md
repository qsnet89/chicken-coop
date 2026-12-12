# Panel Chicken Coop — Cloudflare Workers

Folder ini berisi dashboard statis dan API Worker untuk memantau ESP32 serta mengantrekan kontrol. Status perangkat dan antrean disimpan permanen di Cloudflare D1; Worker tidak mengandalkan filesystem lokal.

## Deploy ke Cloudflare

Perlu Node.js versi LTS/npm, akun Cloudflare, dan akses ke zone `ta-reza.site.je` jika ingin memakai domain tersebut. Buka PowerShell di folder proyek lalu jalankan:

   ```powershell
   Set-Location "C:\Users\user\Documents\PlatformIO\Projects\Reza TA\chicken-coop"
   ```

1. Login ke akun Cloudflare. Peramban akan terbuka untuk otorisasi Wrangler:

   ```powershell
   npx wrangler@latest login
   ```

2. Buat database D1:

   ```powershell
   npx wrangler@latest d1 create chicken-coop-state
   ```

3. Dari hasil perintah, salin nilai `database_id` ke field `"database_id"` dalam `wrangler.jsonc`, menggantikan `REPLACE_WITH_D1_DATABASE_ID`. Simpan file tersebut.

4. Buat tabel D1 dengan migrasi proyek:

   ```powershell
   npx wrangler@latest d1 migrations apply chicken-coop-state --remote
   ```

5. Deploy Worker dan aset website:

   ```powershell
   npx wrangler@latest deploy
   ```

   Setelah selesai, catat URL `*.workers.dev` yang ditampilkan. Dashboard bisa dibuka di URL itu; endpoint perangkat belum aktif sampai secret dipasang.

6. Tambahkan secret token perangkat. Masukkan token yang sama dengan `COOP_DEVICE_TOKEN` pada firmware saat Wrangler meminta input. Jangan menaruh token di source, command line, atau dashboard:

   ```powershell
   npx wrangler@latest secret put COOP_DEVICE_TOKEN
   ```

   Perintah ini menerapkan konfigurasi secret ke Worker. Deploy ulang untuk memastikan versi terbaru aktif:

   ```powershell
   npx wrangler@latest deploy
   ```

7. (Opsional, untuk mempertahankan URL firmware sekarang.) Di Cloudflare Dashboard buka **Workers & Pages → chicken-coop-panel → Settings → Domains & Routes → Add → Custom Domain**, lalu tambahkan `ta-reza.site.je`. Zone domain harus dikelola Cloudflare. Tunggu status domain aktif sebelum menguji.

Jika memakai alamat `workers.dev` tanpa custom domain, ubah `COOP_API_URL` pada `include/secrets.h` firmware menjadi `https://NAMA-WORKER.SUBDOMAIN.workers.dev/api`, lalu build dan upload ulang. Untuk custom domain yang tetap `ta-reza.site.je`, URL firmware yang sekarang sudah cocok.

Sebelum ESP32 digunakan, pastikan `COOP_ROOT_CA` di firmware mempercayai sertifikat TLS yang benar-benar disajikan domain Worker. Sertifikat edge Cloudflare dapat memakai rantai CA berbeda dari hosting lama.

`.assetsignore` mencegah file PHP lama, konfigurasi, firmware, dan dokumentasi ikut dipublikasikan sebagai aset. File PHP cPanel yang masih ada di folder ini tidak dipakai oleh Worker.

## Endpoint API

Semua endpoint tetap menggunakan kontrak yang sama dengan firmware aktif:

| Endpoint | Akses | Fungsi |
|---|---|---|
| `GET /api/status` | Browser | Membaca status sensor dan status online ESP32. |
| `POST /api/control` | Browser publik | Mengantrikan satu perintah `auto`, `lights`, atau `fan`. |
| `GET /api/device/next` | ESP32 + Bearer token | Mengambil perintah pertama yang belum di-ack. |
| `POST /api/device/ack` | ESP32 + Bearer token | Menghapus perintah terdepan setelah diterapkan; body `{"id":1}`. |
| `POST /api/device/status` | ESP32 + Bearer token | Menyimpan status sensor, relay, mode, dan ambang suhu. |

Antrean menampung maksimal 50 perintah. Saat penuh, API membalas HTTP `429` dengan `{"error":"command_queue_full"}` tanpa membuang perintah yang sudah menunggu. Endpoint browser bersifat publik; hanya endpoint `device/*` yang dilindungi Bearer token.

Firmware utama sudah memakai `https://ta-reza.site.je/api`, bridge di `src/cloud_bridge.cpp`, dan status aktual dari `src/main.cpp`. Status berisi sensor DHT11 dan ACS712, relay aktif-rendah, mode, serta nilai threshold runtime. Nilai default firmware: kipas ON pada 28 °C dan OFF pada 24 °C. Dashboard membaca threshold dari status, tidak mengaturnya sendiri.

## Lokal

Untuk pengujian lokal, setelah mengisi `database_id` di `wrangler.jsonc`, jalankan:

```powershell
npx wrangler@latest d1 migrations apply chicken-coop-state --local
npx wrangler@latest dev
```

Isi rahasia lokal pada `.dev.vars` dengan `COOP_DEVICE_TOKEN=...`; jangan commit file tersebut. Token perangkat harus sama dengan firmware.

## Batasan dan keamanan

- Dashboard dan endpoint browser tidak memakai login. Siapa pun yang mengetahui alamat situs dapat melihat status dan mengirim kontrol.
- Token perangkat hanya disimpan sebagai secret Worker dan di firmware; jangan taruh di `app.js`, HTML, URL, atau log.
- Kontrol otomatis suhu, pembacaan sensor, dan relay tetap berjalan lokal di ESP32 jika Worker/D1 atau internet tidak tersedia.
- Notifikasi browser hanya berjalan ketika dashboard terbuka.
- Arus ACS712 tidak mengukur RPM kipas. Pastikan isolasi dan rating komponen untuk instalasi listrik AC.
