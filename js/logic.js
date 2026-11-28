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

  function formatDisplayTime(hhmmss) {
    if (!hhmmss) return '-';
    const parts = String(hhmmss).split(':');
    let h = Number(parts[0] || 0);
    const m = pad2(Number(parts[1] || 0));
    const s = parts[2] !== undefined ? `:${pad2(Number(parts[2] || 0))}` : '';
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${pad2(h)}:${m}${s} ${ampm}`;
  }

  function timeStrToSeconds(hhmm) {
    if (!hhmm) return 0;
    const p = String(hhmm).trim().split(':');
    return Number(p[0] || 0) * 3600 + Number(p[1] || 0) * 60 + Number(p[2] || 0);
  }

  function formatSecondsAsHMS(totalSeconds) {
    const abs = Math.max(0, Math.round(Math.abs(Number(totalSeconds || 0))));
    const h = Math.floor(abs / 3600);
    const m = Math.floor((abs % 3600) / 60);
    const s = abs % 60;
    return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
  }

  function formatMins(mins) {
    const m = Math.max(0, Math.round(Number(mins || 0)));
    return `${Math.floor(m / 60)}h ${pad2(m % 60)}m`;
  }

  function diffSeconds(dtA, dtB) {
    return (new Date(dtB.replace(' ', 'T')).getTime() - new Date(dtA.replace(' ', 'T')).getTime()) / 1000;
  }

  function buildInOutDiffStatus(realIn, firstIn, realOut, lastOut, currentlyIn, graceMins = 10) {
    let inStatus = 'PENDING';
    let inDiffSec = 0;
    let isLate = false;

    if (firstIn) {
      inDiffSec = timeStrToSeconds(firstIn) - timeStrToSeconds(realIn);
      const hms = formatSecondsAsHMS(inDiffSec);
      if (inDiffSec > graceMins * 60) {
        isLate = true;
        inStatus = `IN: LATE ${hms}`;
      } else if (inDiffSec > 0) {
        inStatus = `IN: ON TIME +${hms}`;
      } else if (inDiffSec < 0) {
        inStatus = `IN: ON TIME -${hms}`;
      } else {
        inStatus = `IN: ON TIME 00:00:00`;
      }
    }

    let outStatus = currentlyIn ? 'OUT: Working...' : 'OUT: -';
    let outDiffSec = 0;
    let isEarlyOut = false;

    if (lastOut) {
      outDiffSec = timeStrToSeconds(lastOut) - timeStrToSeconds(realOut);
      const outHms = formatSecondsAsHMS(outDiffSec);
      if (outDiffSec < 0) {
        isEarlyOut = true;
        outStatus = `OUT: EARLY -${outHms}`;
      } else if (outDiffSec > 0) {
        outStatus = `OUT: ON TIME +${outHms}`;
      } else {
        outStatus = `OUT: ON TIME 00:00:00`;
      }
      if (currentlyIn) {
        outStatus += ' (Back IN)';
      }
    }

    return {
      inStatus,
      outStatus,
      combinedStatus: `${inStatus} | ${outStatus}`,
      inDiffSec,
      outDiffSec,
      isLate,
      isEarlyOut,
    };
  }

  function recomputeDailySummary(staff, workDate) {
    const state = window.SmartStorage.getState();
    const logs = state.attendance_logs
      .filter((l) => l.staff_id === staff.id && l.scan_date === workDate)
      .sort((a, b) => (a.scan_datetime === b.scan_datetime ? a.id - b.id : a.scan_datetime.localeCompare(b.scan_datetime)));

    const idx = state.daily_attendance.findIndex((d) => d.staff_id === staff.id && d.work_date === workDate);
    if (logs.length === 0) {
      if (idx !== -1) state.daily_attendance.splice(idx, 1);
      return null;
    }

    const graceMins = Number(state.settings.grace_period_minutes ?? 10);
    let firstIn = '';
    let lastOut = '';
    let currentlyIn = 0;
    let openInDt = null;
    let totalWorkMinutes = 0;
    const scanTimeline = [];

    for (let i = 0; i < logs.length; i++) {
      const log = logs[i];
      scanTimeline.push({
        seq: i + 1,
        type: log.scan_type,
        time: log.scan_time,
      });
      if (log.scan_type === 'IN') {
        if (!firstIn) firstIn = log.scan_time;
        openInDt = log.scan_datetime;
        currentlyIn = 1;
      } else if (log.scan_type === 'OUT') {
        lastOut = log.scan_time;
        if (openInDt) {
          const sess = Math.round(Math.max(0, diffSeconds(openInDt, log.scan_datetime)) / 60);
          totalWorkMinutes += sess;
          log.session_minutes = sess;
          openInDt = null;
        }
        currentlyIn = 0;
      }
    }

    const diffs = buildInOutDiffStatus(
      staff.duty_start,
      firstIn,
      staff.duty_end,
      lastOut,
      currentlyIn === 1,
      graceMins
    );

    const lateMinutes = diffs.isLate ? Math.max(1, Math.round(diffs.inDiffSec / 60)) : 0;

    const record = {
      id: idx !== -1 ? state.daily_attendance[idx].id : state.nextIds.daily++,
      staff_id: staff.id,
      emp_id: staff.emp_id,
      work_date: workDate,
      real_in_time: staff.duty_start,
      real_out_time: staff.duty_end,
      first_in: firstIn,
      last_out: lastOut,
      scan_count: logs.length,
      scan_timeline: scanTimeline,
      currently_in: currentlyIn,
      punctuality_status: diffs.isLate ? 'LATE' : 'ON TIME',
      late_minutes: lateMinutes,
      in_diff_hms: formatSecondsAsHMS(diffs.inDiffSec),
      out_diff_hms: lastOut ? formatSecondsAsHMS(diffs.outDiffSec) : '',
      in_status_text: diffs.inStatus,
      out_status_text: diffs.outStatus,
      combined_status: diffs.combinedStatus,
      total_work_minutes: totalWorkMinutes,
      updated_at: getLocalDateTime(),
    };

    if (idx !== -1) state.daily_attendance[idx] = record;
    else state.daily_attendance.push(record);
    return record;
  }

  async function processQrScan(rawCode, { source = 'QR_SCAN', nowDate = new Date() } = {}) {
    const state = window.SmartStorage.getState();
    const empCode = String(rawCode || '')
      .replace(/[\r\n\t\uFEFF]/g, '')
      .trim()
      .toUpperCase();

    if (!empCode) return { ok: false, message: 'Empty QR code scanned.' };

    const staff = state.staff.find((s) => s.emp_id.toUpperCase() === empCode);
    if (!staff) return { ok: false, message: `Staff ID "${empCode}" not found.` };
    if (!staff.is_active) return { ok: false, message: `${staff.full_name} (${staff.emp_id}) is inactive.` };

    const scanDate = getLocalDate(nowDate);
    const scanTime = getLocalTime(nowDate);
    const scanDatetime = `${scanDate} ${scanTime}`;
    const minInterval = Math.max(0, Number(state.settings.min_scan_interval_seconds ?? 0));

    const staffLogs = state.attendance_logs
      .filter((l) => l.staff_id === staff.id)
      .sort((a, b) => (a.scan_datetime === b.scan_datetime ? b.id - a.id : b.scan_datetime.localeCompare(a.scan_datetime)));

    const todayLogs = staffLogs.filter((l) => l.scan_date === scanDate);

    if (todayLogs.length > 0 && minInterval > 0) {
      const last = todayLogs[0];
      const elapsed = diffSeconds(last.scan_datetime, scanDatetime);
      if (elapsed >= 0 && elapsed < minInterval) {
        const waitSec = Math.ceil(minInterval - elapsed);
        return {
          ok: false,
          duplicate: true,
          wait_seconds: waitSec,
          message: `Already scanned! Wait ${waitSec}s before next scan for ${staff.full_name}.`,
        };
      }
    }

    // Unlimited N scans per day in strict alternating sequence:
    // 1st = IN, 2nd = OUT, 3rd = IN, 4th = OUT, ...
    const lastToday = todayLogs[0] || null;
    const nextType = !lastToday || lastToday.scan_type === 'OUT' ? 'IN' : 'OUT';
    const graceMins = Number(state.settings.grace_period_minutes ?? 10);

    let status = 'ON TIME';
    let lateMinutes = 0;

    if (nextType === 'IN') {
      if (!lastToday) {
        const diffSec = timeStrToSeconds(scanTime) - timeStrToSeconds(staff.duty_start);
        if (diffSec > graceMins * 60) {
          status = `LATE ${formatSecondsAsHMS(diffSec)}`;
          lateMinutes = Math.max(1, Math.round(diffSec / 60));
        }
      } else {
        status = 'RE-ENTRY IN';
      }
    } else {
      status = 'CHECKED OUT';
    }

    state.attendance_logs.push({
      id: state.nextIds.logs++,
      staff_id: staff.id,
      emp_id: staff.emp_id,
      scan_date: scanDate,
      scan_time: scanTime,
      scan_datetime: scanDatetime,
      scan_type: nextType,
      status,
      late_minutes: lateMinutes,
      session_minutes: 0,
      source,
    });

    const summary = recomputeDailySummary(staff, scanDate);
    await window.SmartStorage.persist();

    return {
      ok: true,
      scan_type: nextType,
      scan_number: summary ? summary.scan_count : 1,
      status,
      scan_date: scanDate,
      scan_time: scanTime,
      late_minutes: lateMinutes,
      staff: {
        id: staff.id,
        emp_id: staff.emp_id,
        full_name: staff.full_name,
        designation: staff.designation,
        photo_data: staff.photo_data || '',
      },
      real_work_time: staff.duty_start,
      current_in_time: summary ? summary.first_in : scanTime,
      real_out_time: staff.duty_end,
      current_out_time: summary && summary.last_out ? summary.last_out : '',
      currently_in: summary ? summary.currently_in === 1 : nextType === 'IN',
      in_status_text: summary ? summary.in_status_text : '',
      out_status_text: summary ? summary.out_status_text : '',
      combined_status: summary ? summary.combined_status : status,
      scan_timeline: summary ? summary.scan_timeline : [],
      total_work_minutes: summary ? summary.total_work_minutes : 0,
    };
  }

  function enrichDailyRow(d, staff) {
    const state = window.SmartStorage.getState();
    const graceMins = Number(state.settings.grace_period_minutes ?? 10);
    const realIn = staff ? staff.duty_start : d.real_in_time;
    const realOut = staff ? staff.duty_end : d.real_out_time;

    const logs = state.attendance_logs
      .filter((l) => l.staff_id === d.staff_id && l.scan_date === d.work_date)
      .sort((a, b) => (a.scan_datetime === b.scan_datetime ? a.id - b.id : a.scan_datetime.localeCompare(b.scan_datetime)));

    const timelineArr = logs.length
      ? logs.map((l, idx) => ({ seq: idx + 1, type: l.scan_type, time: l.scan_time }))
      : [
          ...(d.first_in ? [{ seq: 1, type: 'IN', time: d.first_in }] : []),
          ...(d.last_out ? [{ seq: 2, type: 'OUT', time: d.last_out }] : []),
        ];

    const timeline = timelineArr
      .map((t) => `${t.seq}. ${t.type} ${formatDisplayTime(t.time)}`)
      .join('\n');

    const diffs = buildInOutDiffStatus(
      realIn,
      d.first_in,
      realOut,
      d.last_out,
      d.currently_in === 1,
      graceMins
    );

    return {
      date: d.work_date,
      emp_id: d.emp_id,
      full_name: staff ? staff.full_name : d.emp_id,
      real_in: realIn,
      current_in: d.first_in || '-',
      real_out: realOut,
      current_out: d.last_out || (d.currently_in ? 'Working...' : '-'),
      all_scans: timeline,
      scan_timeline: timelineArr,
      scan_count: logs.length || d.scan_count || 1,
      worked: formatMins(d.total_work_minutes),
      in_status_text: diffs.inStatus,
      out_status_text: diffs.outStatus,
      combined_status: diffs.combinedStatus,
      is_late: diffs.isLate,
      is_early_out: diffs.isEarlyOut,
    };
  }

  function getTodayScannerRows() {
    const state = window.SmartStorage.getState();
    const today = getLocalDate();
    const staffById = new Map(state.staff.map((s) => [s.id, s]));
    return state.daily_attendance
      .filter((d) => d.work_date === today)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .map((d) => enrichDailyRow(d, staffById.get(d.staff_id)));
  }

  function getHistoryRows(startDate, endDate, staffId = '') {
    const state = window.SmartStorage.getState();
    const staffById = new Map(state.staff.map((s) => [s.id, s]));
    const sid = staffId ? Number(staffId) : null;

    return state.daily_attendance
      .filter((d) => d.work_date >= startDate && d.work_date <= endDate && (!sid || d.staff_id === sid))
      .sort((a, b) => (b.work_date === a.work_date ? a.emp_id.localeCompare(b.emp_id) : b.work_date.localeCompare(a.work_date)))
      .map((d) => enrichDailyRow(d, staffById.get(d.staff_id)));
  }

  function makeQrDataUrl(empId, sizePx = 220) {
    const clean = String(empId || '').trim().toUpperCase();
    const qr = window.qrcode(0, 'M');
    qr.addData(clean);
    qr.make();
    const count = qr.getModuleCount();
    const cell = Math.max(5, Math.floor(sizePx / (count + 6)));
    const margin = cell * 3;
    const dim = count * cell + margin * 2;

    const canvas = document.createElement('canvas');
    canvas.width = dim;
    canvas.height = dim;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, dim, dim);
    ctx.fillStyle = '#000000';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) ctx.fillRect(margin + c * cell, margin + r * cell, cell, cell);
      }
    }
    return canvas.toDataURL('image/png');
  }

  function downloadIdCardPdf(staff, shopName) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: [270, 420] });
    doc.setFillColor(255, 255, 255);
    doc.rect(0, 0, 270, 420, 'F');
    doc.setFillColor(5, 150, 105);
    doc.rect(0, 0, 270, 72, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text(String(shopName || 'SmartMart Supermarket').toUpperCase(), 135, 30, { align: 'center' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.text('STAFF QR ATTENDANCE ID CARD', 135, 48, { align: 'center' });

    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.text(staff.full_name, 135, 108, { align: 'center' });
    doc.setTextColor(4, 120, 87);
    doc.setFontSize(11);
    doc.text(`ID: ${staff.emp_id}  |  ${staff.designation}`, 135, 128, { align: 'center' });
    doc.setTextColor(71, 85, 105);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.text(`Work Time: ${formatDisplayTime(staff.duty_start)} - ${formatDisplayTime(staff.duty_end)}`, 135, 150, { align: 'center' });

    const qrUrl = makeQrDataUrl(staff.emp_id, 280);
    doc.addImage(qrUrl, 'PNG', 55, 170, 160, 160);

    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text('Scan this QR at supermarket counter for IN / OUT', 135, 385, { align: 'center' });
    doc.save(`ID_Card_${staff.emp_id}.pdf`);
  }

  function downloadAllIdCardsPdf(staffList, shopName) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
    const pageW = doc.internal.pageSize.getWidth();
    const cardW = 240;
    const cardH = 180;
    const gapX = 28;
    const gapY = 16;
    const startX = (pageW - (cardW * 2 + gapX)) / 2;
    const startY = 24;

    staffList.forEach((st, idx) => {
      const slot = idx % 8;
      if (idx > 0 && slot === 0) doc.addPage();
      const col = slot % 2;
      const row = Math.floor(slot / 2);
      const x = startX + col * (cardW + gapX);
      const y = startY + row * (cardH + gapY);

      doc.setFillColor(255, 255, 255);
      doc.roundedRect(x, y, cardW, cardH, 8, 8, 'FD');
      doc.setFillColor(5, 150, 105);
      doc.rect(x, y, cardW, 28, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.text(String(shopName || 'SmartMart Supermarket').toUpperCase(), x + cardW / 2, y + 18, { align: 'center' });

      const qrUrl = makeQrDataUrl(st.emp_id, 220);
      doc.addImage(qrUrl, 'PNG', x + 12, y + 40, 110, 110);

      doc.setTextColor(15, 23, 42);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.text(st.full_name, x + 132, y + 58, { maxWidth: 98 });

      doc.setTextColor(4, 120, 87);
      doc.setFontSize(10.5);
      doc.text(`ID: ${st.emp_id}`, x + 132, y + 84);

      doc.setTextColor(71, 85, 105);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.text(st.designation, x + 132, y + 102, { maxWidth: 98 });
      doc.text(`IN: ${formatDisplayTime(st.duty_start)}`, x + 132, y + 124);
      doc.text(`OUT: ${formatDisplayTime(st.duty_end)}`, x + 132, y + 138);

      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text('Scan QR for IN / OUT Attendance', x + cardW / 2, y + 168, { align: 'center' });
    });

    doc.save(`All_Staff_QR_Cards_${getLocalDate()}.pdf`);
  }

  function exportHistoryExcel(rows, startDate, endDate) {
    const shop = window.SmartStorage.getState().settings.supermarket_name || 'SmartMart Supermarket';
    const headers = ['Date', 'Staff ID', 'Staff Name', 'Real IN', 'Current IN', 'Real OUT', 'Current OUT', 'All Scan Times', 'Worked', 'IN & OUT Status (HH:MM:SS)'];
    const aoa = [
      [`${shop} — 3-Month Staff Attendance History (${startDate} to ${endDate})`],
      headers,
      ...rows.map((r) => [
        r.date,
        r.emp_id,
        r.full_name,
        formatDisplayTime(r.real_in),
        formatDisplayTime(r.current_in),
        formatDisplayTime(r.real_out),
        r.current_out === 'Working...' || r.current_out === '-' ? r.current_out : formatDisplayTime(r.current_out),
        r.all_scans,
        r.worked,
        r.combined_status,
      ]),
    ];
    const ws = window.XLSX.utils.aoa_to_sheet(aoa);
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, 'Attendance History');
    window.XLSX.writeFile(wb, `staff_attendance_${startDate}_to_${endDate}.xlsx`);
  }

  function exportHistoryPdf(rows, startDate, endDate) {
    const shop = window.SmartStorage.getState().settings.supermarket_name || 'SmartMart Supermarket';
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    doc.setFillColor(5, 150, 105);
    doc.rect(32, 24, doc.internal.pageSize.getWidth() - 64, 40, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text(`${shop} — Attendance History (${startDate} to ${endDate})`, 44, 49);

    const headers = [['Date', 'ID', 'Name', 'Real IN', 'Current IN', 'Real OUT', 'Current OUT', 'All Scans', 'Status (HH:MM:SS)']];
    const body = rows.map((r) => [
      r.date,
      r.emp_id,
      r.full_name,
      formatDisplayTime(r.real_in),
      formatDisplayTime(r.current_in),
      formatDisplayTime(r.real_out),
      r.current_out === 'Working...' || r.current_out === '-' ? r.current_out : formatDisplayTime(r.current_out),
      r.all_scans,
      r.combined_status,
    ]);

    doc.autoTable({
      startY: 76,
      head: headers,
      body: body.length ? body : [['No records in selected date range']],
      styles: { fontSize: 7.8, cellPadding: 4 },
      headStyles: { fillColor: [4, 120, 87], textColor: 255 },
      margin: { left: 32, right: 32 },
    });
    doc.save(`staff_attendance_${startDate}_to_${endDate}.pdf`);
  }

  return {
    getLocalDate,
    getLocalTime,
    getLocalDateTime,
    daysAgoStr,
    formatDisplayTime,
    formatSecondsAsHMS,
    formatMins,
    processQrScan,
    getTodayScannerRows,
    getHistoryRows,
    makeQrDataUrl,
    downloadIdCardPdf,
    downloadAllIdCardsPdf,
    exportHistoryExcel,
    exportHistoryPdf,
  };
})();
