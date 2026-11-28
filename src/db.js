const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const config = require('./config');

let dbInstance = null;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function getLocalDate(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function getLocalTime(date = new Date()) {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function getLocalDateTime(date = new Date()) {
  return `${getLocalDate(date)} ${getLocalTime(date)}`;
}

function timeStrToMinutes(hhmm) {
  if (!hhmm) return 0;
  const parts = String(hhmm).trim().split(':');
  const h = Number(parts[0] || 0);
  const m = Number(parts[1] || 0);
  const s = Number(parts[2] || 0);
  return h * 60 + m + s / 60;
}

function formatMinutesAsHM(totalMinutes) {
  const mins = Math.max(0, Math.round(Number(totalMinutes || 0)));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${h}h ${pad2(m)}m`;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.startsWith('scrypt:')) return false;
  const [, salt, originalHex] = storedHash.split(':');
  if (!salt || !originalHex) return false;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

function getDb(customPath = config.DB_PATH) {
  if (dbInstance) return dbInstance;
  const db = new DatabaseSync(customPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA synchronous = NORMAL;');
  initSchema(db);
  dbInstance = db;
  return dbInstance;
}

function closeDb() {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch (_) {
      // ignore close errors
    }
    dbInstance = null;
  }
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS owners (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL DEFAULT 'Supermarket Owner',
      must_change_password INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS staff (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      emp_id TEXT NOT NULL UNIQUE COLLATE NOCASE,
      full_name TEXT NOT NULL,
      mobile TEXT NOT NULL,
      designation TEXT NOT NULL,
      joining_date TEXT NOT NULL,
      duty_start TEXT NOT NULL,
      duty_end TEXT NOT NULL,
      monthly_salary REAL NOT NULL DEFAULT 0,
      per_day_salary REAL NOT NULL DEFAULT 0,
      photo_path TEXT DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS attendance_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER NOT NULL,
      emp_id TEXT NOT NULL,
      scan_date TEXT NOT NULL,
      scan_time TEXT NOT NULL,
      scan_datetime TEXT NOT NULL,
      scan_type TEXT NOT NULL CHECK(scan_type IN ('IN', 'OUT')),
      status TEXT NOT NULL DEFAULT 'NORMAL',
      late_minutes INTEGER NOT NULL DEFAULT 0,
      early_leave_minutes INTEGER NOT NULL DEFAULT 0,
      session_minutes INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'QR_SCAN',
      note TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (staff_id) REFERENCES staff(id) ON DELETE RESTRICT
    );

    CREATE INDEX IF NOT EXISTS idx_logs_date_staff ON attendance_logs(scan_date, staff_id);
    CREATE INDEX IF NOT EXISTS idx_logs_datetime ON attendance_logs(scan_datetime);

    CREATE TABLE IF NOT EXISTS daily_attendance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER NOT NULL,
      emp_id TEXT NOT NULL,
      work_date TEXT NOT NULL,
      first_in TEXT DEFAULT '',
      last_out TEXT DEFAULT '',
      scan_count INTEGER NOT NULL DEFAULT 0,
      currently_in INTEGER NOT NULL DEFAULT 0,
      punctuality_status TEXT NOT NULL DEFAULT 'ON TIME',
      late_minutes INTEGER NOT NULL DEFAULT 0,
      early_leave_minutes INTEGER NOT NULL DEFAULT 0,
      total_work_minutes INTEGER NOT NULL DEFAULT 0,
      overtime_minutes INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      UNIQUE(staff_id, work_date),
      FOREIGN KEY (staff_id) REFERENCES staff(id) ON DELETE RESTRICT
    );

    CREATE INDEX IF NOT EXISTS idx_daily_date ON daily_attendance(work_date);

    CREATE TABLE IF NOT EXISTS approved_leaves (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER NOT NULL,
      leave_date TEXT NOT NULL,
      leave_type TEXT NOT NULL DEFAULT 'PAID',
      reason TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE(staff_id, leave_date),
      FOREIGN KEY (staff_id) REFERENCES staff(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS salary_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER NOT NULL,
      emp_id TEXT NOT NULL,
      month INTEGER NOT NULL,
      year INTEGER NOT NULL,
      total_working_days INTEGER NOT NULL DEFAULT 0,
      present_days INTEGER NOT NULL DEFAULT 0,
      leave_days INTEGER NOT NULL DEFAULT 0,
      absent_days INTEGER NOT NULL DEFAULT 0,
      late_count INTEGER NOT NULL DEFAULT 0,
      total_late_minutes INTEGER NOT NULL DEFAULT 0,
      total_work_minutes INTEGER NOT NULL DEFAULT 0,
      overtime_minutes INTEGER NOT NULL DEFAULT 0,
      base_salary REAL NOT NULL DEFAULT 0,
      per_day_salary REAL NOT NULL DEFAULT 0,
      absent_deduction REAL NOT NULL DEFAULT 0,
      late_deduction REAL NOT NULL DEFAULT 0,
      overtime_pay REAL NOT NULL DEFAULT 0,
      bonus REAL NOT NULL DEFAULT 0,
      other_deductions REAL NOT NULL DEFAULT 0,
      net_salary REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      notes TEXT DEFAULT '',
      generated_at TEXT NOT NULL,
      UNIQUE(staff_id, month, year),
      FOREIGN KEY (staff_id) REFERENCES staff(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS backup_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL,
      filepath TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      backup_type TEXT NOT NULL DEFAULT 'AUTO',
      status TEXT NOT NULL DEFAULT 'SUCCESS',
      message TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );
  `);

  const now = getLocalDateTime();

  // Seed default owner if none exists
  const ownerCount = db.prepare('SELECT COUNT(*) AS cnt FROM owners').get().cnt;
  if (ownerCount === 0) {
    db.prepare(
      `INSERT INTO owners (username, password_hash, full_name, must_change_password, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?)`
    ).run('owner', hashPassword('admin123'), 'Supermarket Owner', now, now);
  }

  // Seed default settings
  const defaults = {
    supermarket_name: 'SmartMart Supermarket',
    supermarket_subtitle: 'Staff Attendance & Payroll System',
    grace_period_minutes: '10',
    min_scan_interval_seconds: '60',
    early_leave_grace_minutes: '10',
    overtime_enabled: '1',
    overtime_grace_minutes: '30',
    overtime_rate_multiplier: '1.5',
    late_deduction_enabled: '1',
    lates_per_deduction: '3',
    late_deduction_days: '0.5',
    working_days_basis: 'calendar',
    weekly_off_day: 'none',
    backup_dir: config.DEFAULT_BACKUP_DIR,
    backup_hour: '22',
    backup_retention_days: '90',
    scanner_pin: '',
  };

  const insertSetting = db.prepare(
    `INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)`
  );
  for (const [k, v] of Object.entries(defaults)) {
    insertSetting.run(k, String(v), now);
  }
}

function getAllSettings(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const map = {};
  for (const row of rows) {
    map[row.key] = row.value;
  }
  return map;
}

function getSetting(db, key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSettings(db, updates) {
  const now = getLocalDateTime();
  const stmt = db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  );
  for (const [key, value] of Object.entries(updates)) {
    stmt.run(String(key), String(value ?? ''), now);
  }
  return getAllSettings(db);
}

module.exports = {
  getDb,
  closeDb,
  getLocalDate,
  getLocalTime,
  getLocalDateTime,
  timeStrToMinutes,
  formatMinutesAsHM,
  hashPassword,
  verifyPassword,
  getAllSettings,
  getSetting,
  setSettings,
};
