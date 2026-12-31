import { initAdmin, loadAdminDashboard } from './admin.js';
import {
  apiRequest,
  collectDeviceMeta,
  escapeHtml,
  formatCountdown,
  formatWibTimeOnly,
  getToken,
  setToken,
} from './api.js';
import { blockUploadOnElement, startFrontCamera, stopCamera } from './camera.js';
import { requestGpsPosition } from './geo-client.js';
import {
  analyzeAntiSpoofFrame,
  analyzeBackgroundFromSource,
  captureSnapshotDataUrl,
  computeEyeRegionDiff,
  computeFrameDiff,
  createGrayFrame,
  extractFaceEmbedding,
} from './vision-client.js';

const state = {
  user: null,
  windowInfo: null,
  serverOffsetMs: 0,
  tickTimer: null,
  // Onboarding
  onboardInterval: null,
  onboardFacingMode: null,
  onboardBgMetrics: null,
  // Attendance
  attInterval: null,
  attChallenge: null,
  attFacingMode: null,
  attGps: null,
  attLivenessReady: false,
  attPrevFrame: null,
  attMotionAccum: 0,
  attBlinkCount: 0,
  attFrameDeltaSamples: [],
  attLastSpoof: { moireRisk: 0, screenGlareRisk: 0, textureSharpness: 0.5 },
  attLastBg: null,
};

function showAlert(message, type = 'ok') {
  const el = document.getElementById('globalAlert');
  el.textContent = message;
  el.className = `alert alert-${type}`;
  el.classList.remove('hidden');
  clearTimeout(showAlert._timer);
  showAlert._timer = setTimeout(() => {
    el.classList.add('hidden');
  }, 6000);
}

function showView(viewId) {
  ['viewLogin', 'viewStaff', 'viewAdmin'].forEach((id) => {
    document.getElementById(id).classList.toggle('hidden', id !== viewId);
  });
  document.getElementById('logoutBtn').classList.toggle('hidden', viewId === 'viewLogin');
}

function stopAllMediaLoops() {
  if (state.onboardInterval) {
    clearInterval(state.onboardInterval);
    state.onboardInterval = null;
  }
  if (state.attInterval) {
    clearInterval(state.attInterval);
    state.attInterval = null;
  }
  stopCamera(document.getElementById('onboardVideo'));
  stopCamera(document.getElementById('attVideo'));
}

function computeServerNowMs() {
  return Date.now() + state.serverOffsetMs;
}

