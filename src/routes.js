const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const {
  getDb,
  getAllSettings,
  setSettings,
  getSetting,
  getLocalDate,
  getLocalDateTime,
} = require('./db');
const {
  getAuthenticatedOwner,
  requireOwner,
  setSessionCookie,
  clearSessionCookie,
  authenticateOwner,
  updateOwnerCredentials,
} = require('./auth');
const { saveQrFile, generateQrBuffer, generateIdCardPdfBuffer } = require('./qr');
const {
  attendanceEvents,
  processQrScan,
  addManualAttendance,
  deleteAttendanceLog,
} = require('./attendance');
const {
  calculateMonthlyPayroll,
  saveMonthlyPayroll,
  generatePayslipPdfBuffer,
  getMonthDateRange,
} = require('./payroll');
const { performBackup, listBackups } = require('./backup');
const { getReportDataset, generateReportExcel, generateReportPdf } = require('./reports');

const router = express.Router();

function saveBase64Photo(empId, dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    return null;
  }
  const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
  if (!match) return null;
  const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
  const buf = Buffer.from(match[2], 'base64');
  if (buf.length > 2 * 1024 * 1024) {
    throw new Error('Staff photo must be under 2 MB.');
  }
  const filename = `${empId.toUpperCase()}_${Date.now()}.${ext}`;
  const fullPath = path.join(config.PHOTOS_DIR, filename);
  fs.writeFileSync(fullPath, buf);
  return `/uploads/photos/${filename}`;
}

// Health check
router.get('/health', (_req, res) => {
  res.json({ ok: true, time: getLocalDateTime() });
});

// ================= AUTHENTICATION =================
router.get('/auth/status', (req, res) => {
  const owner = getAuthenticatedOwner(req);
  const db = getDb();
  const supermarketName = getSetting(db, 'supermarket_name', 'SmartMart Supermarket');
  const subtitle = getSetting(db, 'supermarket_subtitle', 'Staff Attendance & Payroll System');
  res.json({
    authenticated: Boolean(owner),
    owner,
    supermarket_name: supermarketName,
    supermarket_subtitle: subtitle,
  });
});

router.post('/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  const owner = authenticateOwner(username, password);
  if (!owner) {
    return res.status(401).json({ error: 'Invalid username or password.' });
  }
  setSessionCookie(res, owner);
  return res.json({ ok: true, owner });
});

