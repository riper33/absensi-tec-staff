import assert from 'node:assert/strict';
import http from 'node:http';
import { server } from '../server/index.js';
import { loadDb } from '../server/store.js';

function request(port, method, path, body = null, token = '') {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          const ct = res.headers['content-type'] || '';
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: ct.includes('application/json') ? JSON.parse(text) : text,
          });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function run() {
  loadDb();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    // 1. Login admin & staff
    const adminLogin = await request(port, 'POST', '/api/auth/login', {
      nip: 'ADMIN',
      password: 'admin123',
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.body.token;

    const staffLogin = await request(port, 'POST', '/api/auth/login', {
      nip: 'TEC-001',
      password: 'staf123',
    });
    assert.equal(staffLogin.status, 200);
    const staffToken = staffLogin.body.token;

    // 2. Uji jadwal terkunci (13:00 WIB)
    await request(
      port,
      'POST',
      '/api/admin/time-simulation',
      { active: true, targetTimeIso: '2027-01-01T13:00:00+07:00' },
      adminToken
    );
    const lockedTime = await request(port, 'GET', '/api/time');
    assert.equal(lockedTime.status, 200);
    assert.equal(lockedTime.body.allowed, false);
    assert.equal(lockedTime.body.nextWindow.type, 'PULANG');

    // Submit di luar jendela harus ditolak 403
    const lockedSubmit = await request(
      port,
      'POST',
      '/api/attendance/submit',
      { sourceType: 'live_camera', cameraFacingMode: 'user' },
      staffToken
    );
    assert.equal(lockedSubmit.status, 403);
    assert.equal(lockedSubmit.body.code, 'OUTSIDE_WINDOW');

    // 3. Reset wajah TEC-001 agar test idempotent
    await request(port, 'POST', '/api/admin/staff/usr_staff_01/reset-face', null, adminToken);

    // 4. Onboarding wajah + latar + device binding
    const sampleEmbedding = Array.from({ length: 64 }, (_, i) => Number((0.1 + (i % 7) * 0.02).toFixed(4)));
    const validBg = {
      blueRatio: 0.55,
      centerWhiteRatio: 0.329,
      verticalEdgeRatio: 0.324,
      dominantRgb: [117, 133, 152],
      zoneVector: [0.846, 0.887, 0.871, 0.871, 0.851, 0.821, 0.774, 0.851, 0.866, 0.963, 0.956, 0.854],
      isUniformSolid: false,
    };
    const enroll = await request(
      port,
      'POST',
      '/api/onboarding/register-face',
      {
        embedding: sampleEmbedding,
        backgroundMetrics: validBg,
        cameraFacingMode: 'user',
        deviceMeta: { deviceId: 'dev_smoke_1', platform: 'MacIntel', screen: '1440x900', label: 'Smoke Test Device' },
      },
      staffToken
    );
    assert.equal(enroll.status, 200);
    assert.equal(enroll.body.backgroundCheck.status, 'VALID');

    // 5. Buka jendela absen masuk (07:56 WIB)
    await request(
      port,
      'POST',
      '/api/admin/time-simulation',
      { active: true, targetTimeIso: '2027-01-01T07:56:00+07:00' },
      adminToken
    );
    const openTime = await request(port, 'GET', '/api/time');
    assert.equal(openTime.body.allowed, true);
    assert.equal(openTime.body.activeSession.type, 'MASUK');

    // 6. Uji submit absensi dengan latar TIDAK cocok -> harus FLAGGED
    const ch1 = await request(port, 'POST', '/api/liveness/challenge', null, staffToken);
    assert.equal(ch1.status, 200);

    const flaggedSubmit = await request(
      port,
      'POST',
      '/api/attendance/submit',
      {
        sourceType: 'live_camera',
        cameraFacingMode: 'user',
        deviceTimestampMs: Date.parse('2027-01-01T07:56:00+07:00'),
        deviceTimezoneOffsetMinutes: -420,
        challengeToken: ch1.body.challengeToken,
        embedding: sampleEmbedding,
        backgroundMetrics: {
          blueRatio: 0.04,
          centerWhiteRatio: 0.01,
          verticalEdgeRatio: 0.02,
          dominantRgb: [190, 185, 175],
          zoneVector: Array(12).fill(0.1),
          isUniformSolid: true,
        },
        livenessMetrics: {
          challengeSatisfied: true,
          blinkDetected: true,
          motionScore: 0.9,
          frameDeltaVariance: 0.03,
          moireRisk: 0.1,
          screenGlareRisk: 0.1,
          textureSharpness: 0.85,
        },
        gps: { latitude: -6.2088, longitude: 106.8456, accuracy: 12 },
        deviceMeta: { deviceId: 'dev_smoke_1', platform: 'MacIntel', screen: '1440x900', label: 'Smoke Test Device' },
        snapshotDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
        allowRetry: true,
      },
      staffToken
    );
    assert.equal(flaggedSubmit.status, 200);
    assert.equal(flaggedSubmit.body.attendance.status, 'FLAGGED');
    assert.ok(flaggedSubmit.body.attendance.flagReasons.length > 0);

    // 7. Token challenge replay harus ditolak
    const replaySubmit = await request(
      port,
      'POST',
      '/api/attendance/submit',
      {
        sourceType: 'live_camera',
        cameraFacingMode: 'user',
        deviceTimestampMs: Date.parse('2027-01-01T07:56:00+07:00'),
        deviceTimezoneOffsetMinutes: -420,
        challengeToken: ch1.body.challengeToken,
        embedding: sampleEmbedding,
        backgroundMetrics: validBg,
        livenessMetrics: {
          challengeSatisfied: true,
          blinkDetected: true,
          motionScore: 0.9,
          frameDeltaVariance: 0.03,
          moireRisk: 0.1,
          screenGlareRisk: 0.1,
          textureSharpness: 0.85,
        },
        gps: { latitude: -6.2088, longitude: 106.8456, accuracy: 12 },
        allowRetry: true,
      },
      staffToken
    );
    assert.equal(replaySubmit.body.attendance.status, 'REJECTED');

    // 8. Uji ekspor CSV admin
    const csvRes = await request(port, 'GET', '/api/admin/export-csv?status=FLAGGED', null, adminToken);
    assert.equal(csvRes.status, 200);
    assert.ok(csvRes.body.includes('TEC-001'));

    // 9. Uji admin review detail (dekripsi snapshot)
    const detail = await request(
      port,
      'GET',
      `/api/admin/logs/${flaggedSubmit.body.attendance.id}`,
      null,
      adminToken
    );
    assert.equal(detail.status, 200);
    assert.equal(detail.body.log.snapshotDataUrl, 'data:image/jpeg;base64,/9j/4AAQSkZJRg==');

    // 10. Kembalikan simulasi waktu ke OFF
    await request(port, 'POST', '/api/admin/time-simulation', { active: false }, adminToken);

    console.log('ALL SMOKE TESTS PASSED');
  } finally {
    server.close();
  }
}

run().catch((err) => {
  console.error('SMOKE TEST FAILED:', err);
  process.exit(1);
});
