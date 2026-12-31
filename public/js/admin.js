import { apiRequest, escapeHtml, getToken } from './api.js';
import { requestGpsPosition } from './geo-client.js';
import { analyzeBackgroundFromSource } from './vision-client.js';

let adminInitialized = false;
let currentAlertFn = () => {};
let currentRefreshClockFn = () => {};
let pendingTemplateSignature = null;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toTimeInput(hour, minute) {
  return `${pad2(hour)}:${pad2(minute)}`;
}

function parseTimeInput(val) {
  const [h, m] = String(val || '00:00').split(':').map(Number);
  return { hour: h || 0, minute: m || 0 };
}

function statusBadge(status) {
  if (status === 'VALID') return '<span class="status-tag status-valid">VALID</span>';
  if (status === 'FLAGGED') return '<span class="status-tag status-flagged">FLAGGED</span>';
  if (status === 'REJECTED') return '<span class="status-tag status-rejected">REJECTED</span>';
  return `<span class="status-tag status-info">${escapeHtml(status)}</span>`;
}

export function initAdmin({ showAlert, refreshClock }) {
  currentAlertFn = showAlert;
  currentRefreshClockFn = refreshClock;
  if (adminInitialized) return;
  adminInitialized = true;

  // Tabs
  document.querySelectorAll('[data-admin-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-admin-tab');
      document.querySelectorAll('[data-admin-tab]').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      document.getElementById('adminTabLogs').classList.toggle('hidden', target !== 'logs');
      document.getElementById('adminTabStaff').classList.toggle('hidden', target !== 'staff');
      document.getElementById('adminTabSettings').classList.toggle('hidden', target !== 'settings');
      if (target === 'logs') loadAdminLogs();
      if (target === 'staff') loadAdminStaff();
      if (target === 'settings') loadAdminSettings();
    });
  });

  // Filters & refresh
  document.getElementById('logRefreshBtn').addEventListener('click', () => loadAdminLogs());
  document.getElementById('logStatusFilter').addEventListener('change', () => loadAdminLogs());
  document.getElementById('logTypeFilter').addEventListener('change', () => loadAdminLogs());
  document.getElementById('logSearch').addEventListener('input', () => loadAdminLogs());

  // Export CSV
  document.getElementById('exportCsvBtn').addEventListener('click', async () => {
    const status = document.getElementById('logStatusFilter').value;
    const type = document.getElementById('logTypeFilter').value;
    try {
      const res = await fetch(
        `/api/admin/export-csv?status=${encodeURIComponent(status)}&type=${encodeURIComponent(type)}`,
        {
          headers: { Authorization: `Bearer ${getToken()}` },
        }
      );
      if (!res.ok) throw new Error('Gagal mengekspor laporan CSV.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `laporan-absensi-tec-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      currentAlertFn('Laporan CSV berhasil diunduh.', 'ok');
    } catch (err) {
      currentAlertFn(err.message, 'err');
    }
  });

  // Add staff form
  document.getElementById('addStaffForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const nip = document.getElementById('newStaffNip').value.trim();
    const name = document.getElementById('newStaffName').value.trim();
    const position = document.getElementById('newStaffPosition').value.trim();
    const password = document.getElementById('newStaffPassword').value;
    try {
      await apiRequest('/api/admin/staff', {
        method: 'POST',
        body: { nip, name, position, password },
      });
      e.target.reset();
      document.getElementById('newStaffPassword').value = 'staf123';
      currentAlertFn(`Akun staf ${name} (${nip}) berhasil ditambahkan.`, 'ok');
      await Promise.all([loadAdminStaff(), loadAdminOverview()]);
    } catch (err) {
      currentAlertFn(err.message, 'err');
    }
  });

  // Geofence form
  document.getElementById('useMyLocationBtn').addEventListener('click', async () => {
    try {
      const pos = await requestGpsPosition();
      document.getElementById('geoLat').value = pos.latitude.toFixed(6);
      document.getElementById('geoLng').value = pos.longitude.toFixed(6);
      currentAlertFn(
        `Lokasi saat ini diambil (akurasi sekitar ${Math.round(pos.accuracy || 0)}m). Tekan "Simpan Geofence".`,
        'ok'
      );
    } catch (err) {
      currentAlertFn(err.message, 'err');
    }
  });

  document.getElementById('geofenceForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await apiRequest('/api/admin/settings', {
        method: 'PUT',
        body: {
          geofence: {
            officeName: document.getElementById('geoOfficeName').value.trim(),
            latitude: Number(document.getElementById('geoLat').value),
            longitude: Number(document.getElementById('geoLng').value),
            radiusMeters: Number(document.getElementById('geoRadius').value),
            maxAccuracyMeters: Number(document.getElementById('geoMaxAcc').value),
            strictMockCheck: document.getElementById('geoStrictMock').checked,
          },
        },
      });
      currentAlertFn('Konfigurasi geofence kantor berhasil disimpan.', 'ok');
      currentRefreshClockFn();
    } catch (err) {
      currentAlertFn(err.message, 'err');
    }
  });

  // Schedule form
  document.getElementById('scheduleForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const ciOpen = parseTimeInput(document.getElementById('ciOpen').value);
    const ciTarget = parseTimeInput(document.getElementById('ciTarget').value);
    const ciClose = parseTimeInput(document.getElementById('ciClose').value);
    const coOpen = parseTimeInput(document.getElementById('coOpen').value);
    const coTarget = parseTimeInput(document.getElementById('coTarget').value);
    const coClose = parseTimeInput(document.getElementById('coClose').value);
    try {
      await apiRequest('/api/admin/settings', {
        method: 'PUT',
        body: {
          schedule: {
            checkIn: {
              label: 'Absen Masuk',
              openHour: ciOpen.hour,
              openMinute: ciOpen.minute,
              targetHour: ciTarget.hour,
              targetMinute: ciTarget.minute,
              closeHour: ciClose.hour,
              closeMinute: ciClose.minute,
            },
            checkOut: {
              label: 'Absen Pulang',
              openHour: coOpen.hour,
              openMinute: coOpen.minute,
              targetHour: coTarget.hour,
              targetMinute: coTarget.minute,
              closeHour: coClose.hour,
              closeMinute: coClose.minute,
            },
          },
        },
      });
      currentAlertFn('Jadwal absensi server WIB berhasil diperbarui.', 'ok');
      currentRefreshClockFn();
    } catch (err) {
      currentAlertFn(err.message, 'err');
    }
  });

  // Template image upload (Admin only)
  const templateInput = document.getElementById('templateImageInput');
  const saveTemplateBtn = document.getElementById('saveTemplateBtn');
  templateInput.addEventListener('change', async () => {
    pendingTemplateSignature = null;
    saveTemplateBtn.disabled = true;
    const file = templateInput.files?.[0];
    if (!file) return;

    const img = new Image();
    const objUrl = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const bg = analyzeBackgroundFromSource(img);
        pendingTemplateSignature = {
          blueRatioMin: Math.max(0.12, Math.round(bg.blueRatio * 0.72 * 1000) / 1000),
          blueHueMin: 188,
          blueHueMax: 250,
          blueSatMin: 0.18,
          centerWhiteRatioMin: Math.max(0.03, Math.round(bg.centerWhiteRatio * 0.65 * 1000) / 1000),
          verticalEdgeRatioMin: Math.max(0.04, Math.round(bg.verticalEdgeRatio * 0.65 * 1000) / 1000),
          zoneVector: bg.zoneVector,
          dominantRgb: bg.dominantRgb,
        };
        saveTemplateBtn.disabled = false;
        document.getElementById('templateStatusText').textContent =
          `Signature siap disimpan: rasio biru ${Math.round(bg.blueRatio * 100)}%, aksen putih tengah ${Math.round(
            bg.centerWhiteRatio * 100
          )}%, tepi vertikal ${Math.round(bg.verticalEdgeRatio * 100)}%.`;
      } finally {
        URL.revokeObjectURL(objUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      currentAlertFn('Gagal membaca gambar referensi.', 'err');
    };
    img.src = objUrl;
  });

  saveTemplateBtn.addEventListener('click', async () => {
    if (!pendingTemplateSignature) return;
    try {
      await apiRequest('/api/admin/settings', {
        method: 'PUT',
        body: {
          backgroundTemplate: {
            description: 'Template referensi area resepsionis Tokyo Education Centre (diunggah Admin).',
            signature: pendingTemplateSignature,
          },
        },
      });
      pendingTemplateSignature = null;
      saveTemplateBtn.disabled = true;
      templateInput.value = '';
      currentAlertFn('Template latar resepsionis berhasil diperbarui.', 'ok');
      loadAdminSettings();
    } catch (err) {
      currentAlertFn(err.message, 'err');
    }
  });

  // Simulation time controls
  document.querySelectorAll('[data-sim-time]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const hm = btn.getAttribute('data-sim-time');
      const todayIso = new Date().toISOString().slice(0, 10);
      const targetIso = `${todayIso}T${hm}:00+07:00`;
      try {
        await apiRequest('/api/admin/time-simulation', {
          method: 'POST',
          body: { active: true, targetTimeIso: targetIso },
        });
        document.getElementById('simCurrentStatus').textContent =
          `Status: Simulasi aktif pada ${hm} WIB.`;
        currentAlertFn(`Simulasi waktu server diset ke ${hm} WIB.`, 'warn');
        currentRefreshClockFn();
      } catch (err) {
        currentAlertFn(err.message, 'err');
      }
    });
  });

  document.getElementById('resetSimTimeBtn').addEventListener('click', async () => {
    try {
      await apiRequest('/api/admin/time-simulation', {
        method: 'POST',
        body: { active: false },
      });
      document.getElementById('simCurrentStatus').textContent =
        'Status: Menggunakan waktu server/NTP asli.';
      currentAlertFn('Simulasi dimatikan. Sistem kembali ke waktu server/NTP asli.', 'ok');
      currentRefreshClockFn();
    } catch (err) {
      currentAlertFn(err.message, 'err');
    }
  });

  // Modal close handlers
  document.getElementById('closeReviewModalBtn').addEventListener('click', closeReviewModal);
  document.getElementById('reviewModalBackdrop').addEventListener('click', closeReviewModal);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeReviewModal();
  });
}

