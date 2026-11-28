const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const {
  getDb,
  getSetting,
  getLocalDate,
  getLocalDateTime,
  formatMinutesAsHM,
  timeStrToMinutes,
} = require('./db');
const { calculateMonthlyPayroll, getMonthDateRange } = require('./payroll');

function addDays(dateStr, delta) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + delta);
  const pad = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

function enumerateDates(startDate, endDate) {
  const dates = [];
  let cur = startDate;
  let guard = 0;
  while (cur <= endDate && guard < 370) {
    dates.push(cur);
    cur = addDays(cur, 1);
    guard += 1;
  }
  return dates;
}

function getReportDataset(type, params = {}) {
  const db = getDb();
  const today = getLocalDate();
  const date = params.date || today;
  const endDate = params.endDate || today;
  const startDate = params.startDate || addDays(endDate, -6);
  const month = Number(params.month || Number(today.split('-')[1]));
  const year = Number(params.year || Number(today.split('-')[0]));

  if (type === 'daily') {
    const staffList = db
      .prepare('SELECT * FROM staff WHERE is_active = 1 ORDER BY emp_id ASC')
      .all();
    const dailyRows = db
      .prepare('SELECT * FROM daily_attendance WHERE work_date = ?')
      .all(date);
    const leaves = db
      .prepare('SELECT staff_id, leave_type FROM approved_leaves WHERE leave_date = ?')
      .all(date);
    const dailyMap = new Map(dailyRows.map((r) => [r.staff_id, r]));
    const leaveMap = new Map(leaves.map((l) => [l.staff_id, l.leave_type]));

    const rows = staffList.map((st) => {
      const d = dailyMap.get(st.id);
      const leave = leaveMap.get(st.id);
      if (d) {
        return [
          st.emp_id,
          st.full_name,
          st.designation,
          `${st.duty_start}-${st.duty_end}`,
          d.first_in || '-',
          d.last_out || (d.currently_in ? 'Working' : '-'),
          formatMinutesAsHM(d.total_work_minutes),
          d.punctuality_status,
          d.late_minutes > 0 ? `${d.late_minutes}m` : '0m',
        ];
      }
      return [
        st.emp_id,
        st.full_name,
        st.designation,
        `${st.duty_start}-${st.duty_end}`,
        '-',
        '-',
        '0h 00m',
        leave ? `LEAVE (${leave})` : 'ABSENT',
        '-',
      ];
    });

    return {
      title: `Daily Attendance Report (${date})`,
      columns: [
        'Emp ID',
        'Staff Name',
        'Designation',
        'Duty Shift',
        'First IN',
        'Last OUT',
        'Worked Hours',
        'Status',
        'Late By',
      ],
      rows,
    };
  }

  if (type === 'weekly') {
    const records = db
      .prepare(
        `SELECT da.*, s.full_name, s.designation
         FROM daily_attendance da
         JOIN staff s ON s.id = da.staff_id
         WHERE da.work_date >= ? AND da.work_date <= ?
         ORDER BY da.work_date DESC, da.emp_id ASC`
      )
      .all(startDate, endDate);

    return {
      title: `Weekly Attendance Report (${startDate} to ${endDate})`,
      columns: [
        'Date',
        'Emp ID',
        'Staff Name',
        'Designation',
        'First IN',
        'Last OUT',
        'Worked Hours',
        'Status',
        'Late Min',
      ],
      rows: records.map((r) => [
        r.work_date,
        r.emp_id,
        r.full_name,
        r.designation,
        r.first_in || '-',
        r.last_out || (r.currently_in ? 'Working' : '-'),
        formatMinutesAsHM(r.total_work_minutes),
        r.punctuality_status,
        String(r.late_minutes || 0),
      ]),
    };
  }

  if (type === 'monthly') {
    const payroll = calculateMonthlyPayroll(month, year);
    const monthLabel = new Date(year, month - 1, 1).toLocaleString('en-US', { month: 'long' });
    return {
      title: `Monthly Attendance Report (${monthLabel} ${year})`,
      columns: [
        'Emp ID',
        'Staff Name',
        'Designation',
        'Working Days',
        'Present',
        'Approved Leave',
        'Absent',
        'Late Days',
        'Total Hours',
      ],
      rows: payroll.items.map((it) => [
        it.emp_id,
        it.full_name,
        it.designation,
        String(it.total_working_days),
        String(it.present_days),
        String(it.leave_days),
        String(it.absent_days),
        String(it.late_count),
        (it.total_work_minutes / 60).toFixed(1),
      ]),
    };
  }

  if (type === 'late') {
    const records = db
      .prepare(
        `SELECT da.*, s.full_name, s.designation, s.duty_start
         FROM daily_attendance da
         JOIN staff s ON s.id = da.staff_id
         WHERE da.work_date >= ? AND da.work_date <= ? AND da.punctuality_status = 'LATE'
         ORDER BY da.work_date DESC, da.late_minutes DESC`
      )
      .all(startDate, endDate);

    return {
      title: `Late Arrival Report (${startDate} to ${endDate})`,
      columns: [
        'Date',
        'Emp ID',
        'Staff Name',
        'Designation',
        'Duty Start',
        'Actual IN',
        'Late Minutes',
      ],
      rows: records.map((r) => [
        r.work_date,
        r.emp_id,
        r.full_name,
        r.designation,
        r.duty_start,
        r.first_in || '-',
        `${r.late_minutes} min`,
      ]),
    };
  }

  if (type === 'absent') {
    const activeStaff = db
      .prepare('SELECT * FROM staff WHERE is_active = 1 ORDER BY emp_id ASC')
      .all();
    const dates = enumerateDates(startDate, endDate);
    const presentRows = db
      .prepare(
        `SELECT staff_id, work_date FROM daily_attendance
         WHERE work_date >= ? AND work_date <= ?`
      )
      .all(startDate, endDate);
    const leaveRows = db
      .prepare(
        `SELECT staff_id, leave_date FROM approved_leaves
         WHERE leave_date >= ? AND leave_date <= ?`
      )
      .all(startDate, endDate);

    const presentSet = new Set(presentRows.map((p) => `${p.staff_id}|${p.work_date}`));
    const leaveSet = new Set(leaveRows.map((l) => `${l.staff_id}|${l.leave_date}`));
    const rows = [];

    for (const dt of dates) {
      if (dt > today) continue;
      for (const st of activeStaff) {
        if (st.joining_date && dt < st.joining_date) continue;
        const key = `${st.id}|${dt}`;
        if (!presentSet.has(key) && !leaveSet.has(key)) {
          rows.push([dt, st.emp_id, st.full_name, st.designation, st.mobile, 'ABSENT']);
        }
      }
    }

    return {
      title: `Absent Staff Report (${startDate} to ${endDate})`,
      columns: ['Date', 'Emp ID', 'Staff Name', 'Designation', 'Mobile', 'Status'],
      rows,
    };
  }

  if (type === 'working_hours') {
    const activeStaff = db
      .prepare('SELECT * FROM staff WHERE is_active = 1 ORDER BY emp_id ASC')
      .all();
    const aggRows = db
      .prepare(
        `SELECT staff_id, COUNT(*) AS days_worked,
                SUM(total_work_minutes) AS sum_work,
                SUM(overtime_minutes) AS sum_ot,
                SUM(early_leave_minutes) AS sum_early
         FROM daily_attendance
         WHERE work_date >= ? AND work_date <= ?
         GROUP BY staff_id`
      )
      .all(startDate, endDate);
    const aggMap = new Map(aggRows.map((r) => [r.staff_id, r]));

    const rows = activeStaff.map((st) => {
      const a = aggMap.get(st.id);
      let shiftMins = timeStrToMinutes(st.duty_end) - timeStrToMinutes(st.duty_start);
      if (shiftMins <= 0) shiftMins += 24 * 60;
      const daysWorked = a ? a.days_worked : 0;
      const expectedHours = ((daysWorked * shiftMins) / 60).toFixed(1);
      const actualHours = a ? (a.sum_work / 60).toFixed(1) : '0.0';
      const otHours = a ? (a.sum_ot / 60).toFixed(1) : '0.0';
      const earlyMins = a ? a.sum_early : 0;
      return [
        st.emp_id,
        st.full_name,
        st.designation,
        String(daysWorked),
        `${expectedHours}h`,
        `${actualHours}h`,
        `${otHours}h`,
        `${earlyMins}m`,
      ];
    });

    return {
      title: `Working Hours Report (${startDate} to ${endDate})`,
      columns: [
        'Emp ID',
        'Staff Name',
        'Designation',
        'Days Worked',
        'Scheduled Hrs',
        'Actual Hrs',
        'Overtime Hrs',
        'Early Leave Min',
      ],
      rows,
    };
  }

  if (type === 'salary') {
    const payroll = calculateMonthlyPayroll(month, year);
    const monthLabel = new Date(year, month - 1, 1).toLocaleString('en-US', { month: 'long' });
    return {
      title: `Monthly Salary Report (${monthLabel} ${year})`,
      columns: [
        'Emp ID',
        'Staff Name',
        'Present/Work',
        'Absent',
        'Late',
        'Base Salary',
        'OT + Bonus',
        'Deductions',
        'Net Salary',
      ],
      rows: payroll.items.map((it) => [
        it.emp_id,
        it.full_name,
        `${it.present_days}/${it.total_working_days}`,
        String(it.absent_days),
        String(it.late_count),
        it.base_salary.toFixed(2),
        (it.overtime_pay + it.bonus).toFixed(2),
        (it.absent_deduction + it.late_deduction + it.other_deductions).toFixed(2),
        it.net_salary.toFixed(2),
      ]),
    };
  }

  throw new Error(`Unsupported report type: ${type}`);
}

