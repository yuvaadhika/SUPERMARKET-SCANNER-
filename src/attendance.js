const EventEmitter = require('node:events');
const {
  getDb,
  getAllSettings,
  getLocalDate,
  getLocalTime,
  getLocalDateTime,
  timeStrToMinutes,
} = require('./db');

const attendanceEvents = new EventEmitter();
attendanceEvents.setMaxListeners(100);

function diffDateTimeSeconds(dtA, dtB) {
  // dt format: "YYYY-MM-DD HH:MM:SS"
  const a = new Date(dtA.replace(' ', 'T'));
  const b = new Date(dtB.replace(' ', 'T'));
  return (b.getTime() - a.getTime()) / 1000;
}

/**
 * Recompute daily_attendance summary row from attendance_logs for (staffId, workDate).
 * Supports multiple IN/OUT sessions per day (e.g., break IN/OUT) accurately.
 */
function recomputeDailySummary(db, staff, workDate, settings) {
  const logs = db
    .prepare(
      `SELECT * FROM attendance_logs
       WHERE staff_id = ? AND scan_date = ?
       ORDER BY scan_datetime ASC, id ASC`
    )
    .all(staff.id, workDate);

  const nowStr = getLocalDateTime();
  if (logs.length === 0) {
    db.prepare('DELETE FROM daily_attendance WHERE staff_id = ? AND work_date = ?').run(
      staff.id,
      workDate
    );
    return null;
  }

  const graceMins = Number(settings.grace_period_minutes ?? 10);
  const earlyGraceMins = Number(settings.early_leave_grace_minutes ?? 10);
  const otEnabled = settings.overtime_enabled !== '0';
  const otGraceMins = Number(settings.overtime_grace_minutes ?? 30);

  let firstIn = '';
  let lastOut = '';
  let currentlyIn = 0;
  let openInDt = null;
  let totalWorkMinutes = 0;

  for (const log of logs) {
    if (log.scan_type === 'IN') {
      if (!firstIn) firstIn = log.scan_time;
      openInDt = log.scan_datetime;
      currentlyIn = 1;
    } else if (log.scan_type === 'OUT') {
      lastOut = log.scan_time;
      if (openInDt) {
        const secs = Math.max(0, diffDateTimeSeconds(openInDt, log.scan_datetime));
        const sessMins = Math.round(secs / 60);
        totalWorkMinutes += sessMins;
        if (log.session_minutes !== sessMins) {
          db.prepare('UPDATE attendance_logs SET session_minutes = ? WHERE id = ?').run(
            sessMins,
            log.id
          );
        }
        openInDt = null;
      }
      currentlyIn = 0;
    }
  }

  // Punctuality based on first IN of the day
  let lateMinutes = 0;
  let punctualityStatus = 'ON TIME';
  if (firstIn) {
    const firstInMins = timeStrToMinutes(firstIn);
    const dutyStartMins = timeStrToMinutes(staff.duty_start);
    const lateDiff = firstInMins - dutyStartMins;
    if (lateDiff > graceMins) {
      punctualityStatus = 'LATE';
      lateMinutes = Math.max(1, Math.round(lateDiff));
    }
  }

  // Early leave & Overtime based on completed shifts
  let earlyLeaveMinutes = 0;
  let overtimeMinutes = 0;

  let scheduledShiftMins = timeStrToMinutes(staff.duty_end) - timeStrToMinutes(staff.duty_start);
  if (scheduledShiftMins <= 0) scheduledShiftMins += 24 * 60;

  if (lastOut && currentlyIn === 0) {
    const lastOutMins = timeStrToMinutes(lastOut);
    const dutyEndMins = timeStrToMinutes(staff.duty_end);
    // Only evaluate early leave if same-day standard shift
    if (dutyEndMins > timeStrToMinutes(staff.duty_start)) {
      const earlyDiff = dutyEndMins - lastOutMins;
      if (earlyDiff > earlyGraceMins) {
        earlyLeaveMinutes = Math.round(earlyDiff);
      }
    }
  }

  if (otEnabled && totalWorkMinutes > scheduledShiftMins + otGraceMins) {
    overtimeMinutes = Math.round(totalWorkMinutes - scheduledShiftMins);
  }

  db.prepare(
    `INSERT INTO daily_attendance (
       staff_id, emp_id, work_date, first_in, last_out, scan_count,
       currently_in, punctuality_status, late_minutes, early_leave_minutes,
       total_work_minutes, overtime_minutes, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(staff_id, work_date) DO UPDATE SET
       first_in = excluded.first_in,
       last_out = excluded.last_out,
       scan_count = excluded.scan_count,
       currently_in = excluded.currently_in,
       punctuality_status = excluded.punctuality_status,
       late_minutes = excluded.late_minutes,
       early_leave_minutes = excluded.early_leave_minutes,
       total_work_minutes = excluded.total_work_minutes,
       overtime_minutes = excluded.overtime_minutes,
       updated_at = excluded.updated_at`
  ).run(
    staff.id,
    staff.emp_id,
    workDate,
    firstIn,
    lastOut,
    logs.length,
    currentlyIn,
    punctualityStatus,
    lateMinutes,
    earlyLeaveMinutes,
    totalWorkMinutes,
    overtimeMinutes,
    nowStr
  );

  return db
    .prepare('SELECT * FROM daily_attendance WHERE staff_id = ? AND work_date = ?')
    .get(staff.id, workDate);
}