export async function loadAdminDashboard() {
  await Promise.all([loadAdminOverview(), loadAdminLogs(), loadAdminStaff(), loadAdminSettings()]);
}

async function loadAdminOverview() {
  try {
    const data = await apiRequest('/api/admin/overview');
    document.getElementById('kpiActiveStaff').textContent = data.stats.activeStaff;
    document.getElementById('kpiEnrolledFaces').textContent = data.stats.enrolledFaces;
    document.getElementById('kpiTodayValid').textContent = data.stats.todayValid;
    document.getElementById('kpiAllFlagged').textContent = data.stats.allFlagged;
    document.getElementById('adminHeaderMeta').textContent =
      `Tanggal server: ${data.dateKey} · Sumber waktu: ${data.ntp.source}`;
  } catch (err) {
    currentAlertFn(err.message, 'err');
  }
}

async function loadAdminLogs() {
  const wrap = document.getElementById('adminLogsTable');
  wrap.innerHTML = '<div class="empty-state">Memuat log absensi...</div>';
  const status = document.getElementById('logStatusFilter').value;
  const type = document.getElementById('logTypeFilter').value;
  const q = document.getElementById('logSearch').value.trim();

  try {
    const data = await apiRequest(
      `/api/admin/logs?status=${encodeURIComponent(status)}&type=${encodeURIComponent(
        type
      )}&q=${encodeURIComponent(q)}`
    );
    if (!data.logs.length) {
      wrap.innerHTML =
        '<div class="empty-state">Belum ada log absensi yang sesuai filter ini.</div>';
      return;
    }

    wrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Staf</th>
            <th>Tipe & Waktu Server</th>
            <th>Skor (Wajah / Latar / Live)</th>
            <th>GPS</th>
            <th>Status</th>
            <th>Aksi</th>
          </tr>
        </thead>
        <tbody>
          ${data.logs
            .map(
              (l) => `
            <tr>
              <td>
                <strong>${escapeHtml(l.userName)}</strong><br />
                <span class="muted">${escapeHtml(l.userNip)}</span>
              </td>
              <td>
                <strong>${escapeHtml(l.type)}</strong><br />
                <span>${escapeHtml(l.serverTimestamp.replace('T', ' ').slice(0, 19))} WIB</span>
                ${l.isLate ? `<br /><span class="text-warn">Terlambat ${l.lateMinutes} mnt</span>` : ''}
              </td>
              <td>
                Wajah: ${Math.round((l.faceScore || 0) * 100)}%<br />
                Latar: ${Math.round((l.backgroundScore || 0) * 100)}%<br />
                Live: ${Math.round((l.livenessScore || 0) * 100)}%
              </td>
              <td>
                ${l.distanceMeters != null ? `${l.distanceMeters} m` : '-'}<br />
                <span class="muted">Akurasi: ${l.accuracyMeters != null ? `${l.accuracyMeters} m` : '-'}</span>
              </td>
              <td>
                ${statusBadge(l.status)}
                ${
                  l.flagReasons?.length
                    ? `<div class="helper-text">${escapeHtml(l.flagReasons.length)} alasan flag</div>`
                    : ''
                }
              </td>
              <td>
                <button type="button" class="btn btn-secondary btn-sm" data-review-log="${escapeHtml(l.id)}">
                  Review Bukti
                </button>
              </td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    `;

    wrap.querySelectorAll('[data-review-log]').forEach((btn) => {
      btn.addEventListener('click', () => openReviewModal(btn.getAttribute('data-review-log')));
    });
  } catch (err) {
    wrap.innerHTML = `<div class="empty-state text-err">${escapeHtml(err.message)}</div>`;
  }
}

async function loadAdminStaff() {
  const wrap = document.getElementById('adminStaffTable');
  wrap.innerHTML = '<div class="empty-state">Memuat daftar staf...</div>';
  try {
    const data = await apiRequest('/api/admin/staff');
    wrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Staf</th>
            <th>Jabatan</th>
            <th>Wajah & Perangkat</th>
            <th>Status</th>
            <th>Aksi</th>
          </tr>
        </thead>
        <tbody>
          ${data.staff
            .map(
              (u) => `
            <tr>
              <td>
                <strong>${escapeHtml(u.name)}</strong><br />
                <span class="muted">${escapeHtml(u.nip)} · ${escapeHtml(u.role)}</span>
              </td>
              <td>${escapeHtml(u.position)}</td>
              <td>
                ${
                  u.faceRegistered
                    ? `<span class="status-tag status-valid">Terdaftar</span><br /><span class="muted">Device: ${escapeHtml(
                        u.deviceBinding?.fingerprintPrefix || '-'
                      )}</span>`
                    : '<span class="status-tag status-info">Belum Registrasi</span>'
                }
              </td>
              <td>
                ${
                  u.active
                    ? '<span class="status-tag status-valid">Aktif</span>'
                    : '<span class="status-tag status-rejected">Nonaktif</span>'
                }
              </td>
              <td>
                <div class="row-actions">
                  ${
                    u.faceRegistered
                      ? `<button type="button" class="btn btn-secondary btn-sm" data-reset-face="${escapeHtml(u.id)}">Reset Wajah</button>`
                      : ''
                  }
                  ${
                    u.role !== 'ADMIN'
                      ? `<button type="button" class="btn btn-ghost btn-sm" data-toggle-active="${escapeHtml(u.id)}">${
                          u.active ? 'Nonaktifkan' : 'Aktifkan'
                        }</button>`
                      : ''
                  }
                </div>
              </td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    `;

    wrap.querySelectorAll('[data-reset-face]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-reset-face');
        try {
          await apiRequest(`/api/admin/staff/${id}/reset-face`, { method: 'POST' });
          currentAlertFn('Wajah & ikatan perangkat staf berhasil direset.', 'ok');
          await Promise.all([loadAdminStaff(), loadAdminOverview()]);
        } catch (err) {
          currentAlertFn(err.message, 'err');
        }
      });
    });

    wrap.querySelectorAll('[data-toggle-active]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-toggle-active');
        try {
          await apiRequest(`/api/admin/staff/${id}/toggle-active`, { method: 'POST' });
          currentAlertFn('Status akun staf berhasil diperbarui.', 'ok');
          await Promise.all([loadAdminStaff(), loadAdminOverview()]);
        } catch (err) {
          currentAlertFn(err.message, 'err');
        }
      });
    });
  } catch (err) {
    wrap.innerHTML = `<div class="empty-state text-err">${escapeHtml(err.message)}</div>`;
  }
}