async function generateReportExcel(type, params) {
  const db = getDb();
  const supermarketName = getSetting(db, 'supermarket_name', 'SmartMart Supermarket');
  const dataset = getReportDataset(type, params);

  const wb = new ExcelJS.Workbook();
  wb.creator = supermarketName;
  const ws = wb.addWorksheet('Report');

  ws.mergeCells(1, 1, 1, dataset.columns.length);
  const titleCell = ws.getCell(1, 1);
  titleCell.value = `${supermarketName} — ${dataset.title}`;
  titleCell.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D4ED8' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(1).height = 28;

  ws.mergeCells(2, 1, 2, dataset.columns.length);
  const subCell = ws.getCell(2, 1);
  subCell.value = `Generated on: ${getLocalDateTime()} | Total Records: ${dataset.rows.length}`;
  subCell.font = { size: 10, italic: true, color: { argb: 'FF334155' } };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } };
  ws.getRow(2).height = 20;

  const headerRow = ws.addRow(dataset.columns);
  headerRow.height = 22;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10.5 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E40AF' } };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };
  });

  dataset.rows.forEach((rowVals, idx) => {
    const r = ws.addRow(rowVals);
    r.eachCell((cell) => {
      cell.font = { size: 10, color: { argb: 'FF0F172A' } };
      if (idx % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      }
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
    });
  });

  dataset.columns.forEach((col, i) => {
    let maxLen = String(col).length;
    for (const row of dataset.rows) {
      maxLen = Math.max(maxLen, String(row[i] ?? '').length);
    }
    ws.getColumn(i + 1).width = Math.min(36, Math.max(12, maxLen + 4));
  });

  const buffer = await wb.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

