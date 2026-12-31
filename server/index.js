import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { HOST, PORT } from './config.js';
import {
  decryptJson,
  decryptText,
  encryptJson,
  encryptText,
  generateId,
  hashDeviceFingerprint,
  signToken,
  verifyPassword,
  verifyToken,
} from './crypto.js';
import { validateLocation } from './geo.js';
import { createUser, loadDb, sanitizeUser, saveDb } from './store.js';
import {
  evaluateAttendanceWindow,
  formatWibIso,
  getAuthoritativeNowMs,
  getNtpStatus,
  getSimulationState,
  setSimulationTime,
  syncWithNtp,
} from './time.js';
import {
  consumeLivenessChallenge,
  evaluateBackgroundMatch,
  evaluateFaceMatch,
  evaluateLiveness,
  issueLivenessChallenge,
} from './vision.js';

const PUBLIC_DIR = path.resolve(process.cwd(), 'public');
const MAX_BODY_BYTES = 6 * 1024 * 1024; // 6 MB

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function getAuthUser(req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return null;
  const payload = verifyToken(auth.slice(7));
  if (!payload?.sub) return null;
  const db = loadDb();
  const user = db.users.find((u) => u.id === payload.sub && u.active);
  return user || null;
}

function requireAuth(req, res, role = null) {
  const user = getAuthUser(req);
  if (!user) {
    sendJson(res, 401, { error: 'Sesi tidak valid atau sudah berakhir. Silakan masuk kembali.' });
    return null;
  }
  if (role && user.role !== role) {
    sendJson(res, 403, { error: 'Akses ditolak. Fitur ini hanya untuk Administrator.' });
    return null;
  }
  return user;
}

function csvCell(val) {
  const s = String(val ?? '').replaceAll('"', '""');
  return `"${s}"`;
}

