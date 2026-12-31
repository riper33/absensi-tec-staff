import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_CONFIG } from './config.js';
import { generateId, hashPassword } from './crypto.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'tec-attendance.json');

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function createInitialDb() {
  const now = new Date().toISOString();
  return {
    version: 1,
    config: structuredClone(DEFAULT_CONFIG),
    users: [
      {
        id: 'usr_admin',
        nip: 'ADMIN',
        name: 'Administrator TEC',
        role: 'ADMIN',
        position: 'HR & Operasional',
        active: true,
        passwordHash: hashPassword('admin123'),
        faceRegistered: false,
        faceEmbeddingEncrypted: null,
        faceRegisteredAt: null,
        faceBackgroundScoreAtEnroll: null,
        deviceBinding: null,
        createdAt: now,
      },
      {
        id: 'usr_staff_01',
        nip: 'TEC-001',
        name: 'Siti Rahmawati',
        role: 'STAFF',
        position: 'Front Office & Resepsionis',
        active: true,
        passwordHash: hashPassword('staf123'),
        faceRegistered: false,
        faceEmbeddingEncrypted: null,
        faceRegisteredAt: null,
        faceBackgroundScoreAtEnroll: null,
        deviceBinding: null,
        createdAt: now,
      },
      {
        id: 'usr_staff_02',
        nip: 'TEC-002',
        name: 'Kenji Pratama',
        role: 'STAFF',
        position: 'Academic Counselor',
        active: true,
        passwordHash: hashPassword('staf123'),
        faceRegistered: false,
        faceEmbeddingEncrypted: null,
        faceRegisteredAt: null,
        faceBackgroundScoreAtEnroll: null,
        deviceBinding: null,
        createdAt: now,
      },
    ],
    attendanceLogs: [],
  };
}

let dbCache = null;

export function loadDb() {
  if (dbCache) return dbCache;
  ensureDir();
  if (!fs.existsSync(DB_FILE)) {
    dbCache = createInitialDb();
    saveDb(dbCache);
    return dbCache;
  }
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    dbCache = {
      ...createInitialDb(),
      ...parsed,
      config: {
        ...structuredClone(DEFAULT_CONFIG),
        ...(parsed.config || {}),
        schedule: {
          ...structuredClone(DEFAULT_CONFIG.schedule),
          ...(parsed.config?.schedule || {}),
        },
        geofence: {
          ...structuredClone(DEFAULT_CONFIG.geofence),
          ...(parsed.config?.geofence || {}),
        },
        thresholds: {
          ...structuredClone(DEFAULT_CONFIG.thresholds),
          ...(parsed.config?.thresholds || {}),
        },
        backgroundTemplate: {
          ...structuredClone(DEFAULT_CONFIG.backgroundTemplate),
          ...(parsed.config?.backgroundTemplate || {}),
        },
      },
    };
    return dbCache;
  } catch {
    dbCache = createInitialDb();
    saveDb(dbCache);
    return dbCache;
  }
}

export function saveDb(nextDb = dbCache) {
  ensureDir();
  dbCache = nextDb;
  const tmpFile = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(nextDb, null, 2), { mode: 0o600 });
  fs.renameSync(tmpFile, DB_FILE);
}

export function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    nip: user.nip,
    name: user.name,
    role: user.role,
    position: user.position,
    active: user.active,
    faceRegistered: Boolean(user.faceRegistered),
    faceRegisteredAt: user.faceRegisteredAt,
    faceBackgroundScoreAtEnroll: user.faceBackgroundScoreAtEnroll,
    deviceBinding: user.deviceBinding
      ? {
          boundAt: user.deviceBinding.boundAt,
          label: user.deviceBinding.label,
          fingerprintPrefix: user.deviceBinding.fingerprintHash.slice(0, 10),
        }
      : null,
    createdAt: user.createdAt,
  };
}

export function createUser({ nip, name, position, role = 'STAFF', password }) {
  const db = loadDb();
  const cleanNip = String(nip || '').trim().toUpperCase();
  if (!cleanNip || !name || !password) {
    throw new Error('NIP, nama, dan kata sandi wajib diisi.');
  }
  if (db.users.some((u) => u.nip.toUpperCase() === cleanNip)) {
    throw new Error(`NIP ${cleanNip} sudah terdaftar.`);
  }
  const user = {
    id: generateId('usr'),
    nip: cleanNip,
    name: String(name).trim(),
    role: role === 'ADMIN' ? 'ADMIN' : 'STAFF',
    position: String(position || 'Staf').trim(),
    active: true,
    passwordHash: hashPassword(password),
    faceRegistered: false,
    faceEmbeddingEncrypted: null,
    faceRegisteredAt: null,
    faceBackgroundScoreAtEnroll: null,
    deviceBinding: null,
    createdAt: new Date().toISOString(),
  };
  db.users.push(user);
  saveDb(db);
  return user;
}