function generateReportPdf(type, params) {
  const db = getDb();
  const supermarketName = getSetting(db, 'supermarket_name', 'SmartMart Supermarket');
  const dataset = getReportDataset(type, params);

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: 32,
    });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageW = doc.page.width - 64;

    const drawHeader = () => {
      doc.rect(32, 28, pageW, 46).fill('#1d4ed8');
      doc
        .fillColor('#ffffff')
        .font('Helvetica-Bold')
        .fontSize(14)
        .text(`${supermarketName} — ${dataset.title}`, 44, 38, { width: pageW - 24 });
      doc
        .fillColor('#dbeafe')
        .font('Helvetica')
        .fontSize(9)
        .text(`Generated: ${getLocalDateTime()} | Records: ${dataset.rows.length}`, 44, 57);
    };

    const colCount = dataset.columns.length;
    const colW = pageW / colCount;

    const drawTableHeader = (yPos) => {
      doc.rect(32, yPos, pageW, 22).fill('#1e40af');
      doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8.5);
      dataset.columns.forEach((c, idx) => {
        doc.text(String(c), 36 + idx * colW, yPos + 6, {
          width: colW - 8,
          ellipsis: true,
        });
      });
      return yPos + 22;
    };

    drawHeader();
    let y = drawTableHeader(84);

    if (dataset.rows.length === 0) {
      doc
        .fillColor('#64748b')
        .font('Helvetica')
        .fontSize(10.5)
        .text('No records found for the selected filter.', 32, y + 20, {
          width: pageW,
          align: 'center',
        });
    } else {
      dataset.rows.forEach((row, idx) => {
        if (y > doc.page.height - 54) {
          doc.addPage();
          drawHeader();
          y = drawTableHeader(84);
        }
        doc.rect(32, y, pageW, 20).fill(idx % 2 === 0 ? '#ffffff' : '#f8fafc');
        doc.rect(32, y, pageW, 20).lineWidth(0.4).stroke('#e2e8f0');
        doc.fillColor('#0f172a').font('Helvetica').fontSize(8.3);
        row.forEach((val, colIdx) => {
          doc.text(String(val ?? ''), 36 + colIdx * colW, y + 5, {
            width: colW - 8,
            ellipsis: true,
          });
        });
        y += 20;
      });
    }

    doc.end();
  });
}

module.exports = {
  getReportDataset,
  generateReportExcel,
  generateReportPdf,
};