function serveStatic(req, res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.normalize(path.join(PUBLIC_DIR, safePath));
  if (!resolved.startsWith(PUBLIC_DIR)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }
  fs.readFile(resolved, (err, content) => {
    if (err) {
      // SPA fallback
      const indexHtml = path.join(PUBLIC_DIR, 'index.html');
      if (!path.extname(safePath) && fs.existsSync(indexHtml)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(fs.readFileSync(indexHtml));
        return;
      }
      sendJson(res, 404, { error: 'File tidak ditemukan' });
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(content);
  });
}

async function handleApi(req, res, url) {
  const { pathname, searchParams } = url;
  const method = req.method || 'GET';

  // --- Publik: waktu server & status jendela absensi ---
  if (method === 'GET' && pathname === '/api/time') {
    const db = loadDb();
    const win = evaluateAttendanceWindow(db.config.schedule);
    return sendJson(res, 200, {
      ...win,
      ntp: getNtpStatus(),
      schedule: db.config.schedule,
      geofence: {
        officeName: db.config.geofence.officeName,
        radiusMeters: db.config.geofence.radiusMeters,
        maxAccuracyMeters: db.config.geofence.maxAccuracyMeters,
      },
      backgroundTemplate: {
        isCustomUploaded: db.config.backgroundTemplate.isCustomUploaded,
        description: db.config.backgroundTemplate.description,
        updatedAt: db.config.backgroundTemplate.updatedAt,
      },
    });
  }

  // --- Autentikasi ---
  if (method === 'POST' && pathname === '/api/auth/login') {
    const body = await readJsonBody(req);
    const nip = String(body.nip || '').trim().toUpperCase();
    const password = String(body.password || '');
    const db = loadDb();
    const user = db.users.find((u) => u.nip.toUpperCase() === nip);
    if (!user || !user.active || !verifyPassword(password, user.passwordHash)) {
      return sendJson(res, 401, { error: 'NIP atau kata sandi salah, atau akun dinonaktifkan.' });
    }
    const token = signToken({ sub: user.id, role: user.role, nip: user.nip });
    return sendJson(res, 200, {
      token,
      user: sanitizeUser(user),
      serverTimeIso: formatWibIso(),
    });
  }

  if (method === 'GET' && pathname === '/api/auth/me') {
    const user = requireAuth(req, res);
    if (!user) return;
    const db = loadDb();
    const win = evaluateAttendanceWindow(db.config.schedule);
    const todayLogs = db.attendanceLogs
      .filter((l) => l.userId === user.id && l.dateKey === win.dateKey)
      .map((l) => ({
        id: l.id,
        type: l.type,
        status: l.status,
        serverTimestamp: l.serverTimestamp,
        faceScore: l.faceScore,
        backgroundScore: l.backgroundScore,
        livenessScore: l.livenessScore,
        distanceMeters: l.distanceMeters,
        flagReasons: l.flagReasons,
      }));
    return sendJson(res, 200, {
      user: sanitizeUser(user),
      window: win,
      todayLogs,
    });
  }

  // --- Challenge Liveness sekali pakai dari server ---
  if (method === 'POST' && pathname === '/api/liveness/challenge') {
    const user = requireAuth(req, res);
    if (!user) return;
    const issued = issueLivenessChallenge(user.id);
    return sendJson(res, 200, issued);
  }

  // --- Onboarding Wajah + Latar + Device Binding ---
  if (method === 'POST' && pathname === '/api/onboarding/register-face') {
    const user = requireAuth(req, res);
    if (!user) return;
    const body = await readJsonBody(req);
    const db = loadDb();

    if (user.faceRegistered) {
      return sendJson(res, 409, {
        error: 'Wajah Anda sudah terdaftar. Hubungi Admin jika perlu reset / registrasi ulang wajah.',
      });
    }
    if (!Array.isArray(body.embedding) || body.embedding.length < 16) {
      return sendJson(res, 400, { error: 'Vektor embedding wajah tidak valid. Pastikan wajah terlihat jelas.' });
    }
    if (body.cameraFacingMode && body.cameraFacingMode !== 'user') {
      return sendJson(res, 400, { error: 'Registrasi wajib menggunakan kamera depan (facingMode: user).' });
    }

    const bgEval = evaluateBackgroundMatch(
      body.backgroundMetrics,
      db.config.backgroundTemplate,
      db.config.thresholds
    );

    const deviceMeta = body.deviceMeta || {};
    const fpHash = hashDeviceFingerprint({
      ...deviceMeta,
      userAgent: req.headers['user-agent'] || deviceMeta.userAgent || '',
    });

    const target = db.users.find((u) => u.id === user.id);
    target.faceRegistered = true;
    target.faceEmbeddingEncrypted = encryptJson({
      embedding: body.embedding.map((n) => Number(n) || 0),
      dim: body.embedding.length,
      capturedAt: formatWibIso(),
      backgroundScore: bgEval.score,
    });
    target.faceRegisteredAt = formatWibIso();
    target.faceBackgroundScoreAtEnroll = bgEval.score;
    target.faceBackgroundFlagAtEnroll = bgEval.status === 'FLAGGED';
    target.deviceBinding = {
      fingerprintHash: fpHash,
      label: String(deviceMeta.label || 'Perangkat Mobile/Web').slice(0, 80),
      platform: String(deviceMeta.platform || '').slice(0, 40),
      screen: String(deviceMeta.screen || '').slice(0, 32),
      boundAt: formatWibIso(),
    };
    saveDb(db);

    return sendJson(res, 200, {
      ok: true,
      message:
        bgEval.status === 'VALID'
          ? 'Registrasi wajah & perangkat berhasil dengan latar resepsionis terverifikasi.'
          : 'Registrasi tersimpan, namun latar belum sepenuhnya cocok dengan template resepsionis (ditandai untuk review admin).',
      backgroundCheck: bgEval,
      user: sanitizeUser(target),
    });
  }

  // --- Submit Absensi (Server-side validation penuh) ---
  if (method === 'POST' && pathname === '/api/attendance/submit') {
    const user = requireAuth(req, res);
    if (!user) return;
    const body = await readJsonBody(req);
    const db = loadDb();
    const serverNowMs = getAuthoritativeNowMs();
    const win = evaluateAttendanceWindow(db.config.schedule, serverNowMs);

    // 1. Kunci ketat berdasarkan waktu server/NTP
    if (!win.allowed || !win.activeSession) {
      return sendJson(res, 403, {
        error: `Absensi terkunci di luar jendela waktu. Sesi berikutnya: ${win.nextWindow.label} pukul ${win.nextWindow.openText} WIB.`,
        code: 'OUTSIDE_WINDOW',
        window: win,
      });
    }

    if (!user.faceRegistered || !user.faceEmbeddingEncrypted) {
      return sendJson(res, 400, {
        error: 'Anda belum melakukan registrasi wajah awal di area resepsionis.',
        code: 'FACE_NOT_REGISTERED',
      });
    }

    const sessionType = win.activeSession.type;
    const flags = [];
    let hardRejected = false;

    // 2. Cek sumber kamera
    if (body.sourceType !== 'live_camera' || body.cameraFacingMode !== 'user') {
      flags.push('CAMERA_POLICY_VIOLATION: Bukan berasal dari kamera depan langsung.');
      hardRejected = true;
    }

    // 3. Cek clock offset perangkat vs server/NTP
    const deviceTsMs = typeof body.deviceTimestampMs === 'number' ? body.deviceTimestampMs : serverNowMs;
    const clockOffsetSec = Math.round((deviceTsMs - serverNowMs) / 1000);
    if (Math.abs(clockOffsetSec) > db.config.thresholds.maxClockOffsetSeconds) {
      flags.push(
        `CLOCK_TAMPER_SUSPECT: Jam perangkat berselisih ${clockOffsetSec} detik dari waktu server/NTP.`
      );
    }

    // 4. Cek device binding
    const deviceMeta = body.deviceMeta || {};
    const fpHash = hashDeviceFingerprint({
      ...deviceMeta,
      userAgent: req.headers['user-agent'] || deviceMeta.userAgent || '',
    });
    if (user.deviceBinding && user.deviceBinding.fingerprintHash !== fpHash) {
      flags.push(
        'DEVICE_MISMATCH: Perangkat berbeda dari perangkat yang terikat saat registrasi awal.'
      );
    }

    // 5. Validasi token tantangan liveness sekali pakai
    const challengeCheck = consumeLivenessChallenge(body.challengeToken, user.id);
    if (!challengeCheck.ok) {
      flags.push(challengeCheck.reason);
      hardRejected = true;
    }

    // 6. Evaluasi liveness + anti-moiré/pantulan
    const livenessEval = evaluateLiveness(body.livenessMetrics, db.config.thresholds);
    flags.push(...livenessEval.flags);
    if (livenessEval.status === 'REJECTED') {
      hardRejected = true;
    }

    // 7. Evaluasi pencocokan wajah live vs embedding terenkripsi
    const storedFace = decryptJson(user.faceEmbeddingEncrypted);
    const faceEval = evaluateFaceMatch(body.embedding, storedFace?.embedding, db.config.thresholds);
    flags.push(...faceEval.flags);
    if (faceEval.status === 'REJECTED') {
      hardRejected = true;
    }

    // 8. Evaluasi latar belakang resepsionis Tokyo Education Centre
    const bgEval = evaluateBackgroundMatch(
      body.backgroundMetrics,
      db.config.backgroundTemplate,
      db.config.thresholds
    );
    flags.push(...bgEval.flags);

    // 9. Validasi GPS & geofence
    const forwardedHeader = String(req.headers['x-forwarded-for'] || '');
    const forwardedCount = forwardedHeader ? forwardedHeader.split(',').filter(Boolean).length : 0;
    const geoEval = validateLocation(body.gps, db.config.geofence, {
      deviceTimezoneOffsetMinutes: body.deviceTimezoneOffsetMinutes,
      forwardedCount,
    });
    flags.push(...geoEval.flags);
    if (geoEval.rejected) {
      hardRejected = true;
    }

    // 10. Cek duplikat absen untuk sesi & hari yang sama
    const alreadySubmittedValid = db.attendanceLogs.find(
      (l) =>
        l.userId === user.id &&
        l.dateKey === win.dateKey &&
        l.type === sessionType &&
        (l.status === 'VALID' || l.status === 'FLAGGED')
    );
    if (alreadySubmittedValid && !body.allowRetry) {
      return sendJson(res, 409, {
        error: `Anda sudah mengirim ${sessionType === 'MASUK' ? 'Absen Masuk' : 'Absen Pulang'} hari ini pada ${alreadySubmittedValid.serverTimestamp}.`,
        code: 'ALREADY_SUBMITTED',
        existing: {
          id: alreadySubmittedValid.id,
          status: alreadySubmittedValid.status,
          serverTimestamp: alreadySubmittedValid.serverTimestamp,
        },
      });
    }

    // Status akhir
    let finalStatus = 'VALID';
    if (hardRejected) {
      finalStatus = 'REJECTED';
    } else if (
      flags.length > 0 ||
      bgEval.status === 'FLAGGED' ||
      faceEval.status === 'FLAGGED' ||
      livenessEval.status === 'FLAGGED' ||
      geoEval.status === 'FLAGGED'
    ) {
      finalStatus = 'FLAGGED';
    }

    // Simpan snapshot terenkripsi (untuk review bukti visual admin)
    const snapshotEncrypted =
      typeof body.snapshotDataUrl === 'string' && body.snapshotDataUrl.startsWith('data:image/')
        ? encryptText(body.snapshotDataUrl.slice(0, 1200000))
        : null;

    const logEntry = {
      id: generateId('att'),
      userId: user.id,
      userNip: user.nip,
      userName: user.name,
      dateKey: win.dateKey,
      type: sessionType,
      isLate: sessionType === 'MASUK' ? win.isLate : false,
      lateMinutes: sessionType === 'MASUK' ? win.lateMinutes : 0,
      serverTimestamp: win.serverTimeIso,
      deviceTimestamp: new Date(deviceTsMs).toISOString(),
      clockOffsetSeconds: clockOffsetSec,
      timeSource: win.timeSource,
      simulationActive: win.simulationActive,
      coordinates: body.gps
        ? {
            latitude: body.gps.latitude,
            longitude: body.gps.longitude,
            accuracy: body.gps.accuracy ?? null,
            altitude: body.gps.altitude ?? null,
          }
        : null,
      distanceMeters: geoEval.distanceMeters,
      accuracyMeters: geoEval.accuracyMeters,
      faceScore: faceEval.score,
      backgroundScore: bgEval.score,
      backgroundDetails: bgEval.details,
      livenessScore: livenessEval.score,
      livenessDetails: livenessEval.details,
      status: finalStatus,
      adminDecision: null,
      flagReasons: [...new Set(flags)],
      deviceFingerprintPrefix: fpHash.slice(0, 10),
      deviceLabel: String(deviceMeta.label || 'Unknown').slice(0, 80),
      snapshotEncrypted,
      createdAtMs: serverNowMs,
    };

    db.attendanceLogs.unshift(logEntry);
    saveDb(db);

    return sendJson(res, 200, {
      ok: true,
      attendance: {
        id: logEntry.id,
        type: logEntry.type,
        status: logEntry.status,
        serverTimestamp: logEntry.serverTimestamp,
        clockOffsetSeconds: logEntry.clockOffsetSeconds,
        isLate: logEntry.isLate,
        lateMinutes: logEntry.lateMinutes,
        faceScore: logEntry.faceScore,
        backgroundScore: logEntry.backgroundScore,
        livenessScore: logEntry.livenessScore,
        distanceMeters: logEntry.distanceMeters,
        accuracyMeters: logEntry.accuracyMeters,
        flagReasons: logEntry.flagReasons,
      },
      message:
        finalStatus === 'VALID'
          ? `${sessionType === 'MASUK' ? 'Absen Masuk' : 'Absen Pulang'} berhasil diverifikasi.`
          : finalStatus === 'FLAGGED'
          ? 'Absensi tercatat dengan status FLAGGED / POTENSI MANIPULASI dan akan direview admin.'
          : 'Absensi ditolak oleh sistem keamanan. Periksa alasan penolakan.',
    });
  }

  // --- Riwayat absensi milik staf sendiri ---
  if (method === 'GET' && pathname === '/api/attendance/my-logs') {
    const user = requireAuth(req, res);
    if (!user) return;
    const db = loadDb();
    const logs = db.attendanceLogs
      .filter((l) => l.userId === user.id)
      .slice(0, 50)
      .map((l) => ({
        id: l.id,
        dateKey: l.dateKey,
        type: l.type,
        status: l.status,
        serverTimestamp: l.serverTimestamp,
        isLate: l.isLate,
        lateMinutes: l.lateMinutes,
        faceScore: l.faceScore,
        backgroundScore: l.backgroundScore,
        livenessScore: l.livenessScore,
        distanceMeters: l.distanceMeters,
        flagReasons: l.flagReasons,
        adminDecision: l.adminDecision,
      }));
    return sendJson(res, 200, { logs });
  }

  // ==================== ADMIN ROUTES ====================

  if (method === 'GET' && pathname === '/api/admin/overview') {
    const admin = requireAuth(req, res, 'ADMIN');
    if (!admin) return;
    const db = loadDb();
    const win = evaluateAttendanceWindow(db.config.schedule);
    const todayLogs = db.attendanceLogs.filter((l) => l.dateKey === win.dateKey);
    const staffList = db.users.filter((u) => u.role === 'STAFF');
    return sendJson(res, 200, {
      dateKey: win.dateKey,
      serverTimeIso: win.serverTimeIso,
      ntp: getNtpStatus(),
      simulation: getSimulationState(),
      stats: {
        totalStaff: staffList.length,
        activeStaff: staffList.filter((u) => u.active).length,
        enrolledFaces: staffList.filter((u) => u.faceRegistered).length,
        todayTotal: todayLogs.length,
        todayValid: todayLogs.filter((l) => l.status === 'VALID').length,
        todayFlagged: todayLogs.filter((l) => l.status === 'FLAGGED').length,
        todayRejected: todayLogs.filter((l) => l.status === 'REJECTED').length,
        allFlagged: db.attendanceLogs.filter((l) => l.status === 'FLAGGED').length,
      },
      config: db.config,
    });
  }

  if (method === 'GET' && pathname === '/api/admin/staff') {
    if (!requireAuth(req, res, 'ADMIN')) return;
    const db = loadDb();
    return sendJson(res, 200, {
      staff: db.users.map(sanitizeUser),
    });
  }

  if (method === 'POST' && pathname === '/api/admin/staff') {
    if (!requireAuth(req, res, 'ADMIN')) return;
    const body = await readJsonBody(req);
    try {
      const created = createUser({
        nip: body.nip,
        name: body.name,
        position: body.position,
        role: body.role === 'ADMIN' ? 'ADMIN' : 'STAFF',
        password: body.password || 'staf123',
      });
      return sendJson(res, 201, { user: sanitizeUser(created) });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  const resetFaceMatch = pathname.match(/^\/api\/admin\/staff\/([^/]+)\/reset-face$/);
  if (method === 'POST' && resetFaceMatch) {
    if (!requireAuth(req, res, 'ADMIN')) return;
    const staffId = resetFaceMatch[1];
    const db = loadDb();
    const target = db.users.find((u) => u.id === staffId);
    if (!target) return sendJson(res, 404, { error: 'Staf tidak ditemukan.' });
    target.faceRegistered = false;
    target.faceEmbeddingEncrypted = null;
    target.faceRegisteredAt = null;
    target.faceBackgroundScoreAtEnroll = null;
    target.deviceBinding = null;
    saveDb(db);
    return sendJson(res, 200, { ok: true, user: sanitizeUser(target) });
  }

  const toggleActiveMatch = pathname.match(/^\/api\/admin\/staff\/([^/]+)\/toggle-active$/);
  if (method === 'POST' && toggleActiveMatch) {
    if (!requireAuth(req, res, 'ADMIN')) return;
    const staffId = toggleActiveMatch[1];
    const db = loadDb();
    const target = db.users.find((u) => u.id === staffId);
    if (!target) return sendJson(res, 404, { error: 'Staf tidak ditemukan.' });
    if (target.role === 'ADMIN' && target.active) {
      return sendJson(res, 400, { error: 'Akun Administrator tidak dapat dinonaktifkan.' });
    }
    target.active = !target.active;
    saveDb(db);
    return sendJson(res, 200, { ok: true, user: sanitizeUser(target) });
  }

  if (method === 'GET' && pathname === '/api/admin/settings') {
    if (!requireAuth(req, res, 'ADMIN')) return;
    const db = loadDb();
    return sendJson(res, 200, {
      config: db.config,
      simulation: getSimulationState(),
      ntp: getNtpStatus(),
    });
  }

  if (method === 'PUT' && pathname === '/api/admin/settings') {
    if (!requireAuth(req, res, 'ADMIN')) return;
    const body = await readJsonBody(req);
    const db = loadDb();

    if (body.geofence) {
      const g = body.geofence;
      const lat = Number(g.latitude);
      const lon = Number(g.longitude);
      const radius = Number(g.radiusMeters);
      const maxAcc = Number(g.maxAccuracyMeters);
      if (Number.isNaN(lat) || Math.abs(lat) > 90 || Number.isNaN(lon) || Math.abs(lon) > 180) {
        return sendJson(res, 400, { error: 'Koordinat kantor tidak valid.' });
      }
      if (Number.isNaN(radius) || radius < 10 || radius > 2000) {
        return sendJson(res, 400, { error: 'Radius geofence harus antara 10 hingga 2000 meter.' });
      }
      db.config.geofence = {
        officeName: String(g.officeName || db.config.geofence.officeName).trim(),
        latitude: lat,
        longitude: lon,
        radiusMeters: radius,
        maxAccuracyMeters: Number.isNaN(maxAcc) ? db.config.geofence.maxAccuracyMeters : Math.max(5, maxAcc),
        strictMockCheck: Boolean(g.strictMockCheck),
      };
    }

    if (body.schedule) {
      const s = body.schedule;
      const sanitizeSlot = (slot, fallback) => ({
        label: String(slot?.label || fallback.label).trim(),
        openHour: Math.max(0, Math.min(23, Number(slot?.openHour ?? fallback.openHour))),
        openMinute: Math.max(0, Math.min(59, Number(slot?.openMinute ?? fallback.openMinute))),
        targetHour: Math.max(0, Math.min(23, Number(slot?.targetHour ?? fallback.targetHour))),
        targetMinute: Math.max(0, Math.min(59, Number(slot?.targetMinute ?? fallback.targetMinute))),
        closeHour: Math.max(0, Math.min(23, Number(slot?.closeHour ?? fallback.closeHour))),
        closeMinute: Math.max(0, Math.min(59, Number(slot?.closeMinute ?? fallback.closeMinute))),
      });
      db.config.schedule = {
        checkIn: sanitizeSlot(s.checkIn, db.config.schedule.checkIn),
        checkOut: sanitizeSlot(s.checkOut, db.config.schedule.checkOut),
      };
    }

    if (body.backgroundTemplate?.signature) {
      const sig = body.backgroundTemplate.signature;
      db.config.backgroundTemplate = {
        isCustomUploaded: true,
        updatedAt: formatWibIso(),
        description: String(
          body.backgroundTemplate.description || 'Template referensi kustom diunggah oleh Admin.'
        ),
        signature: {
          blueRatioMin: Math.max(0.08, Math.min(0.85, Number(sig.blueRatioMin ?? 0.24))),
          blueHueMin: Number(sig.blueHueMin ?? 190),
          blueHueMax: Number(sig.blueHueMax ?? 245),
          blueSatMin: Number(sig.blueSatMin ?? 0.22),
          centerWhiteRatioMin: Math.max(0.02, Math.min(0.6, Number(sig.centerWhiteRatioMin ?? 0.06))),
          verticalEdgeRatioMin: Math.max(0.03, Math.min(0.6, Number(sig.verticalEdgeRatioMin ?? 0.08))),
          zoneVector: Array.isArray(sig.zoneVector)
            ? sig.zoneVector.slice(0, 12).map((n) => Number(n) || 0)
            : db.config.backgroundTemplate.signature.zoneVector,
          dominantRgb: Array.isArray(sig.dominantRgb)
            ? sig.dominantRgb.slice(0, 3).map((n) => Math.max(0, Math.min(255, Math.round(Number(n) || 0))))
            : db.config.backgroundTemplate.signature.dominantRgb,
        },
      };
    }

    saveDb(db);
    return sendJson(res, 200, { ok: true, config: db.config });
  }

  if (method === 'POST' && pathname === '/api/admin/time-simulation') {
    if (!requireAuth(req, res, 'ADMIN')) return;
    const body = await readJsonBody(req);
    try {
      const state = setSimulationTime(body.active ? body.targetTimeIso : null);
      const db = loadDb();
      return sendJson(res, 200, {
        ok: true,
        simulation: state,
        window: evaluateAttendanceWindow(db.config.schedule),
      });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (method === 'GET' && pathname === '/api/admin/logs') {
    if (!requireAuth(req, res, 'ADMIN')) return;
    const db = loadDb();
    const statusFilter = (searchParams.get('status') || '').toUpperCase();
    const typeFilter = (searchParams.get('type') || '').toUpperCase();
    const query = (searchParams.get('q') || '').trim().toLowerCase();

    const filtered = db.attendanceLogs.filter((l) => {
      if (statusFilter && statusFilter !== 'ALL' && l.status !== statusFilter) return false;
      if (typeFilter && typeFilter !== 'ALL' && l.type !== typeFilter) return false;
      if (
        query &&
        !l.userName.toLowerCase().includes(query) &&
        !l.userNip.toLowerCase().includes(query)
      ) {
        return false;
      }
      return true;
    });

    const summary = filtered.slice(0, 300).map((l) => ({
      id: l.id,
      userId: l.userId,
      userNip: l.userNip,
      userName: l.userName,
      dateKey: l.dateKey,
      type: l.type,
      isLate: l.isLate,
      lateMinutes: l.lateMinutes,
      serverTimestamp: l.serverTimestamp,
      deviceTimestamp: l.deviceTimestamp,
      clockOffsetSeconds: l.clockOffsetSeconds,
      coordinates: l.coordinates,
      distanceMeters: l.distanceMeters,
      accuracyMeters: l.accuracyMeters,
      faceScore: l.faceScore,
      backgroundScore: l.backgroundScore,
      livenessScore: l.livenessScore,
      status: l.status,
      adminDecision: l.adminDecision,
      flagReasons: l.flagReasons,
      deviceLabel: l.deviceLabel,
      hasSnapshot: Boolean(l.snapshotEncrypted),
    }));

    return sendJson(res, 200, { logs: summary, total: filtered.length });
  }

  const logDetailMatch = pathname.match(/^\/api\/admin\/logs\/([^/]+)$/);
  if (method === 'GET' && logDetailMatch) {
    if (!requireAuth(req, res, 'ADMIN')) return;
    const logId = logDetailMatch[1];
    const db = loadDb();
    const entry = db.attendanceLogs.find((l) => l.id === logId);
    if (!entry) return sendJson(res, 404, { error: 'Log absensi tidak ditemukan.' });
    const decryptedSnapshot = entry.snapshotEncrypted ? decryptText(entry.snapshotEncrypted) : null;
    return sendJson(res, 200, {
      log: {
        ...entry,
        snapshotEncrypted: undefined,
        snapshotDataUrl: decryptedSnapshot,
      },
    });
  }

  const logDecisionMatch = pathname.match(/^\/api\/admin\/logs\/([^/]+)\/decision$/);
  if (method === 'POST' && logDecisionMatch) {
    const admin = requireAuth(req, res, 'ADMIN');
    if (!admin) return;
    const logId = logDecisionMatch[1];
    const body = await readJsonBody(req);
    const db = loadDb();
    const entry = db.attendanceLogs.find((l) => l.id === logId);
    if (!entry) return sendJson(res, 404, { error: 'Log absensi tidak ditemukan.' });
    const decision = String(body.decision || '').toUpperCase();
    if (!['APPROVED', 'REJECTED'].includes(decision)) {
      return sendJson(res, 400, { error: 'Keputusan harus APPROVED atau REJECTED.' });
    }
    entry.status = decision === 'APPROVED' ? 'VALID' : 'REJECTED';
    entry.adminDecision = {
      decision,
      note: String(body.note || '').slice(0, 300),
      by: admin.name,
      at: formatWibIso(),
    };
    saveDb(db);
    return sendJson(res, 200, { ok: true, status: entry.status, adminDecision: entry.adminDecision });
  }

  if (method === 'GET' && pathname === '/api/admin/export-csv') {
    if (!requireAuth(req, res, 'ADMIN')) return;
    const db = loadDb();
    const statusFilter = (searchParams.get('status') || '').toUpperCase();
    const typeFilter = (searchParams.get('type') || '').toUpperCase();
    const rows = db.attendanceLogs.filter((l) => {
      if (statusFilter && statusFilter !== 'ALL' && l.status !== statusFilter) return false;
      if (typeFilter && typeFilter !== 'ALL' && l.type !== typeFilter) return false;
      return true;
    });

    const header = [
      'ID',
      'Tanggal',
      'NIP',
      'Nama',
      'Tipe',
      'Status',
      'Waktu Server (WIB)',
      'Waktu Perangkat',
      'Offset Jam (dtk)',
      'Terlambat (mnt)',
      'Latitude',
      'Longitude',
      'Jarak (m)',
      'Akurasi GPS (m)',
      'Skor Wajah (%)',
      'Skor Latar (%)',
      'Skor Liveness (%)',
      'Alasan Flag',
      'Keputusan Admin',
    ];
    const lines = [header.map(csvCell).join(',')];
    for (const r of rows) {
      lines.push(
        [
          r.id,
          r.dateKey,
          r.userNip,
          r.userName,
          r.type,
          r.status,
          r.serverTimestamp,
          r.deviceTimestamp,
          r.clockOffsetSeconds,
          r.lateMinutes || 0,
          r.coordinates?.latitude ?? '',
          r.coordinates?.longitude ?? '',
          r.distanceMeters ?? '',
          r.accuracyMeters ?? '',
          Math.round((r.faceScore || 0) * 100),
          Math.round((r.backgroundScore || 0) * 100),
          Math.round((r.livenessScore || 0) * 100),
          (r.flagReasons || []).join(' | '),
          r.adminDecision ? `${r.adminDecision.decision} oleh ${r.adminDecision.by}` : '',
        ]
          .map(csvCell)
          .join(',')
      );
    }

    const bom = '\uFEFF';
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="laporan-absensi-tec.csv"',
      'Cache-Control': 'no-store',
    });
    return res.end(bom + lines.join('\n'));
  }

  return sendJson(res, 404, { error: `Endpoint API tidak ditemukan: ${method} ${pathname}` });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    serveStatic(req, res, url.pathname);
  } catch (err) {
    if (err?.message === 'PAYLOAD_TOO_LARGE') {
      return sendJson(res, 413, { error: 'Ukuran data terlalu besar.' });
    }
    if (err?.message === 'INVALID_JSON') {
      return sendJson(res, 400, { error: 'Format JSON tidak valid.' });
    }
    console.error('[TEC Server Error]', err);
    return sendJson(res, 500, { error: 'Terjadi kesalahan internal pada server.' });
  }
});

// Hanya jalankan listen jika dipanggil langsung
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(process.cwd(), 'server/index.js')) {
  loadDb();
  syncWithNtp().then((ntp) => {
    console.log(`[TEC Time] Source: ${ntp.source} (offset: ${ntp.offsetMs}ms)`);
  });
  server.listen(PORT, HOST, () => {
    console.log(`Tokyo Education Centre Attendance Server berjalan di http://${HOST}:${PORT}`);
  });
}

export { server };
