export async function startFrontCamera(videoEl) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error(
      'Browser ini tidak mendukung akses kamera langsung. Gunakan Chrome/Safari versi terbaru melalui HTTPS atau localhost.'
    );
  }

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { exact: 'user' },
        width: { ideal: 640 },
        height: { ideal: 480 },
      },
      audio: false,
    });
  } catch (err) {
    // Sebagian laptop/desktop hanya punya 1 webcam tanpa metadata facingMode exact
    if (err.name === 'OverconstrainedError') {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: 'user',
            width: { ideal: 640 },
            height: { ideal: 480 },
          },
          audio: false,
        });
      } catch (fallbackErr) {
        throw normalizeCameraError(fallbackErr);
      }
    } else {
      throw normalizeCameraError(err);
    }
  }

  const [track] = stream.getVideoTracks();
  const settings = track?.getSettings?.() || {};
  if (settings.facingMode && settings.facingMode !== 'user') {
    track.stop();
    throw new Error(
      'Kamera belakang terdeteksi dan diblokir. Absensi hanya mengizinkan kamera depan (facingMode: user).'
    );
  }

  videoEl.srcObject = stream;
  await videoEl.play();
  return {
    stream,
    facingMode: settings.facingMode || 'user',
    label: track?.label || 'Kamera Depan',
  };
}

export function stopCamera(videoEl) {
  const stream = videoEl?.srcObject;
  if (stream && typeof stream.getTracks === 'function') {
    stream.getTracks().forEach((t) => t.stop());
  }
  if (videoEl) {
    videoEl.srcObject = null;
  }
}

export function normalizeCameraError(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return new Error(
      'Izin kamera ditolak. Buka pengaturan izin situs di browser Anda, aktifkan izin Kamera untuk halaman ini, lalu muat ulang.'
    );
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return new Error('Kamera depan tidak ditemukan pada perangkat ini.');
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return new Error(
      'Kamera sedang digunakan oleh aplikasi lain. Tutup aplikasi kamera/meeting lain lalu coba kembali.'
    );
  }
  return new Error(err?.message || 'Gagal membuka kamera depan.');
}

export function blockUploadOnElement(el) {
  if (!el) return;
  ['dragover', 'drop', 'paste'].forEach((evt) => {
    el.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
  });
}
