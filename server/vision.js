import crypto from 'node:crypto';

// Penyimpanan challenge liveness sekali pakai di memori server (TTL 90 detik)
const activeChallenges = new Map();

const CHALLENGE_POOL = [
  { id: 'BLINK', label: 'Kedipkan mata 2 kali perlahan', action: 'blink' },
  { id: 'TURN_LEFT', label: 'Tolehkan kepala sedikit ke kiri', action: 'head_left' },
  { id: 'TURN_RIGHT', label: 'Tolehkan kepala sedikit ke kanan', action: 'head_right' },
  { id: 'NOD', label: 'Anggukkan kepala perlahan', action: 'nod' },
];

export function issueLivenessChallenge(userId) {
  const now = Date.now();
  // Bersihkan challenge kedaluwarsa
  for (const [token, entry] of activeChallenges.entries()) {
    if (entry.expiresAt < now) activeChallenges.delete(token);
  }
  const picked = CHALLENGE_POOL[crypto.randomInt(0, CHALLENGE_POOL.length)];
  const token = crypto.randomBytes(18).toString('base64url');
  const expiresAt = now + 90 * 1000;
  activeChallenges.set(token, {
    userId,
    challenge: picked,
    issuedAt: now,
    expiresAt,
    used: false,
  });
  return {
    challengeToken: token,
    challenge: picked,
    expiresAtIso: new Date(expiresAt).toISOString(),
    ttlSeconds: 90,
  };
}

export function consumeLivenessChallenge(token, userId) {
  const entry = activeChallenges.get(token);
  if (!entry) {
    return { ok: false, reason: 'CHALLENGE_MISSING: Token tantangan liveness tidak ditemukan atau kedaluwarsa.' };
  }
  if (entry.used) {
    return { ok: false, reason: 'CHALLENGE_REUSED: Token tantangan sudah pernah digunakan (indikasi replay).' };
  }
  if (entry.userId !== userId) {
    return { ok: false, reason: 'CHALLENGE_USER_MISMATCH: Token tantangan bukan milik akun ini.' };
  }
  if (Date.now() > entry.expiresAt) {
    activeChallenges.delete(token);
    return { ok: false, reason: 'CHALLENGE_EXPIRED: Waktu tantangan liveness habis, silakan ulangi.' };
  }
  entry.used = true;
  activeChallenges.delete(token);
  return { ok: true, challenge: entry.challenge, elapsedMs: Date.now() - entry.issuedAt };
}

export function cosineSimilarity(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    const a = Number(vecA[i]) || 0;
    const b = Number(vecB[i]) || 0;
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  if (normA === 0 || normB === 0) return 0;
  return Math.max(0, Math.min(1, dot / (Math.sqrt(normA) * Math.sqrt(normB))));
}

function rgbDistanceScore(rgbA, rgbB) {
  if (!Array.isArray(rgbA) || !Array.isArray(rgbB) || rgbA.length !== 3 || rgbB.length !== 3) {
    return 0.5;
  }
  const dr = rgbA[0] - rgbB[0];
  const dg = rgbA[1] - rgbB[1];
  const db = rgbA[2] - rgbB[2];
  const dist = Math.sqrt(dr * dr + dg * dg + db * db);
  const maxDist = 260;
  return Math.max(0, Math.min(1, 1 - dist / maxDist));
}

