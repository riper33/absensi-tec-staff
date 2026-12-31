const ANALYSIS_W = 160;
const ANALYSIS_H = 120;

function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

function captureCanvas(sourceEl, w = ANALYSIS_W, h = ANALYSIS_H) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(sourceEl, 0, 0, w, h);
  return { canvas, ctx, imageData: ctx.getImageData(0, 0, w, h) };
}

/**
 * Menganalisis area latar belakang (di luar siluet wajah/bahu tengah)
 * untuk dicocokkan dengan template dinding panel biru vertikal resepsionis TEC.
 */
export function analyzeBackgroundFromSource(sourceEl) {
  const { imageData } = captureCanvas(sourceEl, ANALYSIS_W, ANALYSIS_H);
  const { data, width, height } = imageData;

  let bgCount = 0;
  let blueCount = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let lumSum = 0;
  let lumSqSum = 0;

  let centerWhiteCount = 0;
  let centerTopCount = 0;
  let vEdgeStrong = 0;
  let vEdgeTotal = 0;

  const zoneSums = new Array(12).fill(0);
  const zoneCounts = new Array(12).fill(0);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const nx = x / width;
      const ny = y / height;

      // Area tengah-atas (tempat bingkai persegi putih berlogo TEC biasanya berada)
      if (nx >= 0.30 && nx <= 0.70 && ny >= 0.04 && ny <= 0.32) {
        centerTopCount++;
        const { s, v } = rgbToHsv(r, g, b);
        if (v > 0.74 && s < 0.24) {
          centerWhiteCount++;
        }
      }

      // Abaikan siluet oval wajah & tubuh bagian tengah
      const dx = (nx - 0.5) / 0.26;
      const dy = (ny - 0.56) / 0.38;
      if (dx * dx + dy * dy < 1.0) continue;

      bgCount++;
      sumR += r;
      sumG += g;
      sumB += b;

      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      lumSum += lum;
      lumSqSum += lum * lum;

      const { h, s, v } = rgbToHsv(r, g, b);
      if (h >= 188 && h <= 250 && s >= 0.18 && v >= 0.14) {
        blueCount++;
      }

      // Grid 4x3 untuk vektor distribusi latar
      const gx = Math.min(3, Math.floor(nx * 4));
      const gy = Math.min(2, Math.floor(ny * 3));
      const zoneIdx = gy * 4 + gx;
      zoneSums[zoneIdx] += (b - r * 0.5 + 128) / 255;
      zoneCounts[zoneIdx]++;

      // Deteksi pola garis vertikal (panel kayu/PVC biru vertikal)
      if (x > 0 && x < width - 1) {
        const leftIdx = (y * width + (x - 1)) * 4;
        const rightIdx = (y * width + (x + 1)) * 4;
        const lLum = 0.299 * data[leftIdx] + 0.587 * data[leftIdx + 1] + 0.114 * data[leftIdx + 2];
        const rLum = 0.299 * data[rightIdx] + 0.587 * data[rightIdx + 1] + 0.114 * data[rightIdx + 2];
        vEdgeTotal++;
        if (Math.abs(rLum - lLum) > 14) vEdgeStrong++;
      }
    }
  }

  const safeBg = Math.max(1, bgCount);
  const meanLum = lumSum / safeBg;
  const variance = Math.max(0, lumSqSum / safeBg - meanLum * meanLum);
  const zoneVector = zoneSums.map((sum, i) =>
    zoneCounts[i] > 0 ? Math.round((sum / zoneCounts[i]) * 1000) / 1000 : 0.45
  );

  return {
    blueRatio: Math.round((blueCount / safeBg) * 1000) / 1000,
    centerWhiteRatio: Math.round((centerWhiteCount / Math.max(1, centerTopCount)) * 1000) / 1000,
    verticalEdgeRatio: Math.round((vEdgeStrong / Math.max(1, vEdgeTotal)) * 1000) / 1000,
    dominantRgb: [
      Math.round(sumR / safeBg),
      Math.round(sumG / safeBg),
      Math.round(sumB / safeBg),
    ],
    zoneVector,
    isUniformSolid: variance < 0.0022,
  };
}

/**
 * Menghasilkan descriptor embedding wajah 64-dimensi dari region oval wajah tengah
 * (grid luminansi + gradien horizontal/vertikal yang dinormalisasi).
 */
export function extractFaceEmbedding(videoEl) {
  const { ctx } = captureCanvas(videoEl, 160, 120);
  // Crop region wajah di tengah
  const faceX = 48;
  const faceY = 24;
  const faceW = 64;
  const faceH = 72;
  const crop = ctx.getImageData(faceX, faceY, faceW, faceH);
  const { data } = crop;

  const vector = [];
  const gridX = 8;
  const gridY = 8;
  const cellW = faceW / gridX;
  const cellH = faceH / gridY;

  for (let gy = 0; gy < gridY; gy++) {
    for (let gx = 0; gx < gridX; gx++) {
      let sum = 0;
      let count = 0;
      const startX = Math.floor(gx * cellW);
      const endX = Math.floor((gx + 1) * cellW);
      const startY = Math.floor(gy * cellH);
      const endY = Math.floor((gy + 1) * cellH);
      for (let y = startY; y < endY; y++) {
        for (let x = startX; x < endX; x++) {
          const i = (y * faceW + x) * 4;
          const lum = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
          sum += lum;
          count++;
        }
      }
      vector.push(count > 0 ? sum / count : 0);
    }
  }

  // Zero-mean + L2 normalize agar lebih tahan terhadap perubahan pencahayaan ringan
  const mean = vector.reduce((a, b) => a + b, 0) / vector.length;
  const centered = vector.map((v) => v - mean + 0.5);
  const norm = Math.sqrt(centered.reduce((a, b) => a + b * b, 0)) || 1;
  return centered.map((v) => Math.round((v / norm) * 10000) / 10000);
}

