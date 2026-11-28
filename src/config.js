const path = require('node:path');
const fs = require('node:fs');

const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DEFAULT_BACKUP_DIR = path.join(ROOT_DIR, 'backups');
const UPLOADS_DIR = path.join(ROOT_DIR, 'uploads');
const PHOTOS_DIR = path.join(UPLOADS_DIR, 'photos');
const QR_DIR = path.join(UPLOADS_DIR, 'qrcodes');
const DB_PATH = path.join(DATA_DIR, 'supermarket_attendance.db');
const SECRET_PATH = path.join(DATA_DIR, '.session_secret');

for (const dir of [DATA_DIR, DEFAULT_BACKUP_DIR, UPLOADS_DIR, PHOTOS_DIR, QR_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

module.exports = {
  PORT: Number(process.env.PORT || 3000),
  HOST: process.env.HOST || '0.0.0.0',
  ROOT_DIR,
  DATA_DIR,
  DEFAULT_BACKUP_DIR,
  UPLOADS_DIR,
  PHOTOS_DIR,
  QR_DIR,
  DB_PATH,
  SECRET_PATH,
  SESSION_COOKIE_NAME: 'sm_owner_session',
  SESSION_TTL_MS: 12 * 60 * 60 * 1000, // 12 hours
};