export function evaluateBackgroundMatch(bgMetrics, template, thresholds) {
  const flags = [];
  const sig = template?.signature;
  if (!bgMetrics || typeof bgMetrics !== 'object' || !sig) {
    return {
      score: 0,
      status: 'FLAGGED',
      details: { reason: 'Metrik latar belakang tidak dikirim.' },
      flags: ['BG_METRICS_MISSING: Data analisis latar belakang tidak tersedia.'],
    };
  }

  const blueRatio = Number(bgMetrics.blueRatio || 0);
  const centerWhiteRatio = Number(bgMetrics.centerWhiteRatio || 0);
  const verticalEdgeRatio = Number(bgMetrics.verticalEdgeRatio || 0);
  const dominantRgb = Array.isArray(bgMetrics.dominantRgb) ? bgMetrics.dominantRgb : [128, 128, 128];
  const zoneVector = Array.isArray(bgMetrics.zoneVector) ? bgMetrics.zoneVector : [];
  const isUniformSolid = Boolean(bgMetrics.isUniformSolid);

  // Skor komponen
  const blueScore = Math.max(0, Math.min(1, blueRatio / Math.max(0.05, sig.blueRatioMin * 1.45)));
  const whiteFrameScore = Math.max(
    0,
    Math.min(1, centerWhiteRatio / Math.max(0.03, sig.centerWhiteRatioMin * 1.6))
  );
  const panelEdgeScore = Math.max(
    0,
    Math.min(1, verticalEdgeRatio / Math.max(0.04, sig.verticalEdgeRatioMin * 1.5))
  );
  const colorScore = rgbDistanceScore(dominantRgb, sig.dominantRgb);
  const zoneScore =
    zoneVector.length === sig.zoneVector.length
      ? cosineSimilarity(zoneVector, sig.zoneVector)
      : colorScore * 0.7;

  let totalScore =
    blueScore * 0.38 +
    whiteFrameScore * 0.16 +
    panelEdgeScore * 0.16 +
    colorScore * 0.15 +
    zoneScore * 0.15;

  if (isUniformSolid) {
    totalScore = Math.min(totalScore, 0.32);
    flags.push('BG_FLAT_WALL_OR_SCREEN: Latar terlalu seragam/polos (tidak ada struktur panel atau poster resepsionis).');
  }
  if (blueRatio < sig.blueRatioMin * 0.65) {
    flags.push(
      `BG_BLUE_PANEL_LOW: Dominasi panel biru vertikal hanya ${Math.round(blueRatio * 100)}% (minimum ${Math.round(
        sig.blueRatioMin * 100
      )}%).`
    );
  }
  if (centerWhiteRatio < sig.centerWhiteRatioMin * 0.5) {
    flags.push('BG_LOGO_FRAME_MISSING: Aksen bingkai putih area logo tengah atas tidak terdeteksi.');
  }
  if (verticalEdgeRatio < sig.verticalEdgeRatioMin * 0.55) {
    flags.push('BG_VERTICAL_PATTERN_LOW: Pola garis panel biru vertikal tidak sesuai referensi.');
  }

  const rounded = Math.round(totalScore * 1000) / 1000;
  let status = 'VALID';
  if (rounded < thresholds.backgroundValid) {
    status = 'FLAGGED';
    if (flags.length === 0) {
      flags.push(
        `BG_MISMATCH: Skor kecocokan latar (${Math.round(rounded * 100)}%) di bawah ambang batas (${Math.round(
          thresholds.backgroundValid * 100
        )}%).`
      );
    }
  }

  return {
    score: rounded,
    status,
    flags,
    details: {
      blueRatio: Math.round(blueRatio * 1000) / 1000,
      centerWhiteRatio: Math.round(centerWhiteRatio * 1000) / 1000,
      verticalEdgeRatio: Math.round(verticalEdgeRatio * 1000) / 1000,
      colorScore: Math.round(colorScore * 1000) / 1000,
      zoneScore: Math.round(zoneScore * 1000) / 1000,
      dominantRgb,
    },
  };
}