export function captureSnapshotDataUrl(videoEl, meta = {}, maxWidth = 560) {
  const vw = videoEl.videoWidth || 640;
  const vh = videoEl.videoHeight || 480;
  const scale = Math.min(1, maxWidth / vw);
  const w = Math.round(vw * scale);
  const h = Math.round(vh * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(videoEl, 0, 0, w, h);

  // Watermark bawah: logo label, tanggal & jam server, serta koordinat lokasi GPS
  const barH = Math.max(52, Math.round(h * 0.145));
  ctx.fillStyle = 'rgba(10, 26, 52, 0.80)';
  ctx.fillRect(0, h - barH, w, barH);

  ctx.fillStyle = '#5da0ff';
  ctx.fillRect(0, h - barH, w, 2);

  const fontSizeMain = Math.max(11, Math.round(w * 0.025));
  const fontSizeSub = Math.max(10, Math.round(w * 0.021));
  const padX = Math.max(10, Math.round(w * 0.022));

  const line1 = [
    'TOKYO EDUCATION CENTRE',
    meta.userLabel || '',
    meta.timestampText || '',
  ]
    .filter(Boolean)
    .join('  |  ');

  const line2 = meta.locationText
    ? `Lokasi: ${meta.locationText}`
    : 'Lokasi: GPS tidak tersedia';

  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${fontSizeMain}px "Segoe UI", system-ui, Arial, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.fillText(line1, padX, h - barH * 0.66, w - padX * 2);

  ctx.fillStyle = '#dbe8fa';
  ctx.font = `500 ${fontSizeSub}px "Segoe UI", system-ui, Arial, sans-serif`;
  ctx.fillText(line2, padX, h - barH * 0.28, w - padX * 2);

  return canvas.toDataURL('image/jpeg', 0.78);
}

/**
 * Analisis anti-spoof pada frame wajah:
 * - Moiré risk (rasio energi frekuensi tinggi bergaris berulang)
 * - Screen glare risk (piksel terlalu jenuh / putih silau pantulan layar)
 * - Texture sharpness
 */
export function analyzeAntiSpoofFrame(videoEl) {
  const { imageData } = captureCanvas(videoEl, 120, 90);
  const { data, width, height } = imageData;

  let glarePixels = 0;
  let totalPixels = 0;
  let hfEnergy = 0;
  let gradSum = 0;

  for (let y = 12; y < height - 12; y++) {
    for (let x = 24; x < width - 24; x++) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      totalPixels++;

      if (lum > 246) glarePixels++;

      const prevIdx = (y * width + (x - 1)) * 4;
      const nextIdx = (y * width + (x + 1)) * 4;
      const prevLum = 0.299 * data[prevIdx] + 0.587 * data[prevIdx + 1] + 0.114 * data[prevIdx + 2];
      const nextLum = 0.299 * data[nextIdx] + 0.587 * data[nextIdx + 1] + 0.114 * data[nextIdx + 2];

      const laplacian = Math.abs(2 * lum - prevLum - nextLum);
      hfEnergy += laplacian;
      gradSum += Math.abs(nextLum - prevLum);
    }
  }

  const safe = Math.max(1, totalPixels);
  const glareRatio = glarePixels / safe;
  const meanLap = hfEnergy / safe;
  const meanGrad = gradSum / safe;

  // Pola moiré cenderung menghasilkan lonjakan laplacian tinggi relatif terhadap gradien alami
  const moireRisk = Math.max(0, Math.min(1, (meanLap - 14) / 38));
  const screenGlareRisk = Math.max(0, Math.min(1, glareRatio * 5.2));
  const textureSharpness = Math.max(0, Math.min(1, meanGrad / 22));

  return {
    moireRisk: Math.round(moireRisk * 1000) / 1000,
    screenGlareRisk: Math.round(screenGlareRisk * 1000) / 1000,
    textureSharpness: Math.round(textureSharpness * 1000) / 1000,
  };
}

export function createGrayFrame(videoEl) {
  const { imageData } = captureCanvas(videoEl, 80, 60);
  const { data } = imageData;
  const out = new Float32Array(80 * 60);
  for (let i = 0; i < out.length; i++) {
    const idx = i * 4;
    out[i] = (0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]) / 255;
  }
  return out;
}

export function computeFrameDiff(frameA, frameB) {
  if (!frameA || !frameB || frameA.length !== frameB.length) return 0;
  let sum = 0;
  for (let i = 0; i < frameA.length; i++) {
    sum += Math.abs(frameA[i] - frameB[i]);
  }
  return sum / frameA.length;
}

/**
 * Mengukur perubahan khusus area mata (perkiraan upper-middle oval wajah) untuk deteksi kedipan.
 */
export function computeEyeRegionDiff(frameA, frameB) {
  if (!frameA || !frameB) return 0;
  let sum = 0;
  let count = 0;
  for (let y = 18; y < 30; y++) {
    for (let x = 24; x < 56; x++) {
      const i = y * 80 + x;
      sum += Math.abs(frameA[i] - frameB[i]);
      count++;
    }
  }
  return count > 0 ? sum / count : 0;
}