async function loadAdminSettings() {
  try {
    const { config, simulation } = await apiRequest('/api/admin/settings');
    document.getElementById('geoOfficeName').value = config.geofence.officeName;
    document.getElementById('geoLat').value = config.geofence.latitude;
    document.getElementById('geoLng').value = config.geofence.longitude;
    document.getElementById('geoRadius').value = config.geofence.radiusMeters;
    document.getElementById('geoMaxAcc').value = config.geofence.maxAccuracyMeters;
    document.getElementById('geoStrictMock').checked = Boolean(config.geofence.strictMockCheck);

    document.getElementById('ciOpen').value = toTimeInput(
      config.schedule.checkIn.openHour,
      config.schedule.checkIn.openMinute
    );
    document.getElementById('ciTarget').value = toTimeInput(
      config.schedule.checkIn.targetHour,
      config.schedule.checkIn.targetMinute
    );
    document.getElementById('ciClose').value = toTimeInput(
      config.schedule.checkIn.closeHour,
      config.schedule.checkIn.closeMinute
    );

    document.getElementById('coOpen').value = toTimeInput(
      config.schedule.checkOut.openHour,
      config.schedule.checkOut.openMinute
    );
    document.getElementById('coTarget').value = toTimeInput(
      config.schedule.checkOut.targetHour,
      config.schedule.checkOut.targetMinute
    );
    document.getElementById('coClose').value = toTimeInput(
      config.schedule.checkOut.closeHour,
      config.schedule.checkOut.closeMinute
    );

    document.getElementById('templateStatusText').textContent = config.backgroundTemplate.isCustomUploaded
      ? `Template kustom aktif (diperbarui: ${config.backgroundTemplate.updatedAt}).`
      : config.backgroundTemplate.description;

    document.getElementById('simCurrentStatus').textContent = simulation.active
      ? `Status: Simulasi aktif (${simulation.targetTimeIso}).`
      : 'Status: Menggunakan waktu server/NTP asli.';
  } catch (err) {
    currentAlertFn(err.message, 'err');
  }
}

