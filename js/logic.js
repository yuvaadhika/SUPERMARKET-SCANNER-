window.SmartLogic = (function () {
  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function getLocalDate(d = new Date()) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function getLocalTime(d = new Date()) {
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }

  function getLocalDateTime(d = new Date()) {
    return `${getLocalDate(d)} ${getLocalTime(d)}`;
  }

  function daysAgoStr(days) {
    const d = new Date();
    d.setDate(d.getDate() - days);
    return getLocalDate(d);
  }

  function addDays(dateStr, delta) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d + delta);
    return getLocalDate(dt);
  }

  function enumerateDates(startDate, endDate) {
    const out = [];
    let cur = startDate;
    let guard = 0;
    while (cur <= endDate && guard < 400) {
      out.push(cur);
      cur = addDays(cur, 1);
      guard += 1;
    }
    return out;
  }

  function timeStrToMinutes(hhmm) {
    if (!hhmm) return 0;
    const parts = String(hhmm).trim().split(':');
    return Number(parts[0] || 0) * 60 + Number(parts[1] || 0) + Number(parts[2] || 0) / 60;
  }

  function formatMins(mins) {
    const m = Math.max(0, Math.round(Number(mins || 0)));
    return `${Math.floor(m / 60)}h ${pad2(m % 60)}m`;
  }

  function diffSeconds(dtA, dtB) {
    const a = new Date(dtA.replace(' ', 'T'));
    const b = new Date(dtB.replace(' ', 'T'));
    return (b.getTime() - a.getTime()) / 1000;
  }

  function recomputeDailySummary(staff, workDate) {
    const state = window.SmartStorage.getState();
    const settings = state.settings;
    const logs = state.attendance_logs
      .filter((l) => l.staff_id === staff.id && l.scan_date === workDate)
      .sort((a, b) => (a.scan_datetime === b.scan_datetime ? a.id - b.id : a.scan_datetime.localeCompare(b.scan_datetime)));

    const existingIdx = state.daily_attendance.findIndex(
      (d) => d.staff_id === staff.id && d.work_date === workDate
    );

    if (logs.length === 0) {
      if (existingIdx !== -1) state.daily_attendance.splice(existingIdx, 1);
      return null;
    }

    const graceMins = Number(settings.grace_period_minutes ?? 10);
    const earlyGraceMins = Number(settings.early_leave_grace_minutes ?? 10);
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
          const sessMins = Math.round(Math.max(0, diffSeconds(openInDt, log.scan_datetime)) / 60);
          totalWorkMinutes += sessMins;
          log.session_minutes = sessMins;
          openInDt = null;
        }
        currentlyIn = 0;
      }
    }

    let lateMinutes = 0;
    let punctualityStatus = 'ON TIME';
    if (firstIn) {
      const diff = timeStrToMinutes(firstIn) - timeStrToMinutes(staff.duty_start);
      if (diff > graceMins) {
        punctualityStatus = 'LATE';
        lateMinutes = Math.max(1, Math.round(diff));
      }
    }

    let earlyLeaveMinutes = 0;
    let overtimeMinutes = 0;
    let scheduledMins = timeStrToMinutes(staff.duty_end) - timeStrToMinutes(staff.duty_start);
    if (scheduledMins <= 0) scheduledMins += 24 * 60;

    if (lastOut && currentlyIn === 0 && timeStrToMinutes(staff.duty_end) > timeStrToMinutes(staff.duty_start)) {
      const earlyDiff = timeStrToMinutes(staff.duty_end) - timeStrToMinutes(lastOut);
      if (earlyDiff > earlyGraceMins) earlyLeaveMinutes = Math.round(earlyDiff);
    }
    if (totalWorkMinutes > scheduledMins + otGraceMins) {
      overtimeMinutes = Math.round(totalWorkMinutes - scheduledMins);
    }

    const record = {
      id: existingIdx !== -1 ? state.daily_attendance[existingIdx].id : state.nextIds.daily++,
      staff_id: staff.id,
      emp_id: staff.emp_id,
      work_date: workDate,
      first_in: firstIn,
      last_out: lastOut,
      scan_count: logs.length,
      currently_in: currentlyIn,
      punctuality_status: punctualityStatus,
      late_minutes: lateMinutes,
      early_leave_minutes: earlyLeaveMinutes,
      total_work_minutes: totalWorkMinutes,
      overtime_minutes: overtimeMinutes,
      updated_at: getLocalDateTime(),
    };

    if (existingIdx !== -1) state.daily_attendance[existingIdx] = record;
    else state.daily_attendance.push(record);
    return record;
  }

  async function processQrScan(rawCode, { source = 'QR_SCAN', nowDate = new Date() } = {}) {
    const state = window.SmartStorage.getState();
    const settings = state.settings;
    const empCode = String(rawCode || '')
      .replace(/[\r\n\t\uFEFF]/g, '')
      .trim()
      .toUpperCase();

    if (!empCode) {
      return { ok: false, message: 'Empty QR code received.' };
    }

    const staff = state.staff.find((s) => s.emp_id.toUpperCase() === empCode);
    if (!staff) {
      return { ok: false, message: `Unrecognized Employee ID: ${empCode}` };
    }
    if (!staff.is_active) {
      return { ok: false, message: `${staff.full_name} (${staff.emp_id}) is marked inactive.` };
    }

    const scanDate = getLocalDate(nowDate);
    const scanTime = getLocalTime(nowDate);
    const scanDatetime = `${scanDate} ${scanTime}`;
    const minInterval = Math.max(0, Number(settings.min_scan_interval_seconds ?? 60));

    // Duplicate scan prevention
    const staffLogs = state.attendance_logs
      .filter((l) => l.staff_id === staff.id)
      .sort((a, b) => (a.scan_datetime === b.scan_datetime ? b.id - a.id : b.scan_datetime.localeCompare(a.scan_datetime)));

    if (staffLogs.length > 0 && minInterval > 0) {
      const last = staffLogs[0];
      const elapsed = diffSeconds(last.scan_datetime, scanDatetime);
      if (elapsed >= 0 && elapsed < minInterval) {
        const waitSec = Math.ceil(minInterval - elapsed);
        return {
          ok: false,
          duplicate: true,
          wait_seconds: waitSec,
          last_scan_type: last.scan_type,
          last_scan_time: last.scan_time,
          message: `Duplicate scan ignored for ${staff.full_name}. Please wait ${waitSec}s.`,
        };
      }
    }

    const todayLogs = staffLogs.filter((l) => l.scan_date === scanDate);
    const lastToday = todayLogs[0] || null;
    const nextType = !lastToday || lastToday.scan_type === 'OUT' ? 'IN' : 'OUT';
    const graceMins = Number(settings.grace_period_minutes ?? 10);
    const earlyGraceMins = Number(settings.early_leave_grace_minutes ?? 10);

    let status = 'NORMAL';
    let lateMinutes = 0;
    let earlyLeaveMinutes = 0;
    let sessionMinutes = 0;

    if (nextType === 'IN') {
      if (!lastToday) {
        const diff = timeStrToMinutes(scanTime) - timeStrToMinutes(staff.duty_start);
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
      sessionMinutes = Math.round(Math.max(0, diffSeconds(lastToday.scan_datetime, scanDatetime)) / 60);
      if (
        timeStrToMinutes(staff.duty_end) > timeStrToMinutes(staff.duty_start) &&
        timeStrToMinutes(staff.duty_end) - timeStrToMinutes(scanTime) > earlyGraceMins
      ) {
        status = 'EARLY OUT';
        earlyLeaveMinutes = Math.round(
          timeStrToMinutes(staff.duty_end) - timeStrToMinutes(scanTime)
        );
      } else {
        status = 'CHECKED OUT';
      }
    }

    const logEntry = {
      id: state.nextIds.logs++,
      staff_id: staff.id,
      emp_id: staff.emp_id,
      scan_date: scanDate,
      scan_time: scanTime,
      scan_datetime: scanDatetime,
      scan_type: nextType,
      status,
      late_minutes: lateMinutes,
      early_leave_minutes: earlyLeaveMinutes,
      session_minutes: sessionMinutes,
      source,
      note: '',
    };

    state.attendance_logs.push(logEntry);
    const summary = recomputeDailySummary(staff, scanDate);
    await window.SmartStorage.persist();

    return {
      ok: true,
      scan_type: nextType,
      status,
      scan_date: scanDate,
      scan_time: scanTime,
      late_minutes: lateMinutes,
      session_minutes: sessionMinutes,
      total_work_minutes: summary ? summary.total_work_minutes : 0,
      staff: {
        id: staff.id,
        emp_id: staff.emp_id,
        full_name: staff.full_name,
        designation: staff.designation,
        duty_start: staff.duty_start,
        duty_end: staff.duty_end,
        photo_data: staff.photo_data || '',
      },
      message:
        nextType === 'IN'
          ? `${staff.full_name} checked IN at ${scanTime} (${status})`
          : `${staff.full_name} checked OUT at ${scanTime}`,
    };
  }

  async function addManualAttendance({ staffId, scanDate, scanTime, scanType, note = '' }) {
    const state = window.SmartStorage.getState();
    const staff = state.staff.find((s) => s.id === Number(staffId));
    if (!staff) throw new Error('Staff not found.');
    const normalizedTime = scanTime.length === 5 ? `${scanTime}:00` : scanTime;
    const scanDatetime = `${scanDate} ${normalizedTime}`;
    const graceMins = Number(state.settings.grace_period_minutes ?? 10);

    let status = scanType === 'IN' ? 'ON TIME' : 'CHECKED OUT';
    let lateMinutes = 0;

    if (scanType === 'IN') {
      const hasEarlierIn = state.attendance_logs.some(
        (l) => l.staff_id === staff.id && l.scan_date === scanDate && l.scan_type === 'IN'
      );
      if (!hasEarlierIn) {
        const diff = timeStrToMinutes(normalizedTime) - timeStrToMinutes(staff.duty_start);
        if (diff > graceMins) {
          status = 'LATE';
          lateMinutes = Math.max(1, Math.round(diff));
        }
      } else {
        status = 'RE-ENTRY';
      }
    }

    state.attendance_logs.push({
      id: state.nextIds.logs++,
      staff_id: staff.id,
      emp_id: staff.emp_id,
      scan_date: scanDate,
      scan_time: normalizedTime,
      scan_datetime: scanDatetime,
      scan_type: scanType,
      status,
      late_minutes: lateMinutes,
      early_leave_minutes: 0,
      session_minutes: 0,
      source: 'MANUAL',
      note: note || 'Owner manual entry',
    });

    recomputeDailySummary(staff, scanDate);
    await window.SmartStorage.persist();
  }

  async function deleteAttendanceLog(logId) {
    const state = window.SmartStorage.getState();
    const idx = state.attendance_logs.findIndex((l) => l.id === Number(logId));
    if (idx === -1) return;
    const log = state.attendance_logs[idx];
    state.attendance_logs.splice(idx, 1);
    const staff = state.staff.find((s) => s.id === log.staff_id);
    if (staff) recomputeDailySummary(staff, log.scan_date);
    await window.SmartStorage.persist();
  }

  function getDashboardSnapshot() {
    const state = window.SmartStorage.getState();
    const today = getLocalDate();
    const monthStart = `${today.slice(0, 7)}-01`;
    const activeStaff = state.staff
      .filter((s) => s.is_active)
      .sort((a, b) => a.emp_id.localeCompare(b.emp_id));

    const dailyMap = new Map(
      state.daily_attendance.filter((d) => d.work_date === today).map((d) => [d.staff_id, d])
    );
    const leaveMap = new Map(
      state.approved_leaves.filter((l) => l.leave_date === today).map((l) => [l.staff_id, l])
    );

    let present = 0;
    let late = 0;
    let working = 0;
    let leave = 0;
    let absent = 0;

    const todayBoard = activeStaff.map((st) => {
      const d = dailyMap.get(st.id);
      const lv = leaveMap.get(st.id);
      if (d) {
        present += 1;
        if (d.punctuality_status === 'LATE') late += 1;
        if (d.currently_in === 1) working += 1;
        return {
          ...st,
          state: d.currently_in ? 'WORKING' : 'CHECKED_OUT',
          punctuality_status: d.punctuality_status,
          first_in: d.first_in,
          last_out: d.last_out,
          late_minutes: d.late_minutes,
          total_work_minutes: d.total_work_minutes,
        };
      }
      if (lv) {
        leave += 1;
        return {
          ...st,
          state: 'ON_LEAVE',
          punctuality_status: 'LEAVE',
          first_in: '',
          last_out: '',
          late_minutes: 0,
          total_work_minutes: 0,
        };
      }
      absent += 1;
      return {
        ...st,
        state: 'ABSENT',
        punctuality_status: 'ABSENT',
        first_in: '',
        last_out: '',
        late_minutes: 0,
        total_work_minutes: 0,
      };
    });

    const staffById = new Map(state.staff.map((s) => [s.id, s]));
    const recentScans = state.attendance_logs
      .filter((l) => l.scan_date === today)
      .sort((a, b) => b.id - a.id)
      .slice(0, 20)
      .map((l) => {
        const st = staffById.get(l.staff_id);
        return {
          ...l,
          full_name: st ? st.full_name : l.emp_id,
          designation: st ? st.designation : '',
        };
      });

    // Monthly & 3-Month summary per active staff
    const ninetyDaysAgo = daysAgoStr(89);
    const summaryRows = activeStaff.map((st) => {
      const monthRecs = state.daily_attendance.filter(
        (d) => d.staff_id === st.id && d.work_date >= monthStart && d.work_date <= today
      );
      const qtrRecs = state.daily_attendance.filter(
        (d) => d.staff_id === st.id && d.work_date >= ninetyDaysAgo && d.work_date <= today
      );
      return {
        emp_id: st.emp_id,
        full_name: st.full_name,
        designation: st.designation,
        month_present: monthRecs.length,
        month_late: monthRecs.filter((r) => r.punctuality_status === 'LATE').length,
        month_hours: (monthRecs.reduce((s, r) => s + r.total_work_minutes, 0) / 60).toFixed(1),
        qtr_present: qtrRecs.length,
        qtr_hours: (qtrRecs.reduce((s, r) => s + r.total_work_minutes, 0) / 60).toFixed(1),
      };
    });

    return {
      today,
      kpis: {
        total_staff: activeStaff.length,
        present_staff: present,
        absent_staff: absent,
        leave_staff: leave,
        late_staff: late,
        currently_working: working,
      },
      todayBoard,
      recentScans,
      summaryRows,
    };
  }

  function buildReportDataset(type, params = {}) {
    const state = window.SmartStorage.getState();
    const today = getLocalDate();
    const date = params.date || today;
    const endDate = params.endDate || today;
    const startDate =
      params.startDate || (type === 'three_months' ? daysAgoStr(89) : daysAgoStr(6));
    const month = Number(params.month || Number(today.split('-')[1]));
    const year = Number(params.year || Number(today.split('-')[0]));

    const activeStaff = state.staff
      .filter((s) => s.is_active)
      .sort((a, b) => a.emp_id.localeCompare(b.emp_id));
    const staffById = new Map(state.staff.map((s) => [s.id, s]));

    if (type === 'daily') {
      const dMap = new Map(
        state.daily_attendance.filter((d) => d.work_date === date).map((d) => [d.staff_id, d])
      );
      const lMap = new Map(
        state.approved_leaves.filter((l) => l.leave_date === date).map((l) => [l.staff_id, l])
      );
      return {
        title: `Daily Attendance Report (${date})`,
        columns: ['Emp ID', 'Staff Name', 'Designation', 'Shift', 'First IN', 'Last OUT', 'Worked', 'Status', 'Late By'],
        rows: activeStaff.map((st) => {
          const d = dMap.get(st.id);
          const lv = lMap.get(st.id);
          if (d) {
            return [
              st.emp_id,
              st.full_name,
              st.designation,
              `${st.duty_start}-${st.duty_end}`,
              d.first_in || '-',
              d.last_out || (d.currently_in ? 'Working' : '-'),
              formatMins(d.total_work_minutes),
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
            lv ? `LEAVE (${lv.leave_type})` : 'ABSENT',
            '-',
          ];
        }),
      };
    }

    if (type === 'weekly' || type === 'three_months') {
      const recs = state.daily_attendance
        .filter((d) => d.work_date >= startDate && d.work_date <= endDate)
        .sort((a, b) => (b.work_date === a.work_date ? a.emp_id.localeCompare(b.emp_id) : b.work_date.localeCompare(a.work_date)));
      return {
        title:
          type === 'three_months'
            ? `3-Month Attendance IN/OUT History (${startDate} to ${endDate})`
            : `Weekly Attendance Report (${startDate} to ${endDate})`,
        columns: ['Date', 'Emp ID', 'Staff Name', 'Designation', 'First IN', 'Last OUT', 'Worked Hours', 'Overtime', 'Status'],
        rows: recs.map((r) => {
          const st = staffById.get(r.staff_id);
          return [
            r.work_date,
            r.emp_id,
            st ? st.full_name : r.emp_id,
            st ? st.designation : '',
            r.first_in || '-',
            r.last_out || (r.currently_in ? 'Working' : '-'),
            formatMins(r.total_work_minutes),
            r.overtime_minutes > 0 ? formatMins(r.overtime_minutes) : '0h 00m',
            r.punctuality_status,
          ];
        }),
      };
    }

    if (type === 'monthly') {
      const mStart = `${year}-${pad2(month)}-01`;
      const mEnd = `${year}-${pad2(month)}-${pad2(new Date(year, month, 0).getDate())}`;
      const capEnd = mEnd > today && year === Number(today.slice(0, 4)) && month === Number(today.slice(5, 7)) ? today : mEnd;
      const daysElapsed = mStart <= capEnd ? enumerateDates(mStart, capEnd).length : 0;
      const lbl = new Date(year, month - 1, 1).toLocaleString('en-US', { month: 'long' });

      return {
        title: `Monthly Attendance Summary (${lbl} ${year})`,
        columns: ['Emp ID', 'Staff Name', 'Designation', 'Days Elapsed', 'Present', 'Leave', 'Absent', 'Late Days', 'Total Hours'],
        rows: activeStaff.map((st) => {
          const recs = state.daily_attendance.filter(
            (d) => d.staff_id === st.id && d.work_date >= mStart && d.work_date <= mEnd
          );
          const presentDates = new Set(recs.map((r) => r.work_date));
          const leaves = state.approved_leaves.filter(
            (l) => l.staff_id === st.id && l.leave_date >= mStart && l.leave_date <= mEnd && !presentDates.has(l.leave_date)
          ).length;
          const absent = Math.max(0, daysElapsed - recs.length - leaves);
          const lates = recs.filter((r) => r.punctuality_status === 'LATE').length;
          const hrs = (recs.reduce((sum, r) => sum + r.total_work_minutes, 0) / 60).toFixed(1);
          return [
            st.emp_id,
            st.full_name,
            st.designation,
            String(daysElapsed),
            String(recs.length),
            String(leaves),
            String(absent),
            String(lates),
            `${hrs}h`,
          ];
        }),
      };
    }

    if (type === 'late') {
      const recs = state.daily_attendance
        .filter((d) => d.work_date >= startDate && d.work_date <= endDate && d.punctuality_status === 'LATE')
        .sort((a, b) => b.work_date.localeCompare(a.work_date));
      return {
        title: `Late Arrival Report (${startDate} to ${endDate})`,
        columns: ['Date', 'Emp ID', 'Staff Name', 'Designation', 'Duty Start', 'Actual IN', 'Late Minutes'],
        rows: recs.map((r) => {
          const st = staffById.get(r.staff_id);
          return [
            r.work_date,
            r.emp_id,
            st ? st.full_name : r.emp_id,
            st ? st.designation : '',
            st ? st.duty_start : '',
            r.first_in || '-',
            `${r.late_minutes} min`,
          ];
        }),
      };
    }

    // absent_hours
    const dates = enumerateDates(startDate, endDate).filter((dt) => dt <= today);
    const presentSet = new Set(state.daily_attendance.map((d) => `${d.staff_id}|${d.work_date}`));
    const leaveSet = new Set(state.approved_leaves.map((l) => `${l.staff_id}|${l.leave_date}`));

    return {
      title: `Absent & Working Hours Report (${startDate} to ${endDate})`,
      columns: ['Emp ID', 'Staff Name', 'Designation', 'Present Days', 'Absent Days', 'Worked Hours', 'Overtime Hours'],
      rows: activeStaff.map((st) => {
        let presentCnt = 0;
        let absentCnt = 0;
        for (const dt of dates) {
          if (st.joining_date && dt < st.joining_date) continue;
          const key = `${st.id}|${dt}`;
          if (presentSet.has(key)) presentCnt += 1;
          else if (!leaveSet.has(key)) absentCnt += 1;
        }
        const recs = state.daily_attendance.filter(
          (d) => d.staff_id === st.id && d.work_date >= startDate && d.work_date <= endDate
        );
        const workHrs = (recs.reduce((s, r) => s + r.total_work_minutes, 0) / 60).toFixed(1);
        const otHrs = (recs.reduce((s, r) => s + r.overtime_minutes, 0) / 60).toFixed(1);
        return [
          st.emp_id,
          st.full_name,
          st.designation,
          String(presentCnt),
          String(absentCnt),
          `${workHrs}h`,
          `${otHrs}h`,
        ];
      }),
    };
  }

  function makeQrDataUrl(empId, sizePx = 220) {
    const clean = String(empId || '').trim().toUpperCase();
    const qr = window.qrcode(0, 'M');
    qr.addData(clean);
    qr.make();
    const count = qr.getModuleCount();
    const cell = Math.max(4, Math.floor(sizePx / (count + 4)));
    const margin = cell * 2;
    const dim = count * cell + margin * 2;

    const canvas = document.createElement('canvas');
    canvas.width = dim;
    canvas.height = dim;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, dim, dim);
    ctx.fillStyle = '#0f172a';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) {
          ctx.fillRect(margin + c * cell, margin + r * cell, cell, cell);
        }
      }
    }
    return canvas.toDataURL('image/png');
  }

  function downloadIdCardPdf(staff, shopName) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: [270, 420] });

    doc.setFillColor(255, 255, 255);
    doc.rect(0, 0, 270, 420, 'F');

    doc.setFillColor(29, 78, 216);
    doc.rect(0, 0, 270, 78, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text(String(shopName || 'SmartMart Supermarket').toUpperCase(), 135, 30, { align: 'center' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.text('STAFF IDENTITY & QR ATTENDANCE CARD', 135, 50, { align: 'center' });

    if (staff.photo_data) {
      try {
        doc.addImage(staff.photo_data, 'JPEG', 95, 92, 80, 80);
      } catch {
        // fallback box
      }
    } else {
      doc.setFillColor(239, 246, 255);
      doc.roundedRect(95, 92, 80, 80, 8, 8, 'F');
      doc.setDrawColor(37, 99, 235);
      doc.roundedRect(95, 92, 80, 80, 8, 8, 'S');
      const initials = String(staff.full_name || 'SM')
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((x) => x[0].toUpperCase())
        .join('');
      doc.setTextColor(29, 78, 216);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(22);
      doc.text(initials, 135, 139, { align: 'center' });
    }

    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.text(staff.full_name, 135, 192, { align: 'center' });

    doc.setTextColor(29, 78, 216);
    doc.setFontSize(10.5);
    doc.text(staff.designation, 135, 210, { align: 'center' });

    doc.setFillColor(239, 246, 255);
    doc.roundedRect(65, 222, 140, 22, 10, 10, 'F');
    doc.setTextColor(30, 64, 175);
    doc.text(`ID: ${staff.emp_id}`, 135, 237, { align: 'center' });

    doc.setTextColor(71, 85, 105);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text(`Duty Shift: ${staff.duty_start} - ${staff.duty_end}`, 135, 260, { align: 'center' });

    const qrUrl = makeQrDataUrl(staff.emp_id, 260);
    doc.addImage(qrUrl, 'PNG', 75, 272, 120, 120);

    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text('Scan QR at counter for automatic IN / OUT attendance', 135, 406, { align: 'center' });

    doc.save(`ID_Card_${staff.emp_id}.pdf`);
  }

  function downloadReportExcel(type, params) {
    const state = window.SmartStorage.getState();
    const dataset = buildReportDataset(type, params);
    const aoa = [
      [state.settings.supermarket_name || 'SmartMart Supermarket'],
      [dataset.title],
      [`Generated: ${getLocalDateTime()} | Records: ${dataset.rows.length}`],
      [],
      dataset.columns,
      ...dataset.rows,
    ];
    const ws = window.XLSX.utils.aoa_to_sheet(aoa);
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, 'Attendance');
    window.XLSX.writeFile(wb, `attendance_${type}_${getLocalDate()}.xlsx`);
  }

  function downloadReportPdf(type, params) {
    const state = window.SmartStorage.getState();
    const dataset = buildReportDataset(type, params);
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });

    doc.setFillColor(29, 78, 216);
    doc.rect(32, 26, doc.internal.pageSize.getWidth() - 64, 44, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text(`${state.settings.supermarket_name || 'SmartMart'} — ${dataset.title}`, 44, 48);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text(`Generated: ${getLocalDateTime()} | Total Records: ${dataset.rows.length}`, 44, 62);

    doc.autoTable({
      startY: 82,
      head: [dataset.columns],
      body: dataset.rows.length ? dataset.rows : [['No records found for this filter']],
      styles: { fontSize: 8.5, cellPadding: 5 },
      headStyles: { fillColor: [30, 64, 175], textColor: 255, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      margin: { left: 32, right: 32 },
    });

    doc.save(`attendance_${type}_${getLocalDate()}.pdf`);
  }

  return {
    getLocalDate,
    getLocalTime,
    getLocalDateTime,
    daysAgoStr,
    formatMins,
    processQrScan,
    addManualAttendance,
    deleteAttendanceLog,
    getDashboardSnapshot,
    buildReportDataset,
    makeQrDataUrl,
    downloadIdCardPdf,
    downloadReportExcel,
    downloadReportPdf,
  };
})();
