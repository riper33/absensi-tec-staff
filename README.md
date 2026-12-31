# Sistem Absensi Staf | Tokyo Education Centre

Aplikasi web/mobile absensi staf untuk **Tokyo Education Centre** dengan validasi ketat di sisi backend/server: jadwal server WIB/NTP, kamera depan langsung, liveness detection + anti-moiré, validasi latar belakang area resepsionis, embedding wajah terenkripsi AES-256-GCM, device binding, GPS geofence, serta dashboard admin.

## Menjalankan Aplikasi

Tidak memerlukan `npm install` (dibangun dengan Node.js native modules).

```bash
npm start
```

Buka browser di: `http://127.0.0.1:3456`

### Akun Pengujian Lokal
- **Admin:** NIP `ADMIN` / Kata Sandi `admin123`
- **Staf 1:** NIP `TEC-001` / Kata Sandi `staf123`
- **Staf 2:** NIP `TEC-002` / Kata Sandi `staf123`

## Pengujian Otomatis Backend

```bash
npm test
```

## Ringkasan Fitur & Arsitektur

- **Backend (`server/`)**:
  - `time.js`: sinkronisasi NTP UDP (dengan fallback jam server), jadwal WIB (`07:55-12:00` Masuk, `15:55-20:00` Pulang), layar terkunci & hitung mundur di luar jam operasional, plus kontrol simulasi waktu khusus Admin untuk pengujian.
  - `crypto.js`: enkripsi **AES-256-GCM** untuk embedding wajah dan snapshot audit log, `scrypt` untuk hash kata sandi, token sesi HMAC-SHA256, dan SHA-256 device binding.
  - `vision.js`: token tantangan liveness sekali pakai (anti-replay), pencocokan cosine similarity embedding wajah, pencocokan template latar belakang area resepsionis (dinding panel biru vertikal + bingkai putih logo + poster), serta deteksi pola moiré/pantulan layar.
  - `geo.js`: jarak Haversine terhadap koordinat kantor & radius geofence yang dapat dikonfigurasi Admin (default 40m), batas akurasi GPS, dan deteksi anomali mock location / zona waktu / proxy VPN.
- **Frontend (`public/`)**:
  - Mobile-first dengan nuansa biru-putih Tokyo Education Centre.
  - Paksa kamera depan (`facingMode: "user"`), blokir upload/drag-and-drop/galeri/kamera belakang.
  - Pesan fallback jelas saat izin kamera atau izin lokasi ditolak.
  - Dashboard Admin: kelola staf, reset wajah & unbind perangkat, atur geofence & jadwal, unggah foto referensi latar belakang resepsionis asli (diekstrak menjadi signature), filter status `FLAGGED`, modal review bukti visual terdekripsi, serta ekspor CSV.
