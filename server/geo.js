const EARTH_RADIUS_METERS = 6371000;

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

export function haversineMeters(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_METERS * c;
}

export function validateLocation(gps, geofence, requestMeta = {}) {
  const flags = [];
  let rejected = false;

  if (
    !gps ||
    typeof gps.latitude !== 'number' ||
    typeof gps.longitude !== 'number' ||
    Number.isNaN(gps.latitude) ||
    Number.isNaN(gps.longitude)
  ) {
    return {
      ok: false,
      rejected: true,
      distanceMeters: null,
      accuracyMeters: null,
      flags: ['GPS_MISSING: Koordinat GPS tidak tersedia atau izin lokasi ditolak.'],
      status: 'REJECTED',
    };
  }

  if (Math.abs(gps.latitude) > 90 || Math.abs(gps.longitude) > 180) {
    return {
      ok: false,
      rejected: true,
      distanceMeters: null,
      accuracyMeters: gps.accuracy ?? null,
      flags: ['GPS_INVALID: Nilai koordinat di luar rentang valid.'],
      status: 'REJECTED',
    };
  }

  const distanceMeters = haversineMeters(
    gps.latitude,
    gps.longitude,
    Number(geofence.latitude),
    Number(geofence.longitude)
  );
  const accuracy = typeof gps.accuracy === 'number' ? gps.accuracy : 999;

  if (distanceMeters > Number(geofence.radiusMeters)) {
    flags.push(
      `OUTSIDE_GEOFENCE: Jarak ${Math.round(distanceMeters)}m melebihi radius kantor ${geofence.radiusMeters}m.`
    );
    rejected = true;
  }

  if (accuracy > Number(geofence.maxAccuracyMeters)) {
    flags.push(
      `LOW_GPS_ACCURACY: Akurasi GPS ${Math.round(accuracy)}m lebih buruk dari batas ${geofence.maxAccuracyMeters}m.`
    );
  }

  if (geofence.strictMockCheck) {
    // Heuristik dasar deteksi mock location / anomali VPN
    if (accuracy === 0 || (gps.latitude === 0 && gps.longitude === 0)) {
      flags.push('MOCK_GPS_SUSPECT: Nilai akurasi/koordinat tidak alami (potensi mock location).');
    }
    if (typeof gps.speed === 'number' && gps.speed > 40) {
      flags.push(`IMPOSSIBLE_SPEED: Kecepatan perangkat ${gps.speed.toFixed(1)} m/s tidak wajar.`);
    }
    if (
      typeof requestMeta.deviceTimezoneOffsetMinutes === 'number' &&
      requestMeta.deviceTimezoneOffsetMinutes !== -420
    ) {
      // JavaScript getTimezoneOffset() untuk UTC+7 adalah -420
      flags.push(
        `TIMEZONE_MISMATCH: Zona waktu perangkat (${requestMeta.deviceTimezoneOffsetMinutes} mnt dari UTC) berbeda dari WIB (-420).`
      );
    }
    if (requestMeta.forwardedCount > 2) {
      flags.push('PROXY_VPN_ANOMALY: Terdeteksi rantai proxy berlapis (potensi VPN).');
    }
  }

  const status = rejected ? 'REJECTED' : flags.length > 0 ? 'FLAGGED' : 'VALID';
  return {
    ok: !rejected,
    rejected,
    distanceMeters: Math.round(distanceMeters * 10) / 10,
    accuracyMeters: Math.round(accuracy * 10) / 10,
    altitudeMeters: typeof gps.altitude === 'number' ? Math.round(gps.altitude * 10) / 10 : null,
    flags,
    status,
  };
}
