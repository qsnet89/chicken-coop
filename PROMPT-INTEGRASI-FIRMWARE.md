# Prompt AI: integrasikan API hosting ke firmware ESP32

> Salin seluruh prompt di bawah ini ke AI coding agent yang dapat membaca dan mengubah folder proyek firmware.

---

## Prompt

Anda adalah AI coding agent yang bekerja langsung pada proyek **ESP32 Chicken Coop Smart Controller**. Terapkan koneksi API HTTPS ke firmware yang sudah ada. Jangan hanya memberi contoh atau menjelaskan langkah. Periksa struktur proyek, ubah file yang diperlukan, dan hubungkan bridge API ke loop firmware sebenarnya.

### Konteks hardware dan perilaku yang harus dipertahankan

- Board: ESP32 DOIT DevKit V1.
- DHT11: GPIO 4.
- LDR: GPIO 35.
- ACS712 lampu: GPIO 34, mengukur jalur bersama dua lampu.
- ACS712 kipas: GPIO 32.
- Relay kipas: GPIO 26.
- Relay dua lampu: GPIO 14.
- OLED SSD1306: SDA 21, SCL 22.
- Relay aktif rendah: `LOW` berarti ON dan `HIGH` berarti OFF. Pastikan relay berada pada kondisi OFF saat boot sebelum sensor, WiFi, atau API mulai bekerja.
- WiFiManager tetap menangani konfigurasi WiFi pertama kali.
- Pertahankan monitoring suhu, kelembapan, arus, deteksi 0/1/2 lampu, OLED, dan kontrol kipas otomatis berdasarkan histeresis suhu yang sudah ada.
- Kipas dua kabel tidak menghasilkan data RPM. Arus hanya memvalidasi beban.

### Alamat dan rahasia API

Website dan API proyek ini dideploy sebagai Cloudflare Worker dari folder `chicken-coop`. Jika custom domain `ta-reza.site.je` sudah dipasang pada Worker, gunakan alamat dasar:

```text
https://ta-reza.site.je/api
```

Jangan menambahkan `api.php?action=...` ke konstanta alamat. Bridge menambahkan path langsung untuk setiap operasi.
Jika Worker hanya memakai alamat `workers.dev`, ganti URL dasar dengan alamat Worker tersebut dan pastikan `COOP_ROOT_CA` mempercayai sertifikat TLS yang disajikan alamat itu.

Simpan konfigurasi di file rahasia firmware yang tidak masuk repository, misalnya `secrets.h`:

```cpp
#define COOP_API_URL "https://ta-reza.site.je/api"
#define COOP_DEVICE_TOKEN "TOKEN_PERANGKAT"
#define COOP_ROOT_CA "-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----\n"
```

Tambahkan pola file rahasia ke `.gitignore`. Buat hanya `secrets.example.h` berisi placeholder. Jangan menaruh token di JavaScript, URL query, Serial Monitor, source publik, atau log. Jika domain atau token belum diberikan, implementasi tetap harus selesai dengan konfigurasi placeholder yang jelas dan beri tahu pengguna nilai yang perlu diisi.

Validasi sertifikat HTTPS dengan CA root hosting. Sinkronkan waktu ESP32 melalui NTP sebelum TLS. **Jangan memakai `setInsecure()`**, koneksi HTTP tanpa TLS, port forwarding, atau server kontrol pada IP publik ESP32.

### Kontrak endpoint

Semua endpoint perangkat memakai header:

```http
Authorization: Bearer TOKEN_PERANGKAT
Content-Type: application/json
```

1. Kirim pembacaan sensor dengan `POST {COOP_API_URL}/device/status`:

```json
{
  "sensors": {
    "temperature": 29.4,
    "humidity": 68,
    "light_current_a": 0.045,
    "fan_current_a": 0.075,
    "light_count": 2
  },
  "devices": { "light_relay": true, "fan_relay": false },
  "mode": { "auto": true },
  "thresholds": { "fan_on_c": 28, "fan_off_c": 24 }
}
```

Gunakan nilai aktual firmware, ampere untuk arus, Celsius untuk suhu, persen untuk kelembapan, dan integer `0`, `1`, atau `2` untuk `light_count`. Boolean relay harus menunjukkan status relay aktual, bukan sekadar perintah terakhir.

2. Ambil perintah dengan `GET {COOP_API_URL}/device/next`. Respons kosong:

```json
{ "command": null }
```

atau respons berisi perintah pertama yang menunggu:

