import dgram from 'node:dgram';

const NTP_EPOCH_OFFSET_SEC = 2208988800; // 1900 -> 1970
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

let ntpState = {
  offsetMs: 0,
  lastSyncedAt: null,
  source: 'system-clock',
  lastError: null,
};

// Override simulasi waktu (khusus admin untuk pengujian jadwal)
let simulationOverride = {
  active: false,
  targetTimeIso: null,
  setAtMs: null,
};

export function syncWithNtp(host = 'pool.ntp.org', timeoutMs = 2500) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const packet = Buffer.alloc(48);
    packet[0] = 0x1b; // LI=0, VN=3, Mode=3 (Client)

    const timer = setTimeout(() => {
      socket.close();
      ntpState = {
        ...ntpState,
        source: ntpState.lastSyncedAt ? ntpState.source : 'server-system-clock',
        lastError: 'NTP timeout (jaringan eksternal tidak terjangkau, memakai jam server).',
      };
      resolve({ ok: false, ...ntpState });
    }, timeoutMs);

    const t1 = Date.now();
    socket.send(packet, 0, packet.length, 123, host, (err) => {
      if (err) {
        clearTimeout(timer);
        socket.close();
        ntpState = {
          ...ntpState,
          source: 'server-system-clock',
          lastError: err.message,
        };
        resolve({ ok: false, ...ntpState });
      }
    });

    socket.on('message', (msg) => {
      clearTimeout(timer);
      const t4 = Date.now();
      socket.close();
      if (msg.length >= 48) {
        const secs = msg.readUInt32BE(40) - NTP_EPOCH_OFFSET_SEC;
        const frac = msg.readUInt32BE(44) / 0x100000000;
        const ntpTimeMs = Math.round((secs + frac) * 1000);
        const rtt = t4 - t1;
        ntpState = {
          offsetMs: ntpTimeMs + Math.round(rtt / 2) - t4,
          lastSyncedAt: new Date(ntpTimeMs).toISOString(),
          source: `ntp:${host}`,
          lastError: null,
        };
        resolve({ ok: true, ...ntpState });
      } else {
        resolve({ ok: false, ...ntpState });
      }
    });

    socket.on('error', (err) => {
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // ignore
      }
      ntpState = {
        ...ntpState,
        source: 'server-system-clock',
        lastError: err.message,
      };
      resolve({ ok: false, ...ntpState });
    });
  });
}

export function setSimulationTime(isoStringOrNull) {
  if (!isoStringOrNull) {
    simulationOverride = { active: false, targetTimeIso: null, setAtMs: null };
    return simulationOverride;
  }
  const parsed = Date.parse(isoStringOrNull);
  if (Number.isNaN(parsed)) {
    throw new Error('Format waktu simulasi tidak valid.');
  }
  simulationOverride = {
    active: true,
    targetTimeIso: new Date(parsed).toISOString(),
    setAtMs: Date.now(),
  };
  return simulationOverride;
}

export function getSimulationState() {
  return { ...simulationOverride };
}

export function getAuthoritativeNowMs() {
  if (simulationOverride.active && simulationOverride.targetTimeIso) {
    const elapsed = Date.now() - simulationOverride.setAtMs;
    return Date.parse(simulationOverride.targetTimeIso) + elapsed;
  }
  return Date.now() + ntpState.offsetMs;
}

export function getNtpStatus() {
  return {
    ...ntpState,
    simulationActive: simulationOverride.active,
  };
}