function formatWibClock(ms) {
  const shifted = new Date(ms + 7 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())} WIB`;
}

function updateLiveClocks() {
  const nowServer = computeServerNowMs();
  document.getElementById('globalClock').textContent = formatWibClock(nowServer);

  const lockedServerEl = document.getElementById('lockedServerTime');
  const lockedDeviceEl = document.getElementById('lockedDeviceTime');
  const lockedOffsetEl = document.getElementById('lockedClockOffset');
  if (lockedServerEl && lockedDeviceEl && lockedOffsetEl) {
    lockedServerEl.textContent = formatWibClock(nowServer);
    lockedDeviceEl.textContent = new Date().toLocaleTimeString('id-ID', { hour12: false });
    const diffSec = Math.round((Date.now() - nowServer) / 1000);
    lockedOffsetEl.textContent = `${diffSec >= 0 ? '+' : ''}${diffSec} detik`;
  }

  // Hitung mundur
  if (state.windowInfo && state.windowInfo._syncedAtMs) {
    const elapsed = Date.now() - state.windowInfo._syncedAtMs;
    if (!state.windowInfo.allowed && state.windowInfo.nextWindow) {
      const rem = Math.max(0, state.windowInfo.nextWindow.msUntilOpen - elapsed);
      document.getElementById('countdownTimer').textContent = formatCountdown(rem);
      if (rem === 0 && !updateLiveClocks._reloading) {
        updateLiveClocks._reloading = true;
        refreshTimeAndSession().finally(() => {
          updateLiveClocks._reloading = false;
        });
      }
    } else if (state.windowInfo.allowed && state.windowInfo.activeSession) {
      const rem = Math.max(0, state.windowInfo.activeSession.msRemaining - elapsed);
      document.getElementById('sessionRemainingTimer').textContent = formatCountdown(rem);
    }
  }
}

async function refreshTimeAndSession() {
  try {
    const data = await apiRequest('/api/time');
    state.windowInfo = { ...data, _syncedAtMs: Date.now() };
    state.serverOffsetMs = data.serverTimeMs - Date.now();

    document.getElementById('globalClockSource').textContent = data.simulationActive
      ? 'Simulasi Admin Aktif'
      : `Sumber: ${data.ntp?.source || 'server'}`;
    document.getElementById('simBanner').classList.toggle('hidden', !data.simulationActive);

    const ci = data.schedule.checkIn;
    const co = data.schedule.checkOut;
    const fmt = (h, m) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    document.getElementById('loginScheduleIn').textContent =
      `${fmt(ci.openHour, ci.openMinute)} - ${fmt(ci.closeHour, ci.closeMinute)} WIB (Target ${fmt(
        ci.targetHour,
        ci.targetMinute
      )})`;
    document.getElementById('loginScheduleOut').textContent =
      `${fmt(co.openHour, co.openMinute)} - ${fmt(co.closeHour, co.closeMinute)} WIB (Target ${fmt(
        co.targetHour,
        co.targetMinute
      )})`;
    document.getElementById('loginOfficeInfo').textContent =
      `${data.geofence.officeName} (radius ${data.geofence.radiusMeters}m)`;

    document.getElementById('loginWindowStatus').innerHTML = data.allowed
      ? `<span class="text-ok">Terbuka:</span> ${escapeHtml(data.activeSession.label)} (${escapeHtml(
          data.activeSession.openText
        )} - ${escapeHtml(data.activeSession.closeText)} WIB)`
      : `<span class="text-warn">Terkunci:</span> Sesi berikutnya ${escapeHtml(
          data.nextWindow.label
        )} pukul ${escapeHtml(data.nextWindow.openText)} WIB`;

    if (state.user && state.user.role === 'STAFF') {
      renderStaffView();
    }
  } catch (err) {
    document.getElementById('globalClockSource').textContent = 'Gagal sinkron waktu server';
  }
}

function renderStaffView() {
  stopAllMediaLoops();
  showView('viewStaff');

  const u = state.user;
  document.getElementById('staffName').textContent = `${u.name} (${u.nip})`;
  document.getElementById('staffMeta').textContent = `${u.position} · ${
    u.faceRegistered ? 'Wajah & perangkat terdaftar' : 'Belum registrasi wajah awal'
  }`;

  const lockedEl = document.getElementById('staffLockedPanel');
  const onboardEl = document.getElementById('staffOnboardingPanel');
  const attEl = document.getElementById('staffAttendancePanel');
  const histEl = document.getElementById('staffHistoryPanel');

  lockedEl.classList.add('hidden');
  onboardEl.classList.add('hidden');
  attEl.classList.add('hidden');
  histEl.classList.add('hidden');

  if (!u.faceRegistered) {
    onboardEl.classList.remove('hidden');
    return;
  }

  if (!state.windowInfo || !state.windowInfo.allowed) {
    lockedEl.classList.remove('hidden');
    const nw = state.windowInfo?.nextWindow;
    if (nw) {
      document.getElementById('countdownLabel').textContent =
        `Hitung mundur ke ${nw.label} (${nw.openText} WIB${nw.isTomorrow ? ' besok' : ''})`;
    }
    return;
  }

  attEl.classList.remove('hidden');
  const sess = state.windowInfo.activeSession;
  document.getElementById('activeSessionTitle').textContent = sess.label;
  document.getElementById('activeSessionMeta').textContent =
    `Jendela dibuka ${sess.openText} - ${sess.closeText} WIB · Target ${sess.targetText} WIB${
      state.windowInfo.isLate ? ` (Terlambat ${state.windowInfo.lateMinutes} menit)` : ''
    }`;
  document.getElementById('activeSessionBadge').textContent =
    state.windowInfo.isLate ? 'Sesi Aktif (Lewat Target)' : 'Sesi Aktif';
  document.getElementById('activeSessionBadge').className =
    state.windowInfo.isLate ? 'status-tag status-flagged' : 'status-tag status-valid';
}

async function bootstrapSession() {
  const token = getToken();
  if (!token) {
    showView('viewLogin');
    return;
  }
  try {
    const data = await apiRequest('/api/auth/me');
    state.user = data.user;
    state.windowInfo = { ...data.window, _syncedAtMs: Date.now() };
    state.serverOffsetMs = data.window.serverTimeMs - Date.now();
    if (state.user.role === 'ADMIN') {
      stopAllMediaLoops();
      showView('viewAdmin');
      initAdmin({ showAlert, refreshClock: refreshTimeAndSession });
      await loadAdminDashboard();
    } else {
      renderStaffView();
    }
  } catch {
    setToken('');
    state.user = null;
    showView('viewLogin');
  }
}

function wireOnboardingControls() {
  const videoEl = document.getElementById('onboardVideo');
  const stageEl = document.getElementById('onboardStage');
  const errEl = document.getElementById('onboardCamError');
  const captureBtn = document.getElementById('onboardCaptureBtn');
  blockUploadOnElement(stageEl);

  document.getElementById('onboardStartCamBtn').addEventListener('click', async () => {
    errEl.classList.add('hidden');
    captureBtn.disabled = true;
    try {
      const cam = await startFrontCamera(videoEl);
      state.onboardFacingMode = cam.facingMode;
      document.getElementById('onboardCamStatus').textContent = 'Aktif (Depan)';
      document.getElementById('onboardCamStatus').className = 'text-ok';
      captureBtn.disabled = false;

      if (state.onboardInterval) clearInterval(state.onboardInterval);
      state.onboardInterval = setInterval(() => {
        if (!videoEl.videoWidth) return;
        const bg = analyzeBackgroundFromSource(videoEl);
        state.onboardBgMetrics = bg;
        const bluePct = Math.round(bg.blueRatio * 100);
        document.getElementById('onboardBlueRatio').textContent = `${bluePct}%`;
        const statusEl = document.getElementById('onboardBgScore');
        if (bg.blueRatio >= 0.24 && !bg.isUniformSolid) {
          statusEl.textContent = 'Cocok dengan area resepsionis';
          statusEl.className = 'text-ok';
        } else {
          statusEl.textContent = 'Arahkan ke dinding panel biru TEC';
          statusEl.className = 'text-warn';
        }
      }, 650);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
      document.getElementById('onboardCamStatus').textContent = 'Ditolak / Gagal';
      document.getElementById('onboardCamStatus').className = 'text-err';
    }
  });

  captureBtn.addEventListener('click', async () => {
    if (!videoEl.videoWidth) {
      showAlert('Kamera belum siap. Silakan buka kamera depan terlebih dahulu.', 'err');
      return;
    }
    captureBtn.disabled = true;
    try {
      const embedding = extractFaceEmbedding(videoEl);
      const backgroundMetrics = analyzeBackgroundFromSource(videoEl);
      const customLabel = document.getElementById('onboardDeviceLabel').value.trim();
      const res = await apiRequest('/api/onboarding/register-face', {
        method: 'POST',
        body: {
          embedding,
          backgroundMetrics,
          cameraFacingMode: state.onboardFacingMode || 'user',
          deviceMeta: collectDeviceMeta(customLabel),
        },
      });
      state.user = res.user;
      stopAllMediaLoops();
      showAlert(res.message, res.backgroundCheck?.status === 'VALID' ? 'ok' : 'warn');
      renderStaffView();
    } catch (err) {
      showAlert(err.message, 'err');
      captureBtn.disabled = false;
    }
  });
}

function updateSubmitReadiness() {
  const ready = Boolean(state.attChallenge && state.attLivenessReady && state.attGps);
  document.getElementById('attSubmitBtn').disabled = !ready;
}

function wireAttendanceControls() {
  const videoEl = document.getElementById('attVideo');
  const stageEl = document.getElementById('attStage');
  const errEl = document.getElementById('attCamError');
  blockUploadOnElement(stageEl);

  document.getElementById('attStartBtn').addEventListener('click', async () => {
    errEl.classList.add('hidden');
    state.attLivenessReady = false;
    state.attMotionAccum = 0;
    state.attBlinkCount = 0;
    state.attFrameDeltaSamples = [];
    state.attPrevFrame = null;
    document.getElementById('livenessProgressFill').style.width = '0%';
    updateSubmitReadiness();

    try {
      const challengeRes = await apiRequest('/api/liveness/challenge', { method: 'POST' });
      state.attChallenge = challengeRes;
      document.getElementById('challengeText').textContent = challengeRes.challenge.label;
      document.getElementById('challengeSub').textContent = 'Ikuti instruksi di depan kamera...';

      const cam = await startFrontCamera(videoEl);
      state.attFacingMode = cam.facingMode;
      document.getElementById('attCamStatus').textContent = 'Aktif (Depan)';
      document.getElementById('attCamStatus').className = 'text-ok';

      if (state.attInterval) clearInterval(state.attInterval);
      state.attInterval = setInterval(() => {
        if (!videoEl.videoWidth) return;
        const currGray = createGrayFrame(videoEl);
        if (state.attPrevFrame) {
          const diff = computeFrameDiff(state.attPrevFrame, currGray);
          const eyeDiff = computeEyeRegionDiff(state.attPrevFrame, currGray);
          state.attFrameDeltaSamples.push(diff);
          if (state.attFrameDeltaSamples.length > 20) state.attFrameDeltaSamples.shift();
          if (diff > 0.012 && diff < 0.25) {
            state.attMotionAccum += diff;
          }
          if (eyeDiff > 0.038 && eyeDiff < 0.22) {
            state.attBlinkCount++;
          }
        }
        state.attPrevFrame = currGray;

        const bg = analyzeBackgroundFromSource(videoEl);
        state.attLastBg = bg;
        const bgEl = document.getElementById('attBgLiveScore');
        if (bg.blueRatio >= 0.24 && !bg.isUniformSolid) {
          bgEl.textContent = `Biru ${Math.round(bg.blueRatio * 100)}% (Cocok)`;
          bgEl.className = 'text-ok';
        } else {
          bgEl.textContent = `Biru ${Math.round(bg.blueRatio * 100)}% (Rendah)`;
          bgEl.className = 'text-warn';
        }

        const spoof = analyzeAntiSpoofFrame(videoEl);
        state.attLastSpoof = spoof;
        const moireEl = document.getElementById('attMoireStatus');
        if (spoof.moireRisk > 0.62 || spoof.screenGlareRisk > 0.72) {
          moireEl.textContent = 'Risiko Layar/Moiré';
          moireEl.className = 'text-err';
        } else {
          moireEl.textContent = 'Normal';
          moireEl.className = 'text-ok';
        }

        const progress = Math.min(100, Math.round((state.attMotionAccum / 0.12) * 100));
        document.getElementById('livenessProgressFill').style.width = `${progress}%`;
        if (progress >= 100 && !state.attLivenessReady) {
          state.attLivenessReady = true;
          document.getElementById('challengeSub').textContent =
            'Tantangan liveness selesai. Pastikan GPS aktif lalu kirim absensi.';
          updateSubmitReadiness();
        }
      }, 280);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
      document.getElementById('attCamStatus').textContent = 'Ditolak / Gagal';
      document.getElementById('attCamStatus').className = 'text-err';
    }
  });

  document.getElementById('attGpsBtn').addEventListener('click', async () => {
    const gpsEl = document.getElementById('attGpsStatus');
    const hintEl = document.getElementById('gpsFallbackHint');
    gpsEl.textContent = 'Mengambil...';
    hintEl.textContent = '';
    try {
      const gps = await requestGpsPosition();
      state.attGps = gps;
      gpsEl.textContent = `Akurasi ±${Math.round(gps.accuracy || 0)}m`;
      gpsEl.className = gps.accuracy <= 35 ? 'text-ok' : 'text-warn';
      updateSubmitReadiness();
    } catch (err) {
      state.attGps = null;
      gpsEl.textContent = 'Izin Ditolak / Gagal';
      gpsEl.className = 'text-err';
      hintEl.textContent = err.message;
      updateSubmitReadiness();
    }
  });

  document.getElementById('attSubmitBtn').addEventListener('click', async () => {
    if (!state.attChallenge || !state.attGps || !videoEl.videoWidth) return;
    const submitBtn = document.getElementById('attSubmitBtn');
    submitBtn.disabled = true;

    const avgDelta = state.attFrameDeltaSamples.length
      ? state.attFrameDeltaSamples.reduce((a, b) => a + b, 0) / state.attFrameDeltaSamples.length
      : 0;

    try {
      const serverNowFormatted = new Date(computeServerNowMs() + 7 * 60 * 60 * 1000)
        .toISOString()
        .replace('T', ' ')
        .slice(0, 19) + ' WIB';
      const gpsText = state.attGps
        ? `${state.attGps.latitude.toFixed(6)}, ${state.attGps.longitude.toFixed(6)} (±${Math.round(
            state.attGps.accuracy || 0
          )}m)`
        : 'GPS tidak tersedia';

      const payload = {
        sourceType: 'live_camera',
        cameraFacingMode: state.attFacingMode || 'user',
        deviceTimestampMs: Date.now(),
        deviceTimezoneOffsetMinutes: new Date().getTimezoneOffset(),
        challengeToken: state.attChallenge.challengeToken,
        embedding: extractFaceEmbedding(videoEl),
        backgroundMetrics: state.attLastBg || analyzeBackgroundFromSource(videoEl),
        livenessMetrics: {
          challengeSatisfied: state.attLivenessReady,
          blinkDetected: state.attBlinkCount > 0,
          motionScore: Math.min(1, state.attMotionAccum / 0.14),
          frameDeltaVariance: avgDelta,
          ...state.attLastSpoof,
        },
        gps: state.attGps,
        deviceMeta: collectDeviceMeta(),
        snapshotDataUrl: captureSnapshotDataUrl(videoEl, {
          userLabel: `${state.user?.name || ''} (${state.user?.nip || ''})`,
          timestampText: serverNowFormatted,
          locationText: gpsText,
        }),
      };

      const res = await apiRequest('/api/attendance/submit', {
        method: 'POST',
        body: payload,
      });

      const a = res.attendance;
      const resultCard = document.getElementById('attResultCard');
      resultCard.classList.remove('hidden');
      const statusCls =
        a.status === 'VALID'
          ? 'status-valid'
          : a.status === 'FLAGGED'
          ? 'status-flagged'
          : 'status-rejected';

      resultCard.innerHTML = `
        <div class="card-head-row" style="margin-bottom:6px;">
          <strong>${escapeHtml(res.message)}</strong>
          <span class="status-tag ${statusCls}">${escapeHtml(a.status)}</span>
        </div>
        <p class="muted">Waktu server: ${escapeHtml(formatWibTimeOnly(a.serverTimestamp))} · Offset perangkat: ${a.clockOffsetSeconds} dtk</p>
        <div class="result-grid">
          <div class="result-metric"><span>Skor Wajah</span><strong>${Math.round((a.faceScore || 0) * 100)}%</strong></div>
          <div class="result-metric"><span>Skor Latar</span><strong>${Math.round((a.backgroundScore || 0) * 100)}%</strong></div>
          <div class="result-metric"><span>Skor Liveness</span><strong>${Math.round((a.livenessScore || 0) * 100)}%</strong></div>
          <div class="result-metric"><span>Jarak GPS</span><strong>${a.distanceMeters != null ? `${a.distanceMeters} m` : '-'}</strong></div>
        </div>
        ${
          a.flagReasons?.length
            ? `<ul class="flag-list">${a.flagReasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>`
            : ''
        }
      `;

      stopAllMediaLoops();
      state.attChallenge = null;
      state.attLivenessReady = false;
      showAlert(res.message, a.status === 'VALID' ? 'ok' : a.status === 'FLAGGED' ? 'warn' : 'err');
    } catch (err) {
      showAlert(err.message, 'err');
      updateSubmitReadiness();
    }
  });
}

async function openStaffHistory() {
  const panel = document.getElementById('staffHistoryPanel');
  const content = document.getElementById('staffHistoryContent');
  panel.classList.remove('hidden');
  content.innerHTML = '<div class="empty-state">Memuat riwayat absensi...</div>';
  try {
    const data = await apiRequest('/api/attendance/my-logs');
    if (!data.logs.length) {
      content.innerHTML = '<div class="empty-state">Belum ada catatan absensi Anda.</div>';
      return;
    }
    content.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Tanggal</th>
            <th>Tipe</th>
            <th>Waktu Server</th>
            <th>Status</th>
            <th>Skor (Wajah / Latar / Live)</th>
          </tr>
        </thead>
        <tbody>
          ${data.logs
            .map((l) => {
              const cls =
                l.status === 'VALID'
                  ? 'status-valid'
                  : l.status === 'FLAGGED'
                  ? 'status-flagged'
                  : 'status-rejected';
              return `
                <tr>
                  <td>${escapeHtml(l.dateKey)}</td>
                  <td>${escapeHtml(l.type)}</td>
                  <td>${escapeHtml(formatWibTimeOnly(l.serverTimestamp))}</td>
                  <td><span class="status-tag ${cls}">${escapeHtml(l.status)}</span></td>
                  <td>${Math.round((l.faceScore || 0) * 100)}% / ${Math.round(
                (l.backgroundScore || 0) * 100
              )}% / ${Math.round((l.livenessScore || 0) * 100)}%</td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    `;
  } catch (err) {
    content.innerHTML = `<div class="empty-state text-err">${escapeHtml(err.message)}</div>`;
  }
}

function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('tec_theme', next);
  const btn = document.getElementById('themeToggleBtn');
  if (btn) {
    btn.textContent = next === 'dark' ? 'Mode Terang' : 'Mode Gelap';
  }
}

// Init
document.addEventListener('DOMContentLoaded', async () => {
  applyTheme(localStorage.getItem('tec_theme') || 'light');
  document.getElementById('themeToggleBtn').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  });

  // Quick demo fill
  document.querySelectorAll('[data-fill-nip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('loginNip').value = btn.getAttribute('data-fill-nip');
      document.getElementById('loginPassword').value = btn.getAttribute('data-fill-pass');
    });
  });

  document.getElementById('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const nip = document.getElementById('loginNip').value.trim();
    const password = document.getElementById('loginPassword').value;
    const btn = document.getElementById('loginSubmitBtn');
    btn.disabled = true;
    try {
      const res = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: { nip, password },
      });
      setToken(res.token);
      state.user = res.user;
      await refreshTimeAndSession();
      if (state.user.role === 'ADMIN') {
        stopAllMediaLoops();
        showView('viewAdmin');
        initAdmin({ showAlert, refreshClock: refreshTimeAndSession });
        await loadAdminDashboard();
      } else {
        renderStaffView();
      }
    } catch (err) {
      showAlert(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('logoutBtn').addEventListener('click', () => {
    stopAllMediaLoops();
    setToken('');
    state.user = null;
    showView('viewLogin');
  });

  document.getElementById('staffRefreshBtn').addEventListener('click', () => refreshTimeAndSession());
  document.getElementById('staffHistoryBtn').addEventListener('click', () => openStaffHistory());
  document.getElementById('closeStaffHistoryBtn').addEventListener('click', () => {
    document.getElementById('staffHistoryPanel').classList.add('hidden');
  });

  wireOnboardingControls();
  wireAttendanceControls();

  await refreshTimeAndSession();
  await bootstrapSession();

  state.tickTimer = setInterval(updateLiveClocks, 1000);
  updateLiveClocks();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
});
