const PDFDocument = require('pdfkit');
const { getDb, getAllSettings, getLocalDate, getLocalDateTime, timeStrToMinutes } = require('./db');

function getDaysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function getMonthDateRange(year, month) {
  const days = getDaysInMonth(year, month);
  const start = `${year}-${pad2(month)}-01`;
  const end = `${year}-${pad2(month)}-${pad2(days)}`;
  return { start, end, days };
}

/**
 * Count scheduled working days in a month (or up to today if current month),
 * respecting weekly_off_day and staff joining_date.
 */
function calculateExpectedWorkingDays({ year, month, joiningDate, settings, upToToday = true }) {
  const { days } = getMonthDateRange(year, month);
  const todayStr = getLocalDate();
  const [tYear, tMonth, tDay] = todayStr.split('-').map(Number);

  let maxDay = days;
  if (upToToday && year === tYear && month === tMonth) {
    maxDay = tDay;
  } else if (upToToday && (year > tYear || (year === tYear && month > tMonth))) {
    maxDay = 0;
  }

  const weeklyOff = settings.weekly_off_day ?? 'none';
  let fullMonthScheduled = 0;
  let elapsedScheduled = 0;

  for (let d = 1; d <= days; d++) {
    const dateStr = `${year}-${pad2(month)}-${pad2(d)}`;
    const dt = new Date(year, month - 1, d);
    const dow = String(dt.getDay());
    if (weeklyOff !== 'none' && dow === String(weeklyOff)) {
      continue;
    }
    fullMonthScheduled += 1;
    if (d <= maxDay && (!joiningDate || dateStr >= joiningDate)) {
      elapsedScheduled += 1;
    }
  }

  const basis = settings.working_days_basis || 'calendar';
  let salaryDivisorDays = fullMonthScheduled || days;
  if (basis === 'fixed_26') salaryDivisorDays = 26;
  else if (basis === 'fixed_30') salaryDivisorDays = 30;

  return {
    calendarDays: days,
    fullMonthScheduled,
    elapsedScheduled,
    salaryDivisorDays,
  };
}

function round2(n) {
  return Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
}

/**
 * Compute live payroll data for a given month/year (merging saved bonus/other_deductions/status).
 */