router.post('/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

router.post('/auth/change-credentials', requireOwner, (req, res) => {
  try {
    const updated = updateOwnerCredentials(req.owner.id, req.body || {});
    setSessionCookie(res, updated);
    res.json({ ok: true, owner: updated });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ================= REAL-TIME SSE STREAM =================
router.get('/events', requireOwner, (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (payload) => {
    res.write(`event: attendance\ndata: ${JSON.stringify(payload)}\n\n`);
  };

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
  attendanceEvents.on('scan', sendEvent);

  const heartbeat = setInterval(() => {
    res.write(': ping\n\n');
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    attendanceEvents.off('scan', sendEvent);
  });
});

// ================= PUBLIC COUNTER SCANNER KIOSK APIs =================
// Never returns salary, mobile, or private owner settings.
router.get('/scanner/config', (_req, res) => {
  const db = getDb();
  const settings = getAllSettings(db);
  res.json({
    supermarket_name: settings.supermarket_name || 'SmartMart Supermarket',
    min_scan_interval_seconds: Number(settings.min_scan_interval_seconds || 60),
    grace_period_minutes: Number(settings.grace_period_minutes || 10),
    pin_required: Boolean(settings.scanner_pin && settings.scanner_pin.trim().length > 0),
  });
});

router.post('/scanner/scan', (req, res) => {
  const db = getDb();
  const requiredPin = getSetting(db, 'scanner_pin', '').trim();
  const { code, source, pin } = req.body || {};

  if (requiredPin && String(pin || '').trim() !== requiredPin) {
    return res.status(403).json({ ok: false, error: 'Invalid Scanner Kiosk PIN.' });
  }

  const result = processQrScan(code, { source: source || 'QR_SCAN' });
  if (!result.ok) {
    const status = result.duplicate ? 429 : 400;
    return res.status(status).json(result);
  }
  return res.json(result);
});

router.get('/scanner/recent', (_req, res) => {
  const db = getDb();
  const today = getLocalDate();
  const rows = db
    .prepare(
      `SELECT l.id, l.emp_id, s.full_name, s.designation, s.photo_path,
              l.scan_date, l.scan_time, l.scan_type, l.status, l.late_minutes
       FROM attendance_logs l
       JOIN staff s ON s.id = l.staff_id
       WHERE l.scan_date = ?
       ORDER BY l.id DESC
       LIMIT 15`
    )
    .all(today);
  res.json({ date: today, scans: rows });
});

// ================= OWNER DASHBOARD =================
router.get('/dashboard', requireOwner, (_req, res) => {
  const db = getDb();
  const today = getLocalDate();
  const [yStr, mStr] = today.split('-');
  const month = Number(mStr);
  const year = Number(yStr);

  const activeStaff = db
    .prepare('SELECT * FROM staff WHERE is_active = 1 ORDER BY emp_id ASC')
    .all();
  const todayDaily = db
    .prepare('SELECT * FROM daily_attendance WHERE work_date = ?')
    .all(today);
  const todayLeaves = db
    .prepare('SELECT * FROM approved_leaves WHERE leave_date = ?')
    .all(today);
  const recentScans = db
    .prepare(
      `SELECT l.*, s.full_name, s.designation, s.photo_path
       FROM attendance_logs l
       JOIN staff s ON s.id = l.staff_id
       WHERE l.scan_date = ?
       ORDER BY l.id DESC
       LIMIT 20`
    )
    .all(today);

  const dailyMap = new Map(todayDaily.map((d) => [d.staff_id, d]));
  const leaveMap = new Map(todayLeaves.map((l) => [l.staff_id, l]));

  let presentCount = 0;
  let lateCount = 0;
  let workingCount = 0;
  let leaveCount = 0;
  let absentCount = 0;

  const todayBoard = activeStaff.map((st) => {
    const d = dailyMap.get(st.id);
    const lv = leaveMap.get(st.id);
    if (d) {
      presentCount += 1;
      if (d.punctuality_status === 'LATE') lateCount += 1;
      if (d.currently_in === 1) workingCount += 1;
      return {
        staff_id: st.id,
        emp_id: st.emp_id,
        full_name: st.full_name,
        designation: st.designation,
        duty_start: st.duty_start,
        duty_end: st.duty_end,
        photo_path: st.photo_path,
        state: d.currently_in ? 'WORKING' : 'CHECKED_OUT',
        punctuality_status: d.punctuality_status,
        first_in: d.first_in,
        last_out: d.last_out,
        scan_count: d.scan_count,
        late_minutes: d.late_minutes,
        total_work_minutes: d.total_work_minutes,
        overtime_minutes: d.overtime_minutes,
      };
    }
    if (lv) {
      leaveCount += 1;
      return {
        staff_id: st.id,
        emp_id: st.emp_id,
        full_name: st.full_name,
        designation: st.designation,
        duty_start: st.duty_start,
        duty_end: st.duty_end,
        photo_path: st.photo_path,
        state: 'ON_LEAVE',
        punctuality_status: 'LEAVE',
        first_in: '',
        last_out: '',
        scan_count: 0,
        late_minutes: 0,
        total_work_minutes: 0,
        overtime_minutes: 0,
      };
    }
    absentCount += 1;
    return {
      staff_id: st.id,
      emp_id: st.emp_id,
      full_name: st.full_name,
      designation: st.designation,
      duty_start: st.duty_start,
      duty_end: st.duty_end,
      photo_path: st.photo_path,
      state: 'ABSENT',
      punctuality_status: 'ABSENT',
      first_in: '',
      last_out: '',
      scan_count: 0,
      late_minutes: 0,
      total_work_minutes: 0,
      overtime_minutes: 0,
    };
  });

  const payrollSummary = calculateMonthlyPayroll(month, year);

  res.json({
    today,
    month,
    year,
    kpis: {
      total_staff: activeStaff.length,
      present_staff: presentCount,
      absent_staff: absentCount,
      leave_staff: leaveCount,
      late_staff: lateCount,
      currently_working: workingCount,
    },
    today_attendance: todayBoard,
    recent_scans: recentScans,
    monthly_summary: payrollSummary.items,
  });
});

// ================= STAFF MANAGEMENT =================
router.get('/staff', requireOwner, (req, res) => {
  const db = getDb();
  const includeInactive = req.query.includeInactive === '1';
  const rows = db
    .prepare(
      `SELECT * FROM staff ${includeInactive ? '' : 'WHERE is_active = 1'}
       ORDER BY is_active DESC, emp_id ASC`
    )
    .all();
  res.json({ staff: rows });
});

router.post('/staff', requireOwner, async (req, res) => {
  try {
    const db = getDb();
    const b = req.body || {};
    const empId = String(b.emp_id || '').trim().toUpperCase();
    const fullName = String(b.full_name || '').trim();
    const mobile = String(b.mobile || '').trim();
    const designation = String(b.designation || '').trim();
    const joiningDate = String(b.joining_date || getLocalDate()).trim();
    const dutyStart = String(b.duty_start || '09:00').trim();
    const dutyEnd = String(b.duty_end || '21:00').trim();
    const monthlySalary = Number(b.monthly_salary || 0);
    const perDaySalary =
      Number(b.per_day_salary || 0) || Number((monthlySalary / 30).toFixed(2));

    if (!empId || !fullName || !mobile || !designation) {
      return res
        .status(400)
        .json({ error: 'Employee ID, Name, Mobile, and Designation are required.' });
    }

    const exists = db
      .prepare('SELECT id FROM staff WHERE UPPER(emp_id) = UPPER(?)')
      .get(empId);
    if (exists) {
      return res.status(409).json({ error: `Employee ID ${empId} already exists.` });
    }

    const photoPath = saveBase64Photo(empId, b.photo_data) || '';
    const now = getLocalDateTime();
    const result = db
      .prepare(
        `INSERT INTO staff (
           emp_id, full_name, mobile, designation, joining_date,
           duty_start, duty_end, monthly_salary, per_day_salary,
           photo_path, is_active, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(
        empId,
        fullName,
        mobile,
        designation,
        joiningDate,
        dutyStart,
        dutyEnd,
        monthlySalary,
        perDaySalary,
        photoPath,
        now,
        now
      );

    await saveQrFile(empId);
    const created = db
      .prepare('SELECT * FROM staff WHERE id = ?')
      .get(Number(result.lastInsertRowid));
    return res.status(201).json({ ok: true, staff: created });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

router.put('/staff/:id', requireOwner, async (req, res) => {
  try {
    const db = getDb();
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM staff WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Staff member not found.' });

    const b = req.body || {};
    const empId = String(b.emp_id || existing.emp_id).trim().toUpperCase();
    const fullName = String(b.full_name || existing.full_name).trim();
    const mobile = String(b.mobile || existing.mobile).trim();
    const designation = String(b.designation || existing.designation).trim();
    const joiningDate = String(b.joining_date || existing.joining_date).trim();
    const dutyStart = String(b.duty_start || existing.duty_start).trim();
    const dutyEnd = String(b.duty_end || existing.duty_end).trim();
    const monthlySalary =
      b.monthly_salary !== undefined ? Number(b.monthly_salary) : existing.monthly_salary;
    const perDaySalary =
      b.per_day_salary !== undefined ? Number(b.per_day_salary) : existing.per_day_salary;
    const isActive =
      b.is_active !== undefined ? (b.is_active ? 1 : 0) : existing.is_active;

    let photoPath = existing.photo_path;
    if (b.photo_data) {
      photoPath = saveBase64Photo(empId, b.photo_data) || photoPath;
    } else if (b.remove_photo) {
      photoPath = '';
    }

    const now = getLocalDateTime();
    db.prepare(
      `UPDATE staff SET
         emp_id = ?, full_name = ?, mobile = ?, designation = ?, joining_date = ?,
         duty_start = ?, duty_end = ?, monthly_salary = ?, per_day_salary = ?,
         photo_path = ?, is_active = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      empId,
      fullName,
      mobile,
      designation,
      joiningDate,
      dutyStart,
      dutyEnd,
      monthlySalary,
      perDaySalary,
      photoPath,
      isActive,
      now,
      id
    );

    await saveQrFile(empId);
    const updated = db.prepare('SELECT * FROM staff WHERE id = ?').get(id);
    return res.json({ ok: true, staff: updated });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// ================= QR CODE & ID CARDS =================
router.get('/staff/:id/qr.png', requireOwner, async (req, res) => {
  try {
    const db = getDb();
    const staff = db.prepare('SELECT * FROM staff WHERE id = ?').get(Number(req.params.id));
    if (!staff) return res.status(404).send('Not found');
    const buf = await generateQrBuffer(staff.emp_id);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Disposition', `inline; filename="${staff.emp_id}_qr.png"`);
    res.send(buf);
  } catch (err) {
    res.status(500).send(err.message);
  }
});

router.get('/staff/:id/idcard.pdf', requireOwner, async (req, res) => {
  try {
    const db = getDb();
    const staff = db.prepare('SELECT * FROM staff WHERE id = ?').get(Number(req.params.id));
    if (!staff) return res.status(404).send('Not found');
    const supermarketName = getSetting(db, 'supermarket_name', 'SmartMart Supermarket');
    const pdfBuf = await generateIdCardPdfBuffer(staff, supermarketName);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="ID_Card_${staff.emp_id}.pdf"`
    );
    res.send(pdfBuf);
  } catch (err) {
    res.status(500).send(err.message);
  }
});

// ================= ATTENDANCE HISTORY, MANUAL ENTRY & LEAVES =================
router.get('/attendance/logs', requireOwner, (req, res) => {
  const db = getDb();
  const today = getLocalDate();
  const startDate = req.query.startDate || today;
  const endDate = req.query.endDate || today;
  const staffId = req.query.staffId ? Number(req.query.staffId) : null;

  let sql = `
    SELECT l.*, s.full_name, s.designation
    FROM attendance_logs l
    JOIN staff s ON s.id = l.staff_id
    WHERE l.scan_date >= ? AND l.scan_date <= ?
  `;
  const params = [startDate, endDate];
  if (staffId) {
    sql += ' AND l.staff_id = ?';
    params.push(staffId);
  }
  sql += ' ORDER BY l.scan_datetime DESC, l.id DESC LIMIT 500';
  const logs = db.prepare(sql).all(...params);
  res.json({ logs });
});

router.get('/attendance/daily', requireOwner, (req, res) => {
  const db = getDb();
  const today = getLocalDate();
  const startDate = req.query.startDate || today;
  const endDate = req.query.endDate || today;
  const staffId = req.query.staffId ? Number(req.query.staffId) : null;

  let sql = `
    SELECT d.*, s.full_name, s.designation, s.duty_start, s.duty_end
    FROM daily_attendance d
    JOIN staff s ON s.id = d.staff_id
    WHERE d.work_date >= ? AND d.work_date <= ?
  `;
  const params = [startDate, endDate];
  if (staffId) {
    sql += ' AND d.staff_id = ?';
    params.push(staffId);
  }
  sql += ' ORDER BY d.work_date DESC, d.emp_id ASC LIMIT 500';
  const rows = db.prepare(sql).all(...params);
  res.json({ records: rows });
});

router.post('/attendance/manual', requireOwner, (req, res) => {
  try {
    const summary = addManualAttendance(req.body || {});
    res.json({ ok: true, summary });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/attendance/logs/:id', requireOwner, (req, res) => {
  try {
    deleteAttendanceLog(Number(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/leaves', requireOwner, (req, res) => {
  const db = getDb();
  const month = Number(req.query.month || Number(getLocalDate().split('-')[1]));
  const year = Number(req.query.year || Number(getLocalDate().split('-')[0]));
  const { start, end } = getMonthDateRange(year, month);
  const rows = db
    .prepare(
      `SELECT l.*, s.emp_id, s.full_name, s.designation
       FROM approved_leaves l
       JOIN staff s ON s.id = l.staff_id
       WHERE l.leave_date >= ? AND l.leave_date <= ?
       ORDER BY l.leave_date DESC`
    )
    .all(start, end);
  res.json({ leaves: rows });
});

router.post('/leaves', requireOwner, (req, res) => {
  try {
    const db = getDb();
    const { staffId, leaveDate, leaveType = 'PAID', reason = '' } = req.body || {};
    if (!staffId || !leaveDate) {
      return res.status(400).json({ error: 'Staff and leave date are required.' });
    }
    db.prepare(
      `INSERT INTO approved_leaves (staff_id, leave_date, leave_type, reason, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(staff_id, leave_date) DO UPDATE SET
         leave_type = excluded.leave_type,
         reason = excluded.reason`
    ).run(Number(staffId), leaveDate, String(leaveType), String(reason), getLocalDateTime());
    return res.json({ ok: true });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

router.delete('/leaves/:id', requireOwner, (req, res) => {
  const db = getDb();
  db.prepare('DELETE FROM approved_leaves WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ================= SALARY & PAYROLL =================
router.get('/salary', requireOwner, (req, res) => {
  const today = getLocalDate();
  const month = Number(req.query.month || Number(today.split('-')[1]));
  const year = Number(req.query.year || Number(today.split('-')[0]));
  const data = calculateMonthlyPayroll(month, year);
  res.json(data);
});

router.post('/salary/save', requireOwner, (req, res) => {
  try {
    const { month, year, adjustments = [], finalize = false } = req.body || {};
    const data = saveMonthlyPayroll(Number(month), Number(year), adjustments, Boolean(finalize));
    res.json({ ok: true, ...data });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/salary/:staffId/payslip.pdf', requireOwner, async (req, res) => {
  try {
    const today = getLocalDate();
    const month = Number(req.query.month || Number(today.split('-')[1]));
    const year = Number(req.query.year || Number(today.split('-')[0]));
    const staffId = Number(req.params.staffId);
    const payroll = calculateMonthlyPayroll(month, year);
    const item = payroll.items.find((i) => i.staff_id === staffId);
    if (!item) return res.status(404).send('Staff payroll record not found.');

    const db = getDb();
    const supermarketName = getSetting(db, 'supermarket_name', 'SmartMart Supermarket');
    const pdfBuf = await generatePayslipPdfBuffer(item, supermarketName);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Payslip_${item.emp_id}_${year}_${String(month).padStart(2, '0')}.pdf"`
    );
    res.send(pdfBuf);
  } catch (err) {
    res.status(500).send(err.message);
  }
});

// ================= REPORTS (EXCEL + PDF + PREVIEW) =================
router.get('/reports/preview', requireOwner, (req, res) => {
  try {
    const dataset = getReportDataset(req.query.type || 'daily', req.query);
    res.json(dataset);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get('/reports/export', requireOwner, async (req, res) => {
  try {
    const type = String(req.query.type || 'daily');
    const format = String(req.query.format || 'xlsx').toLowerCase();
    const stamp = getLocalDate();

    if (format === 'pdf') {
      const buf = await generateReportPdf(type, req.query);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="report_${type}_${stamp}.pdf"`
      );
      return res.send(buf);
    }

    const buf = await generateReportExcel(type, req.query);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="report_${type}_${stamp}.xlsx"`
    );
    return res.send(buf);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

// ================= SETTINGS & BACKUPS =================
router.get('/settings', requireOwner, (_req, res) => {
  const db = getDb();
  res.json({ settings: getAllSettings(db) });
});

router.put('/settings', requireOwner, (req, res) => {
  const db = getDb();
  const allowed = [
    'supermarket_name',
    'supermarket_subtitle',
    'grace_period_minutes',
    'min_scan_interval_seconds',
    'early_leave_grace_minutes',
    'overtime_enabled',
    'overtime_grace_minutes',
    'overtime_rate_multiplier',
    'late_deduction_enabled',
    'lates_per_deduction',
    'late_deduction_days',
    'working_days_basis',
    'weekly_off_day',
    'backup_dir',
    'backup_hour',
    'backup_retention_days',
    'scanner_pin',
  ];
  const updates = {};
  for (const k of allowed) {
    if (req.body && req.body[k] !== undefined) {
      updates[k] = req.body[k];
    }
  }
  const settings = setSettings(db, updates);
  res.json({ ok: true, settings });
});

router.get('/backups', requireOwner, (_req, res) => {
  res.json(listBackups());
});

router.post('/backups/run', requireOwner, async (_req, res) => {
  try {
    const info = await performBackup('MANUAL');
    res.json({ ok: true, backup: info });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/backups/download/:id', requireOwner, (req, res) => {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM backup_logs WHERE id = ?')
    .get(Number(req.params.id));
  if (!row || !fs.existsSync(row.filepath)) {
    return res.status(404).send('Backup file not found.');
  }
  return res.download(row.filepath, row.filename);
});

module.exports = router;
