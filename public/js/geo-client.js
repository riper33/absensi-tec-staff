export function requestGpsPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(
        new Error(
          'Browser/perangkat ini tidak mendukung GPS Geolocation. Aktifkan layanan lokasi atau gunakan browser mobile modern.'
        )
      );
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          altitude: pos.coords.altitude,
          speed: pos.coords.speed,
          timestamp: pos.timestamp,
        });
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          reject(
            new Error(
              'Izin lokasi (GPS) ditolak. Aktifkan izin Lokasi pada pengaturan browser/HP untuk halaman ini lalu tekan "Ambil Lokasi GPS" kembali.'
            )
          );
          return;
        }
        if (err.code === err.POSITION_UNAVAILABLE) {
          reject(
            new Error(
              'Sinyal GPS tidak tersedia. Pastikan layanan Lokasi (GPS akurasi tinggi) aktif dan berada di area dengan sinyal baik.'
            )
          );
          return;
        }
        if (err.code === err.TIMEOUT) {
          reject(
            new Error(
              'Waktu pengambilan koordinat GPS habis. Coba dekati area terbuka atau tekan ulang "Ambil Lokasi GPS".'
            )
          );
          return;
        }
        reject(new Error('Gagal membaca koordinat GPS perangkat.'));
      },
      {
        enableHighAccuracy: true,
        timeout: 12000,
        maximumAge: 0,
      }
    );
  });
}