/**
 * Process a QR scan (from USB 2D scanner, mobile camera, or manual scanner box).
 * Optional `nowDate` parameter allows deterministic testing with custom timestamps.
 */
function processQrScan(rawCode, { source = 'QR_SCAN', nowDate = new Date() } = {}) {
  const db = getDb();
  const settings = getAllSettings(db);
  const empCode = String(rawCode || '')
    .replace(/[\r\n\t\uFEFF]/g, '')
    .trim()
    .toUpperCase();

  if (!empCode) {
    return { ok: false, code: 'EMPTY_CODE', message: 'Empty QR code received.' };
  }

  const staff = db
    .prepare('SELECT * FROM staff WHERE UPPER(emp_id) = UPPER(?)')
    .get(empCode);

  if (!staff) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: `Unrecognized Employee ID: ${empCode}`,
    };
  }

  if (!staff.is_active) {
    return {
      ok: false,
      code: 'INACTIVE_STAFF',
      message: `${staff.full_name} (${staff.emp_id}) is marked inactive.`,
    };
  }

  const scanDate = getLocalDate(nowDate);
  const scanTime = getLocalTime(nowDate);
  const scanDatetime = `${scanDate} ${scanTime}`;
  const minIntervalSec = Math.max(
    0,
    Number(settings.min_scan_interval_seconds ?? 60)
  );

  // Duplicate scan prevention across recent scans
  const lastGlobalScan = db
    .prepare(
      `SELECT * FROM attendance_logs
       WHERE staff_id = ?
       ORDER BY scan_datetime DESC, id DESC
       LIMIT 1`
    )
    .get(staff.id);

  if (lastGlobalScan && minIntervalSec > 0) {
    const elapsedSec = diffDateTimeSeconds(lastGlobalScan.scan_datetime, scanDatetime);
    if (elapsedSec >= 0 && elapsedSec < minIntervalSec) {
      const waitSec = Math.ceil(minIntervalSec - elapsedSec);
      return {
        ok: false,
        duplicate: true,
        code: 'DUPLICATE_SCAN',
        wait_seconds: waitSec,
        message: `Duplicate scan ignored for ${staff.full_name}. Please wait ${waitSec}s before next scan.`,
        staff: {
          emp_id: staff.emp_id,
          full_name: staff.full_name,
          designation: staff.designation,
          photo_path: staff.photo_path,
        },
        last_scan_type: lastGlobalScan.scan_type,
        last_scan_time: lastGlobalScan.scan_time,
      };
    }
  }

  // Determine today's IN / OUT toggle
  const lastTodayScan = db
    .prepare(
      `SELECT * FROM attendance_logs
       WHERE staff_id = ? AND scan_date = ?
       ORDER BY scan_datetime DESC, id DESC
       LIMIT 1`
    )
    .get(staff.id, scanDate);

  const nextType = !lastTodayScan || lastTodayScan.scan_type === 'OUT' ? 'IN' : 'OUT';
  const graceMins = Number(settings.grace_period_minutes ?? 10);
  const earlyGraceMins = Number(settings.early_leave_grace_minutes ?? 10);

  let status = 'NORMAL';
  let lateMinutes = 0;
  let earlyLeaveMinutes = 0;
  let sessionMinutes = 0;

  if (nextType === 'IN') {
    if (!lastTodayScan) {
      // First IN of the day -> Late arrival evaluation
      const scanMins = timeStrToMinutes(scanTime);
      const startMins = timeStrToMinutes(staff.duty_start);
      const diff = scanMins - startMins;
      if (diff > graceMins) {
        status = 'LATE';
        lateMinutes = Math.max(1, Math.round(diff));
      } else {
        status = 'ON TIME';
      }
    } else {
      status = 'RE-ENTRY';
    }
  } else {
    // OUT scan
    const secs = Math.max(0, diffDateTimeSeconds(lastTodayScan.scan_datetime, scanDatetime));
    sessionMinutes = Math.round(secs / 60);

    const outMins = timeStrToMinutes(scanTime);
    const endMins = timeStrToMinutes(staff.duty_end);
    if (endMins > timeStrToMinutes(staff.duty_start) && endMins - outMins > earlyGraceMins) {
      status = 'EARLY OUT';
      earlyLeaveMinutes = Math.round(endMins - outMins);
    } else {
      status = 'CHECKED OUT';
    }
  }

  const insertRes = db
    .prepare(
      `INSERT INTO attendance_logs (
         staff_id, emp_id, scan_date, scan_time, scan_datetime,
         scan_type, status, late_minutes, early_leave_minutes,
         session_minutes, source, note, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)`
    )
    .run(
      staff.id,
      staff.emp_id,
      scanDate,
      scanTime,
      scanDatetime,
      nextType,
      status,
      lateMinutes,
      earlyLeaveMinutes,
      sessionMinutes,
      source,
      scanDatetime
    );

  const summary = recomputeDailySummary(db, staff, scanDate, settings);

  const result = {
    ok: true,
    log_id: Number(insertRes.lastInsertRowid),
    scan_type: nextType,
    status,
    scan_date: scanDate,
    scan_time: scanTime,
    scan_datetime: scanDatetime,
    late_minutes: lateMinutes,
    early_leave_minutes: earlyLeaveMinutes,
    session_minutes: sessionMinutes,
    total_work_minutes: summary ? summary.total_work_minutes : 0,
    punctuality_status: summary ? summary.punctuality_status : status,
    staff: {
      id: staff.id,
      emp_id: staff.emp_id,
      full_name: staff.full_name,
      designation: staff.designation,
      duty_start: staff.duty_start,
      duty_end: staff.duty_end,
      photo_path: staff.photo_path,
    },
    message:
      nextType === 'IN'
        ? `${staff.full_name} checked IN at ${scanTime} (${status})`
        : `${staff.full_name} checked OUT at ${scanTime}`,
  };

  attendanceEvents.emit('scan', result);
  return result;
}