```json
{ "command": { "id": 12, "payload": { "lights": true }, "created_at": 1797000000 } }
```

Payload perintah berisi tepat satu boolean: `{"auto":true|false}`, `{"lights":true|false}`, atau `{"fan":true|false}`. Saat `auto` true, firmware mengendalikan kipas berdasarkan histeresis dan mengunci perintah manual kipas sesuai perilaku UI. Saat mode manual, perintah `fan` mengendalikan relay kipas. Perintah `lights` mengendalikan relay dua lampu.

3. Setelah perintah berhasil diterapkan ke state dan pin relay, konfirmasi dengan `POST {COOP_API_URL}/device/ack`:

```json
{ "id": 12 }
```

Jangan ack sebelum perintah berhasil diterapkan. Jika gagal, tinggalkan perintah agar firmware dapat mencoba lagi. Setelah ack, endpoint antrean mengembalikan perintah berikutnya.

### Cara implementasi

1. Baca semua file firmware dan `platformio.ini` sebelum mengedit. Kenali nama variabel sensor, fungsi relay, mode otomatis, dan interval loop yang sudah dipakai.
2. Jika `firmware/cloud_bridge.h` dan `firmware/cloud_bridge.cpp` tersedia, review dan perbaiki file itu agar cocok dengan versi Arduino ESP32, ArduinoJson, dan PlatformIO yang digunakan. Jangan menyalin bridge sebagai file terpisah tanpa memanggilnya dari firmware utama.
3. Tambahkan dependensi yang diperlukan ke konfigurasi build dengan versi yang kompatibel. Hindari perubahan library yang tidak terkait.
4. Inisialisasi pin relay ke HIGH/OFF sedini mungkin di setup. Jalankan WiFiManager seperti sebelumnya. Mulai bridge hanya setelah WiFi tersambung dan NTP sudah valid.
5. Jalankan polling API, pengiriman status, pembacaan DHT11/ACS712/LDR, aturan kipas otomatis, dan update OLED menggunakan jadwal berbasis `millis()`. Jangan menambahkan `delay()` panjang atau operasi HTTPS yang menghambat loop sensor dan keselamatan kontrol lokal.
6. Beri timeout koneksi dan request, tangani HTTP error, WiFi terputus, JSON invalid, dan TLS error. Retry dengan interval/backoff terbatas; jangan restart terus-menerus karena API offline. Kontrol otomatis lokal harus tetap berjalan tanpa internet.
7. Hindari mengeksekusi perintah lama berulang kali: antrean API mempertahankan perintah sampai ack diterima. Terapkan, verifikasi state lokal, lalu ack berdasarkan `id`.
8. Jangan mengubah rumus klasifikasi ACS712 atau ambang suhu tanpa alasan dari kode yang ada. Jika firmware belum punya implementasi, gunakan konstanta konfigurasi yang sudah dijelaskan proyek dan dokumentasikan asumsi kalibrasinya.
9. Perbarui dokumentasi firmware dengan URL yang perlu diisi, pembuatan `secrets.h`, CA root TLS, library, cara build/upload, dan batasan bahwa notifikasi web memerlukan dashboard dibuka.
10. Setelah perubahan, jalankan build PlatformIO untuk environment yang memang dideklarasikan proyek. Perbaiki error yang disebabkan perubahan ini. Jangan mengklaim ESP32 sudah tersambung ke hosting karena itu memerlukan domain, token, sertifikat, jaringan, dan perangkat nyata.

### Batasan keamanan penting

Dashboard web dan endpoint browser `status`/`control` memang publik tanpa login. Jangan gunakan endpoint browser dari firmware. Firmware hanya memakai tiga endpoint `device/*` yang diwajibkan memakai Bearer token. Jangan mencetak token ke log. Jangan mengubah token atau mekanisme autentikasi perangkat menjadi endpoint tanpa autentikasi.

### Kriteria selesai

- Firmware tetap bekerja offline dan kontrol otomatis kipas tetap berjalan.
- Semua pin dan logika relay aktif rendah di atas tetap benar.
- Status sensor yang dikirim cocok dengan kontrak JSON API.
- Perintah antrean diterapkan satu per satu dan di-ack hanya setelah berhasil.
- HTTPS memverifikasi sertifikat; tidak ada `setInsecure()`.
- Rahasia tidak disimpan di file contoh atau repository.
- Build PlatformIO berhasil, atau laporkan blocker lingkungan secara spesifik.
- Ringkas file yang diubah, konfigurasi yang masih perlu diisi pengguna, dan hasil build.

---