function calculateMonthlyPayroll(month, year, { upToToday = true } = {}) {
  const db = getDb();
  const settings = getAllSettings(db);
  const { start, end } = getMonthDateRange(year, month);

  const staffList = db
    .prepare('SELECT * FROM staff WHERE is_active = 1 ORDER BY emp_id ASC')
    .all();

  const dailyRows = db
    .prepare(
      `SELECT * FROM daily_attendance
       WHERE work_date >= ? AND work_date <= ?`
    )
    .all(start, end);

  const leaveRows = db
    .prepare(
      `SELECT * FROM approved_leaves
       WHERE leave_date >= ? AND leave_date <= ?`
    )
    .all(start, end);

  const savedRows = db
    .prepare('SELECT * FROM salary_records WHERE month = ? AND year = ?')
    .all(month, year);

  const savedByStaff = new Map(savedRows.map((r) => [r.staff_id, r]));
  const dailyByStaff = new Map();
  for (const row of dailyRows) {
    if (!dailyByStaff.has(row.staff_id)) dailyByStaff.set(row.staff_id, []);
    dailyByStaff.get(row.staff_id).push(row);
  }
  const leavesByStaff = new Map();
  for (const row of leaveRows) {
    if (!leavesByStaff.has(row.staff_id)) leavesByStaff.set(row.staff_id, new Set());
    leavesByStaff.get(row.staff_id).add(row.leave_date);
  }

  const lateDedEnabled = settings.late_deduction_enabled !== '0';
  const latesPerDed = Math.max(1, Number(settings.lates_per_deduction || 3));
  const lateDedDays = Math.max(0, Number(settings.late_deduction_days || 0.5));
  const otEnabled = settings.overtime_enabled !== '0';
  const otMultiplier = Math.max(0, Number(settings.overtime_rate_multiplier || 1.5));

  const items = staffList.map((st) => {
    const dayStats = calculateExpectedWorkingDays({
      year,
      month,
      joiningDate: st.joining_date,
      settings,
      upToToday,
    });

    const attList = dailyByStaff.get(st.id) || [];
    const presentSet = new Set(attList.map((a) => a.work_date));
    const leaveSet = leavesByStaff.get(st.id) || new Set();

    // Count approved leaves on elapsed days that aren't already marked present
    let leaveDays = 0;
    for (const ld of leaveSet) {
      if (!presentSet.has(ld)) leaveDays += 1;
    }

    const presentDays = attList.length;
    const absentDays = Math.max(0, dayStats.elapsedScheduled - presentDays - leaveDays);

    let lateCount = 0;
    let totalLateMinutes = 0;
    let totalWorkMinutes = 0;
    let overtimeMinutes = 0;

    for (const a of attList) {
      if (a.punctuality_status === 'LATE') lateCount += 1;
      totalLateMinutes += Number(a.late_minutes || 0);
      totalWorkMinutes += Number(a.total_work_minutes || 0);
      overtimeMinutes += Number(a.overtime_minutes || 0);
    }

    const baseSalary = round2(st.monthly_salary);
    const effectivePerDay =
      Number(st.per_day_salary) > 0
        ? round2(st.per_day_salary)
        : round2(baseSalary / Math.max(1, dayStats.salaryDivisorDays));

    let shiftMins = timeStrToMinutes(st.duty_end) - timeStrToMinutes(st.duty_start);
    if (shiftMins <= 0) shiftMins += 24 * 60;
    const shiftHours = Math.max(1, shiftMins / 60);
    const hourlyRate = effectivePerDay / shiftHours;

    const absentDeduction = round2(absentDays * effectivePerDay);
    const latePenaltyBlocks = lateDedEnabled ? Math.floor(lateCount / latesPerDed) : 0;
    const lateDeduction = round2(latePenaltyBlocks * lateDedDays * effectivePerDay);
    const overtimePay = otEnabled
      ? round2((overtimeMinutes / 60) * hourlyRate * otMultiplier)
      : 0;

    const saved = savedByStaff.get(st.id);
    const bonus = saved ? round2(saved.bonus) : 0;
    const otherDeductions = saved ? round2(saved.other_deductions) : 0;
    const notes = saved ? saved.notes : '';
    const status = saved ? saved.status : 'DRAFT';

    const netSalary = Math.max(
      0,
      round2(baseSalary - absentDeduction - lateDeduction - otherDeductions + overtimePay + bonus)
    );

    return {
      staff_id: st.id,
      emp_id: st.emp_id,
      full_name: st.full_name,
      designation: st.designation,
      mobile: st.mobile,
      duty_start: st.duty_start,
      duty_end: st.duty_end,
      month,
      year,
      total_working_days: dayStats.elapsedScheduled,
      full_month_days: dayStats.fullMonthScheduled,
      present_days: presentDays,
      leave_days: leaveDays,
      absent_days: absentDays,
      late_count: lateCount,
      total_late_minutes: totalLateMinutes,
      total_work_minutes: totalWorkMinutes,
      overtime_minutes: overtimeMinutes,
      base_salary: baseSalary,
      per_day_salary: effectivePerDay,
      absent_deduction: absentDeduction,
      late_deduction: lateDeduction,
      overtime_pay: overtimePay,
      bonus,
      other_deductions: otherDeductions,
      net_salary: netSalary,
      status,
      notes,
    };
  });

  return {
    month,
    year,
    rules: {
      late_deduction_enabled: lateDedEnabled,
      lates_per_deduction: latesPerDed,
      late_deduction_days: lateDedDays,
      overtime_enabled: otEnabled,
      overtime_rate_multiplier: otMultiplier,
      working_days_basis: settings.working_days_basis || 'calendar',
    },
    items,
  };
}

/**
 * Persist calculated payroll + manual adjustments (bonus / other_deductions / status) into salary_records.
 */