/**
 * Manual attendance entry by Owner (for forgotten card / adjustments).
 */
function addManualAttendance({ staffId, scanDate, scanTime, scanType, note = '' }) {
  const db = getDb();
  const settings = getAllSettings(db);
  const staff = db.prepare('SELECT * FROM staff WHERE id = ?').get(staffId);
  if (!staff) throw new Error('Staff member not found.');

  const cleanType = String(scanType || '').toUpperCase();
  if (cleanType !== 'IN' && cleanType !== 'OUT') {
    throw new Error('Scan type must be IN or OUT.');
  }

  const normalizedTime = scanTime.length === 5 ? `${scanTime}:00` : scanTime;
  const scanDatetime = `${scanDate} ${normalizedTime}`;
  const graceMins = Number(settings.grace_period_minutes ?? 10);

  let status = cleanType === 'IN' ? 'ON TIME' : 'CHECKED OUT';
  let lateMinutes = 0;

  if (cleanType === 'IN') {
    const existingFirst = db
      .prepare(
        `SELECT id FROM attendance_logs WHERE staff_id = ? AND scan_date = ? AND scan_type = 'IN' LIMIT 1`
      )
      .get(staff.id, scanDate);
    if (!existingFirst) {
      const diff = timeStrToMinutes(normalizedTime) - timeStrToMinutes(staff.duty_start);
      if (diff > graceMins) {
        status = 'LATE';
        lateMinutes = Math.max(1, Math.round(diff));
      }
    } else {
      status = 'RE-ENTRY';
    }
  }

  db.prepare(
    `INSERT INTO attendance_logs (
       staff_id, emp_id, scan_date, scan_time, scan_datetime,
       scan_type, status, late_minutes, early_leave_minutes,
       session_minutes, source, note, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'MANUAL', ?, ?)`
  ).run(
    staff.id,
    staff.emp_id,
    scanDate,
    normalizedTime,
    scanDatetime,
    cleanType,
    status,
    lateMinutes,
    String(note || 'Manual owner entry'),
    getLocalDateTime()
  );

  const summary = recomputeDailySummary(db, staff, scanDate, settings);
  attendanceEvents.emit('scan', {
    ok: true,
    manual: true,
    staff_id: staff.id,
    emp_id: staff.emp_id,
    scan_date: scanDate,
    scan_time: normalizedTime,
    scan_type: cleanType,
  });

  return summary;
}

function deleteAttendanceLog(logId) {
  const db = getDb();
  const settings = getAllSettings(db);
  const log = db.prepare('SELECT * FROM attendance_logs WHERE id = ?').get(logId);
  if (!log) throw new Error('Attendance log not found.');
  const staff = db.prepare('SELECT * FROM staff WHERE id = ?').get(log.staff_id);
  db.prepare('DELETE FROM attendance_logs WHERE id = ?').run(logId);
  if (staff) {
    recomputeDailySummary(db, staff, log.scan_date, settings);
  }
  attendanceEvents.emit('scan', { ok: true, deleted: true, log_id: logId });
}

module.exports = {
  attendanceEvents,
  processQrScan,
  addManualAttendance,
  deleteAttendanceLog,
  recomputeDailySummary,
};