async function openReviewModal(logId) {
  const modal = document.getElementById('reviewModal');
  const body = document.getElementById('reviewModalBody');
  modal.classList.remove('hidden');
  body.innerHTML = '<div class="empty-state">Mendekripsi bukti visual & detail audit...</div>';

  try {
    const { log } = await apiRequest(`/api/admin/logs/${encodeURIComponent(logId)}`);
    body.innerHTML = `
      <div class="result-grid">
        <div class="result-metric"><span>Status</span><strong>${statusBadge(log.status)}</strong></div>
        <div class="result-metric"><span>Skor Wajah</span><strong>${Math.round((log.faceScore || 0) * 100)}%</strong></div>
        <div class="result-metric"><span>Skor Latar</span><strong>${Math.round((log.backgroundScore || 0) * 100)}%</strong></div>
        <div class="result-metric"><span>Skor Liveness</span><strong>${Math.round((log.livenessScore || 0) * 100)}%</strong></div>
      </div>

      <dl class="meta-list">
        <div><dt>Staf</dt><dd>${escapeHtml(log.userName)} (${escapeHtml(log.userNip)})</dd></div>
        <div><dt>Waktu Server (WIB) / Perangkat / Offset</dt><dd>${escapeHtml(log.serverTimestamp)} · Offset ${log.clockOffsetSeconds} detik</dd></div>
        <div><dt>Koordinat & Jarak Geofence</dt><dd>${
          log.coordinates
            ? `${log.coordinates.latitude}, ${log.coordinates.longitude} · Jarak ${log.distanceMeters}m (akurasi ${log.accuracyMeters}m)`
            : 'Tidak tersedia'
        }</dd></div>
        <div><dt>Perangkat Terdeteksi</dt><dd>${escapeHtml(log.deviceLabel || '-')} (${escapeHtml(log.deviceFingerprintPrefix || '-')})</dd></div>
      </dl>

      ${
        log.flagReasons?.length
          ? `<div class="sub-card"><strong>Alasan Penandaan / Flag:</strong><ul class="flag-list">${log.flagReasons
              .map((r) => `<li>${escapeHtml(r)}</li>`)
              .join('')}</ul></div>`
          : '<p class="text-ok"><strong>Tidak ada indikasi manipulasi terdeteksi.</strong></p>'
      }

      ${
        log.snapshotDataUrl
          ? `<div class="stack-sm">
              <p class="muted">Snapshot bukti ber-watermark (jam server, tanggal, & lokasi GPS):</p>
              <canvas id="reviewWatermarkCanvas" class="review-snapshot" aria-label="Snapshot bukti absensi ber-watermark ${escapeHtml(log.userName)}"></canvas>
              <div class="row-actions">
                <button type="button" class="btn btn-secondary btn-sm" id="downloadEvidenceBtn">Unduh Bukti (Ber-watermark)</button>
                ${
                  log.coordinates
                    ? `<a class="btn btn-ghost btn-sm" href="https://maps.google.com/?q=${encodeURIComponent(
                        `${log.coordinates.latitude},${log.coordinates.longitude}`
                      )}" target="_blank" rel="noopener noreferrer">Buka Lokasi di Maps</a>`
                    : ''
                }
              </div>
            </div>`
          : '<p class="muted">Snapshot tidak tersedia untuk entri ini.</p>'
      }

      <div class="stack-sm">
        <label for="adminDecisionNote" style="font-size:0.84rem;font-weight:600;">Catatan Review Admin</label>
        <input id="adminDecisionNote" type="text" placeholder="Opsional: alasan menyetujui atau menolak" value="${escapeHtml(log.adminDecision?.note || '')}" />
        <div class="row-actions">
          <button type="button" class="btn btn-success btn-sm" id="approveLogBtn">Setujui sebagai VALID</button>
          <button type="button" class="btn btn-danger btn-sm" id="rejectLogBtn">Tandai REJECTED</button>
        </div>
      </div>
    `;

    const submitDecision = async (decision) => {
      const note = document.getElementById('adminDecisionNote').value.trim();
      try {
        await apiRequest(`/api/admin/logs/${encodeURIComponent(logId)}/decision`, {
          method: 'POST',
          body: { decision, note },
        });
        closeReviewModal();
        currentAlertFn(`Keputusan admin (${decision}) berhasil disimpan.`, 'ok');
        await Promise.all([loadAdminLogs(), loadAdminOverview()]);
      } catch (err) {
        currentAlertFn(err.message, 'err');
      }
    };

    if (log.snapshotDataUrl) {
      const canvas = document.getElementById('reviewWatermarkCanvas');
      const dlBtn = document.getElementById('downloadEvidenceBtn');
      const img = new Image();
      img.onload = () => {
        const w = Math.max(480, img.naturalWidth || 480);
        const h = Math.round((img.naturalHeight || 360) * (w / (img.naturalWidth || 480)));
        const barH = Math.max(66, Math.round(h * 0.165));
        canvas.width = w;
        canvas.height = h + barH;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);

        // Panel watermark tegas di bagian bawah (jam, tanggal, lokasi GPS, dan status)
        ctx.fillStyle = '#0f274a';
        ctx.fillRect(0, h, w, barH);
        ctx.fillStyle = log.status === 'VALID' ? '#27ae60' : log.status === 'FLAGGED' ? '#f5b700' : '#d63031';
        ctx.fillRect(0, h, w, 4);

        const padX = 14;
        const dateTimeText = String(log.serverTimestamp || '')
          .replace('T', ' ')
          .slice(0, 19);
        const line1 = `TEC ABSENSI  |  ${log.userName} (${log.userNip})  |  ${log.type}  |  ${log.status}`;
        const line2 = `Waktu Server: ${dateTimeText} WIB  (Offset: ${log.clockOffsetSeconds} dtk)`;
        const line3 = log.coordinates
          ? `Lokasi: ${Number(log.coordinates.latitude).toFixed(6)}, ${Number(log.coordinates.longitude).toFixed(6)}  |  Jarak ${log.distanceMeters}m  |  Akurasi ±${log.accuracyMeters}m`
          : 'Lokasi: Koordinat GPS tidak tersedia';

        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#ffffff';
        ctx.font = `700 ${Math.max(12, Math.round(w * 0.025))}px "Segoe UI", system-ui, Arial, sans-serif`;
        ctx.fillText(line1, padX, h + barH * 0.25, w - padX * 2);

        ctx.fillStyle = '#dceaff';
        ctx.font = `600 ${Math.max(11, Math.round(w * 0.022))}px "Segoe UI", system-ui, Arial, sans-serif`;
        ctx.fillText(line2, padX, h + barH * 0.56, w - padX * 2);

        ctx.fillStyle = '#ffd27d';
        ctx.font = `500 ${Math.max(10, Math.round(w * 0.02))}px "Segoe UI", system-ui, Arial, sans-serif`;
        ctx.fillText(line3, padX, h + barH * 0.82, w - padX * 2);
      };
      img.src = log.snapshotDataUrl;

      if (dlBtn) {
        dlBtn.addEventListener('click', () => {
          const link = document.createElement('a');
          link.download = `bukti-${log.userNip}-${log.dateKey}-${log.type.toLowerCase()}.png`;
          link.href = canvas.toDataURL('image/png');
          link.click();
        });
      }
    }

    document.getElementById('approveLogBtn').addEventListener('click', () => submitDecision('APPROVED'));
    document.getElementById('rejectLogBtn').addEventListener('click', () => submitDecision('REJECTED'));
  } catch (err) {
    body.innerHTML = `<div class="empty-state text-err">${escapeHtml(err.message)}</div>`;
  }
}

function closeReviewModal() {
  document.getElementById('reviewModal').classList.add('hidden');
}
