const fs = require('node:fs');
const path = require('node:path');
const { backup: sqliteBackup } = require('node:sqlite');
const config = require('./config');
const { getDb, getSetting, getLocalDate, getLocalDateTime } = require('./db');

let schedulerHandle = null;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function getBackupDir(db) {
  const configured = getSetting(db, 'backup_dir', config.DEFAULT_BACKUP_DIR).trim();
  const dir = configured || config.DEFAULT_BACKUP_DIR;
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function performBackup(backupType = 'MANUAL') {
  const db = getDb();
  const backupDir = getBackupDir(db);
  const now = new Date();
  const stamp = `${getLocalDate(now)}_${pad2(now.getHours())}-${pad2(now.getMinutes())}-${pad2(
    now.getSeconds()
  )}`;
  const filename = `supermarket_backup_${stamp}.db`;
  const filepath = path.join(backupDir, filename);

  try {
    await sqliteBackup(db, filepath);
    const stats = fs.statSync(filepath);
    const createdAt = getLocalDateTime(now);
    db.prepare(
      `INSERT INTO backup_logs (filename, filepath, size_bytes, backup_type, status, message, created_at)
       VALUES (?, ?, ?, ?, 'SUCCESS', 'Backup completed safely', ?)`
    ).run(filename, filepath, stats.size, backupType, createdAt);

    cleanupOldBackupFiles(db, backupDir);

    return {
      filename,
      filepath,
      size_bytes: stats.size,
      backup_type: backupType,
      status: 'SUCCESS',
      created_at: createdAt,
    };
  } catch (err) {
    const createdAt = getLocalDateTime(now);
    db.prepare(
      `INSERT INTO backup_logs (filename, filepath, size_bytes, backup_type, status, message, created_at)
       VALUES (?, ?, 0, ?, 'FAILED', ?, ?)`
    ).run(filename, filepath, backupType, err.message, createdAt);
    throw err;
  }
}

function cleanupOldBackupFiles(db, backupDir) {
  const retentionDays = Math.max(60, Number(getSetting(db, 'backup_retention_days', '90')) || 90);
  const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  try {
    const files = fs.readdirSync(backupDir);
    for (const file of files) {
      if (!file.startsWith('supermarket_backup_') || !file.endsWith('.db')) continue;
      const full = path.join(backupDir, file);
      const stat = fs.statSync(full);
      if (stat.mtimeMs < cutoffMs) {
        fs.unlinkSync(full);
      }
    }
  } catch {
    // Do not fail backup if retention cleanup cannot delete an older file
  }
}

function hasTodayAutoBackup(db) {
  const today = getLocalDate();
  const row = db
    .prepare(
      `SELECT id FROM backup_logs
       WHERE status = 'SUCCESS' AND created_at LIKE ?
       LIMIT 1`
    )
    .get(`${today}%`);
  return Boolean(row);
}

async function checkAndRunDailyBackup() {
  const db = getDb();
  if (hasTodayAutoBackup(db)) return null;
  const targetHour = Math.min(23, Math.max(0, Number(getSetting(db, 'backup_hour', '22')) || 22));
  const currentHour = new Date().getHours();
  // Run if we reached the scheduled hour, or if no backup exists at all yet
  const anyBackup = db
    .prepare(`SELECT id FROM backup_logs WHERE status = 'SUCCESS' LIMIT 1`)
    .get();
  if (!anyBackup || currentHour >= targetHour) {
    return performBackup('AUTO');
  }
  return null;
}

function listBackups() {
  const db = getDb();
  const backupDir = getBackupDir(db);
  const logs = db
    .prepare(
      `SELECT id, filename, filepath, size_bytes, backup_type, status, message, created_at
       FROM backup_logs ORDER BY id DESC LIMIT 100`
    )
    .all();

  return {
    backup_dir: backupDir,
    logs: logs.map((l) => ({
      ...l,
      exists: fs.existsSync(l.filepath),
    })),
  };
}

function startBackupScheduler() {
  if (schedulerHandle) return;
  // Ensure at least one initial/daily check shortly after startup
  setTimeout(() => {
    checkAndRunDailyBackup().catch((err) => {
      console.error('[Backup] Startup check failed:', err.message);
    });
  }, 3000);

  // Check every 15 minutes
  schedulerHandle = setInterval(() => {
    checkAndRunDailyBackup().catch((err) => {
      console.error('[Backup] Scheduled check failed:', err.message);
    });
  }, 15 * 60 * 1000);
  if (schedulerHandle.unref) schedulerHandle.unref();
}

function stopBackupScheduler() {
  if (schedulerHandle) {
    clearInterval(schedulerHandle);
    schedulerHandle = null;
  }
}

module.exports = {
  performBackup,
  listBackups,
  checkAndRunDailyBackup,
  startBackupScheduler,
  stopBackupScheduler,
  getBackupDir,
};
