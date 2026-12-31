export const DEFAULT_CONFIG = {
  timezone: 'Asia/Jakarta',
  utcOffsetMinutes: 420, // WIB (UTC+7)
  schedule: {
    checkIn: {
      targetHour: 8,
      targetMinute: 0,
      openHour: 7,
      openMinute: 55,
      closeHour: 12,
      closeMinute: 0,
      label: 'Absen Masuk',
    },
    checkOut: {
      targetHour: 16,
      targetMinute: 0,
      openHour: 15,
      openMinute: 55,
      closeHour: 20,
      closeMinute: 0,
      label: 'Absen Pulang',
    },
  },
  geofence: {
    officeName: 'Tokyo Education Centre - Area Resepsionis',
    latitude: -6.2088, // Default placeholder koordinat kantor (Jakarta); ubah di Dashboard Admin
    longitude: 106.8456,
    radiusMeters: 40, // Rentang rekomendasi 30-50 meter
    maxAccuracyMeters: 35,
    strictMockCheck: true,
  },
  thresholds: {
    faceMatchValid: 0.78,
    faceMatchFlag: 0.62,
    backgroundValid: 0.65,
    backgroundFlag: 0.45,
    livenessValid: 0.70,
    maxClockOffsetSeconds: 180,
  },
  // Profil referensi terukur langsung dari foto resmi area resepsionis Tokyo Education Centre:
  // Dinding panel biru vertikal + bingkai persegi putih logo TEC Gunung Fuji + Garuda/foto kenegaraan + poster motivasi.
  backgroundTemplate: {
    isCustomUploaded: true,
    updatedAt: '2027-01-01T03:54:00+07:00',
    referenceImageUrl: '/assets/reception-reference.jpg',
    description:
      'Signature terkalibrasi dari foto asli area resepsionis Tokyo Education Centre: dinding panel biru vertikal, bingkai putih logo Gunung Fuji, pigura Garuda & foto kenegaraan, serta poster motivasi kiri/kanan.',
    signature: {
      blueRatioMin: 0.34,
      blueHueMin: 188,
      blueHueMax: 248,
      blueSatMin: 0.18,
      centerWhiteRatioMin: 0.14,
      verticalEdgeRatioMin: 0.14,
      zoneVector: [
        0.846, 0.887, 0.871, 0.871,
        0.851, 0.821, 0.774, 0.851,
        0.866, 0.963, 0.956, 0.854,
      ],
      dominantRgb: [117, 133, 152],
    },
  },
};

export const PORT = Number(process.env.PORT || 3456);
export const HOST = process.env.HOST || '127.0.0.1';
