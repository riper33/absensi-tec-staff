# Design Direction: Absensi Staf Tokyo Education Centre

Dial: ENERGY 1 / RHYTHM 2 / MOTION 1

Reading this as: Aplikasi absensi staf internal mobile-first untuk Tokyo Education Centre, dengan bahasa visual biru-putih institutional yang bersih, tenang, dan tegas.

## Palet Warna (Diambil dari Foto Resepsionis Asli)

- `--tec-navy: #0f3d7a`: Diambil dari lingkaran navy gelap pada logo Tokyo Education Centre, dipakai pada header utama dan fokus struktural.
- `--tec-blue: #1d5fb8`: Turunan panel biru vertikal area resepsionis, dipakai pada tombol aksi utama dan indikator aktif.
- `--tec-bg: #f4f7fb` / `#0e1726` (dark mode): Latar netral dingin agar kartu putih/gelap dan bukti visual kamera tetap terbaca jelas tanpa silau.
- Aksen fungsional saja: hijau valid (`#116239`), kuning-oranye flagged (`#8a4b00`), dan merah ditolak (`#961b1b`) untuk membedakan status keamanan absensi dengan kontras WCAG AA.

## Alasan Keputusan Utama (Satu Baris)

- **Tipografi (`Segoe UI` / system sans-serif):** Dipilih untuk keterbacaan angka jam server (`tabular-nums`) yang cepat di perangkat Android/iOS staf tanpa menunggu unduhan font eksternal saat koneksi terbatas.
- **Layout mobile-first:** Staf melakukan absensi langsung melalui kamera depan HP di meja resepsionis, sehingga alur vertikal satu kolom di layar kecil menjadi prioritas sebelum diperluas ke grid 2 kolom di desktop Admin.
- **Spasi dan radius konsisten (`6px / 10px / 14px`):** Sudut persegi membulat tipis menjaga kesan aplikasi administrasi pendidikan yang rapi dan tegas, bukan pola kapsul generik.
- **Badge status (`VALID`, `FLAGGED`, `REJECTED`, `TERKUNCI`):** Hanya dipakai untuk indikator status operasional nyata dari server, bukan label promosi atau dekorasi.
- **Toggle tema terang/gelap:** Disediakan di topbar agar staf dan admin dapat memakai aplikasi dengan nyaman di ruang resepsionis terang maupun kondisi cahaya rendah.
- **Gerak minimal (MOTION 1):** Hanya transisi hover/progress bar liveness agar perhatian staf tetap fokus pada kamera depan dan instruksi tantangan verifikasi.