function saveMonthlyPayroll(month, year, adjustments = [], finalize = false) {
  const db = getDb();
  const calculated = calculateMonthlyPayroll(month, year);
  const adjMap = new Map(adjustments.map((a) => [Number(a.staff_id), a]));
  const now = getLocalDateTime();

  const stmt = db.prepare(
    `INSERT INTO salary_records (
       staff_id, emp_id, month, year,
       total_working_days, present_days, leave_days, absent_days,
       late_count, total_late_minutes, total_work_minutes, overtime_minutes,
       base_salary, per_day_salary, absent_deduction, late_deduction,
       overtime_pay, bonus, other_deductions, net_salary,
       status, notes, generated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(staff_id, month, year) DO UPDATE SET
       total_working_days = excluded.total_working_days,
       present_days = excluded.present_days,
       leave_days = excluded.leave_days,
       absent_days = excluded.absent_days,
       late_count = excluded.late_count,
       total_late_minutes = excluded.total_late_minutes,
       total_work_minutes = excluded.total_work_minutes,
       overtime_minutes = excluded.overtime_minutes,
       base_salary = excluded.base_salary,
       per_day_salary = excluded.per_day_salary,
       absent_deduction = excluded.absent_deduction,
       late_deduction = excluded.late_deduction,
       overtime_pay = excluded.overtime_pay,
       bonus = excluded.bonus,
       other_deductions = excluded.other_deductions,
       net_salary = excluded.net_salary,
       status = excluded.status,
       notes = excluded.notes,
       generated_at = excluded.generated_at`
  );

  for (const row of calculated.items) {
    const adj = adjMap.get(row.staff_id);
    const bonus = adj && adj.bonus !== undefined ? round2(adj.bonus) : row.bonus;
    const otherDed =
      adj && adj.other_deductions !== undefined
        ? round2(adj.other_deductions)
        : row.other_deductions;
    const notes = adj && adj.notes !== undefined ? String(adj.notes) : row.notes;
    const status = finalize ? 'FINALIZED' : adj?.status || row.status || 'SAVED';
    const netSalary = Math.max(
      0,
      round2(
        row.base_salary -
          row.absent_deduction -
          row.late_deduction -
          otherDed +
          row.overtime_pay +
          bonus
      )
    );

    stmt.run(
      row.staff_id,
      row.emp_id,
      month,
      year,
      row.total_working_days,
      row.present_days,
      row.leave_days,
      row.absent_days,
      row.late_count,
      row.total_late_minutes,
      row.total_work_minutes,
      row.overtime_minutes,
      row.base_salary,
      row.per_day_salary,
      row.absent_deduction,
      row.late_deduction,
      row.overtime_pay,
      bonus,
      otherDed,
      netSalary,
      status,
      notes,
      now
    );
  }

  return calculateMonthlyPayroll(month, year);
}

/**
 * Generate Individual Staff Salary Statement (Payslip) PDF buffer.
 */