export function evaluateLiveness(livenessMetrics, thresholds) {
  const flags = [];
  if (!livenessMetrics || typeof livenessMetrics !== 'object') {
    return {
      score: 0,
      status: 'REJECTED',
      flags: ['LIVENESS_MISSING: Data liveness detection tidak tersedia.'],
    };
  }

  const motionScore = Math.max(0, Math.min(1, Number(livenessMetrics.motionScore || 0)));
  const blinkDetected = Boolean(livenessMetrics.blinkDetected);
  const challengeSatisfied = Boolean(livenessMetrics.challengeSatisfied);
  const moireRisk = Math.max(0, Math.min(1, Number(livenessMetrics.moireRisk || 0)));
  const screenGlareRisk = Math.max(0, Math.min(1, Number(livenessMetrics.screenGlareRisk || 0)));
  const textureSharpness = Math.max(0, Math.min(1, Number(livenessMetrics.textureSharpness || 0)));
  const frameDeltaVariance = Number(livenessMetrics.frameDeltaVariance || 0);

  let score =
    (challengeSatisfied ? 0.36 : 0.05) +
    (blinkDetected ? 0.16 : 0.04) +
    motionScore * 0.22 +
    textureSharpness * 0.14 +
    (1 - moireRisk) * 0.06 +
    (1 - screenGlareRisk) * 0.06;

  if (!challengeSatisfied) {
    flags.push('LIVENESS_CHALLENGE_FAILED: Tantangan gerakan liveness belum terpenuhi.');
  }
  if (frameDeltaVariance < 0.008) {
    score = Math.min(score, 0.38);
    flags.push('LIVENESS_STATIC_IMAGE: Frame terlihat statis (potensi foto/gambar diam).');
  }
  if (moireRisk > 0.62) {
    score = Math.min(score, 0.45);
    flags.push('LIVENESS_MOIRE_DETECTED: Terdeteksi pola moiré tinggi (potensi foto dari layar HP/monitor).');
  }
  if (screenGlareRisk > 0.72) {
    score = Math.min(score, 0.50);
    flags.push('LIVENESS_SCREEN_GLARE: Pantulan cahaya layar berlebih terdeteksi pada area wajah.');
  }

  const rounded = Math.round(Math.max(0, Math.min(1, score)) * 1000) / 1000;
  let status = 'VALID';
  if (rounded < 0.45) {
    status = 'REJECTED';
  } else if (rounded < thresholds.livenessValid) {
    status = 'FLAGGED';
  }

  return {
    score: rounded,
    status,
    flags,
    details: {
      motionScore: Math.round(motionScore * 1000) / 1000,
      blinkDetected,
      challengeSatisfied,
      moireRisk: Math.round(moireRisk * 1000) / 1000,
      screenGlareRisk: Math.round(screenGlareRisk * 1000) / 1000,
      textureSharpness: Math.round(textureSharpness * 1000) / 1000,
    },
  };
}

export function evaluateFaceMatch(liveEmbedding, storedEmbedding, thresholds) {
  if (!Array.isArray(liveEmbedding) || liveEmbedding.length < 16) {
    return {
      score: 0,
      status: 'REJECTED',
      flags: ['FACE_EMBEDDING_INVALID: Vektor wajah live tidak valid atau wajah tidak terdeteksi jelas.'],
    };
  }
  if (!Array.isArray(storedEmbedding) || storedEmbedding.length !== liveEmbedding.length) {
    return {
      score: 0,
      status: 'REJECTED',
      flags: ['FACE_NOT_ENROLLED: Embedding wajah staf belum terdaftar atau perlu registrasi ulang.'],
    };
  }

  const sim = cosineSimilarity(liveEmbedding, storedEmbedding);
  const rounded = Math.round(sim * 1000) / 1000;
  const flags = [];
  let status = 'VALID';

  if (rounded < thresholds.faceMatchFlag) {
    status = 'REJECTED';
    flags.push(
      `FACE_MISMATCH: Kecocokan wajah rendah (${Math.round(rounded * 100)}%, minimum ${Math.round(
        thresholds.faceMatchValid * 100
      )}%).`
    );
  } else if (rounded < thresholds.faceMatchValid) {
    status = 'FLAGGED';
    flags.push(
      `FACE_LOW_CONFIDENCE: Skor wajah ${Math.round(rounded * 100)}% di zona verifikasi manual (perlu review admin).`
    );
  }

  return { score: rounded, status, flags };
}