export function getWibParts(nowMs = getAuthoritativeNowMs()) {
  const shifted = new Date(nowMs + WIB_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
    dayOfWeek: shifted.getUTCDay(),
    minutesOfDay: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

export function formatWibIso(nowMs = getAuthoritativeNowMs()) {
  const p = getWibParts(nowMs);
  const pad = (n) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}+07:00`;
}

export function formatWibDateKey(nowMs = getAuthoritativeNowMs()) {
  const p = getWibParts(nowMs);
  const pad = (n) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

function toMinutes(h, m) {
  return Number(h) * 60 + Number(m);
}

function formatHm(h, m) {
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function msUntilWibTime(nowMs, dayOffset, hour, minute) {
  const p = getWibParts(nowMs);
  const startOfWibDayUtc = Date.UTC(p.year, p.month - 1, p.day + dayOffset, hour, minute, 0) - WIB_OFFSET_MS;
  return Math.max(0, startOfWibDayUtc - nowMs);
}

export function evaluateAttendanceWindow(schedule, nowMs = getAuthoritativeNowMs()) {
  const p = getWibParts(nowMs);
  const curMin = p.minutesOfDay;

  const ciOpen = toMinutes(schedule.checkIn.openHour, schedule.checkIn.openMinute);
  const ciClose = toMinutes(schedule.checkIn.closeHour, schedule.checkIn.closeMinute);
  const ciTarget = toMinutes(schedule.checkIn.targetHour, schedule.checkIn.targetMinute);

  const coOpen = toMinutes(schedule.checkOut.openHour, schedule.checkOut.openMinute);
  const coClose = toMinutes(schedule.checkOut.closeHour, schedule.checkOut.closeMinute);
  const coTarget = toMinutes(schedule.checkOut.targetHour, schedule.checkOut.targetMinute);

  let activeSession = null;
  let isLate = false;
  let lateMinutes = 0;
  let nextWindow = null;

  if (curMin >= ciOpen && curMin < ciClose) {
    activeSession = {
      type: 'MASUK',
      label: schedule.checkIn.label || 'Absen Masuk',
      openText: formatHm(schedule.checkIn.openHour, schedule.checkIn.openMinute),
      targetText: formatHm(schedule.checkIn.targetHour, schedule.checkIn.targetMinute),
      closeText: formatHm(schedule.checkIn.closeHour, schedule.checkIn.closeMinute),
      msRemaining: msUntilWibTime(nowMs, 0, schedule.checkIn.closeHour, schedule.checkIn.closeMinute),
    };
    if (curMin > ciTarget) {
      isLate = true;
      lateMinutes = curMin - ciTarget;
    }
  } else if (curMin >= coOpen && curMin < coClose) {
    activeSession = {
      type: 'PULANG',
      label: schedule.checkOut.label || 'Absen Pulang',
      openText: formatHm(schedule.checkOut.openHour, schedule.checkOut.openMinute),
      targetText: formatHm(schedule.checkOut.targetHour, schedule.checkOut.targetMinute),
      closeText: formatHm(schedule.checkOut.closeHour, schedule.checkOut.closeMinute),
      msRemaining: msUntilWibTime(nowMs, 0, schedule.checkOut.closeHour, schedule.checkOut.closeMinute),
    };
    if (curMin < coTarget) {
      // Masih di jendela 15:55 - 16:00 (pra-absen pulang)
      isLate = false;
      lateMinutes = 0;
    }
  }

  if (curMin < ciOpen) {
    nextWindow = {
      type: 'MASUK',
      label: schedule.checkIn.label || 'Absen Masuk',
      openText: formatHm(schedule.checkIn.openHour, schedule.checkIn.openMinute),
      targetText: formatHm(schedule.checkIn.targetHour, schedule.checkIn.targetMinute),
      msUntilOpen: msUntilWibTime(nowMs, 0, schedule.checkIn.openHour, schedule.checkIn.openMinute),
      isTomorrow: false,
    };
  } else if (curMin < coOpen) {
    nextWindow = {
      type: 'PULANG',
      label: schedule.checkOut.label || 'Absen Pulang',
      openText: formatHm(schedule.checkOut.openHour, schedule.checkOut.openMinute),
      targetText: formatHm(schedule.checkOut.targetHour, schedule.checkOut.targetMinute),
      msUntilOpen: msUntilWibTime(nowMs, 0, schedule.checkOut.openHour, schedule.checkOut.openMinute),
      isTomorrow: false,
    };
  } else {
    nextWindow = {
      type: 'MASUK',
      label: schedule.checkIn.label || 'Absen Masuk',
      openText: formatHm(schedule.checkIn.openHour, schedule.checkIn.openMinute),
      targetText: formatHm(schedule.checkIn.targetHour, schedule.checkIn.targetMinute),
      msUntilOpen: msUntilWibTime(nowMs, 1, schedule.checkIn.openHour, schedule.checkIn.openMinute),
      isTomorrow: true,
    };
  }

  return {
    allowed: Boolean(activeSession),
    activeSession,
    isLate,
    lateMinutes,
    nextWindow,
    serverTimeMs: nowMs,
    serverTimeIso: formatWibIso(nowMs),
    dateKey: formatWibDateKey(nowMs),
    timeSource: getNtpStatus().source,
    simulationActive: simulationOverride.active,
  };
}