function generatePayslipPdfBuffer(item, supermarketName = 'SmartMart Supermarket') {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 45 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const monthName = new Date(item.year, item.month - 1, 1).toLocaleString('en-US', {
      month: 'long',
    });

    // Header banner
    doc.rect(45, 45, 505, 70).fill('#1d4ed8');
    doc
      .fillColor('#ffffff')
      .font('Helvetica-Bold')
      .fontSize(18)
      .text(supermarketName, 60, 58);
    doc
      .fillColor('#dbeafe')
      .font('Helvetica')
      .fontSize(11)
      .text(`SALARY STATEMENT / PAYSLIP — ${monthName.toUpperCase()} ${item.year}`, 60, 84);

    // Employee info box
    doc.rect(45, 130, 505, 84).lineWidth(1).stroke('#cbd5e1');
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(11);
    doc.text(`Employee Name: ${item.full_name}`, 60, 144);
    doc.text(`Employee ID: ${item.emp_id}`, 330, 144);
    doc.font('Helvetica').fontSize(10).fillColor('#334155');
    doc.text(`Designation: ${item.designation}`, 60, 165);
    doc.text(`Duty Timing: ${item.duty_start} - ${item.duty_end}`, 330, 165);
    doc.text(`Mobile: ${item.mobile}`, 60, 185);
    doc.text(`Payroll Status: ${item.status}`, 330, 185);

    // Attendance Summary Box
    doc.rect(45, 228, 505, 68).fill('#eff6ff');
    doc.fillColor('#1e3a8a').font('Helvetica-Bold').fontSize(10).text('ATTENDANCE SUMMARY', 60, 238);
    doc.fillColor('#0f172a').font('Helvetica').fontSize(9.5);
    doc.text(`Working Days: ${item.total_working_days}`, 60, 258);
    doc.text(`Present Days: ${item.present_days}`, 180, 258);
    doc.text(`Approved Leave: ${item.leave_days}`, 300, 258);
    doc.text(`Absent Days: ${item.absent_days}`, 430, 258);
    doc.text(`Late Arrivals: ${item.late_count} (${item.total_late_minutes} min)`, 60, 276);
    doc.text(
      `Worked Hours: ${(item.total_work_minutes / 60).toFixed(1)} hrs`,
      240,
      276
    );
    doc.text(`Overtime: ${(item.overtime_minutes / 60).toFixed(1)} hrs`, 430, 276);

    // Earnings & Deductions Table
    let y = 315;
    doc.rect(45, y, 505, 26).fill('#1e40af');
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(10);
    doc.text('DESCRIPTION', 60, y + 8);
    doc.text('AMOUNT (INR)', 430, y + 8, { width: 105, align: 'right' });

    const rows = [
      ['Monthly Base Salary', `Rs. ${item.base_salary.toFixed(2)}`],
      ['Per Day Salary Rate', `Rs. ${item.per_day_salary.toFixed(2)}`],
      ['Overtime Pay (+)', `+ Rs. ${item.overtime_pay.toFixed(2)}`],
      ['Bonus / Incentive (+)', `+ Rs. ${item.bonus.toFixed(2)}`],
      [`Absent Deduction (${item.absent_days} days) (-)`, `- Rs. ${item.absent_deduction.toFixed(2)}`],
      [`Late Arrival Deduction (${item.late_count} lates) (-)`, `- Rs. ${item.late_deduction.toFixed(2)}`],
      ['Advance / Other Deductions (-)', `- Rs. ${item.other_deductions.toFixed(2)}`],
    ];

    y += 26;
    rows.forEach(([label, val], idx) => {
      doc.rect(45, y, 505, 26).fill(idx % 2 === 0 ? '#ffffff' : '#f8fafc');
      doc.rect(45, y, 505, 26).lineWidth(0.5).stroke('#e2e8f0');
      doc.fillColor('#0f172a').font('Helvetica').fontSize(10).text(label, 60, y + 8);
      doc.font('Helvetica-Bold').text(val, 410, y + 8, { width: 125, align: 'right' });
      y += 26;
    });

    // Net Salary Row
    doc.rect(45, y + 6, 505, 34).fill('#dbeafe');
    doc.rect(45, y + 6, 505, 34).lineWidth(1.5).stroke('#1d4ed8');
    doc
      .fillColor('#1e3a8a')
      .font('Helvetica-Bold')
      .fontSize(13)
      .text('NET PAYABLE SALARY', 60, y + 17);
    doc
      .fillColor('#1d4ed8')
      .font('Helvetica-Bold')
      .fontSize(14)
      .text(`Rs. ${item.net_salary.toFixed(2)}`, 390, y + 16, { width: 145, align: 'right' });

    if (item.notes) {
      doc
        .fillColor('#475569')
        .font('Helvetica')
        .fontSize(9.5)
        .text(`Notes: ${item.notes}`, 45, y + 55);
    }

    doc
      .fillColor('#64748b')
      .font('Helvetica')
      .fontSize(8.5)
      .text(`Generated on ${getLocalDateTime()} | Authorized Supermarket Payroll System`, 45, 760, {
        width: 505,
        align: 'center',
      });

    doc.end();
  });
}

module.exports = {
  calculateMonthlyPayroll,
  saveMonthlyPayroll,
  generatePayslipPdfBuffer,
  getMonthDateRange,
};
