(function () {
  const Storage = window.SmartStorage;
  const Logic = window.SmartLogic;

  let ownerUnlocked = false;
  let ownerTab = 'history';
  let deferredInstall = null;
  let cameraInstance = null;
  let cameraActive = false;
  let audioCtx = null;

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(msg, type = 'ok') {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.className = `toast ${type}`;
    clearTimeout(window.__toastTimer);
    window.__toastTimer = setTimeout(() => el.classList.add('hidden'), 3000);
  }

  function openModal(title, html) {
    document.getElementById('modalTitle').textContent = title;
    document.getElementById('modalBody').innerHTML = html;
    document.getElementById('modalBackdrop').classList.remove('hidden');
  }

  function closeModal() {
    document.getElementById('modalBackdrop').classList.add('hidden');
    document.getElementById('modalBody').innerHTML = '';
  }

  document.getElementById('modalCloseBtn').addEventListener('click', closeModal);
  document.getElementById('modalBackdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modalBackdrop') closeModal();
  });

  // ============ PWA OFFLINE SERVICE WORKER + DOWNLOAD APP BUTTON ============
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e;
  });

  document.getElementById('downloadAppBtn').addEventListener('click', async () => {
    if (deferredInstall) {
      deferredInstall.prompt();
      await deferredInstall.userChoice;
      deferredInstall = null;
      return;
    }
    const isFile = location.protocol === 'file:';
    openModal(
      'Download & Use App Offline',
      `
      <div style="display:flex; flex-direction:column; gap:12px; font-size:0.9rem; color:#334155;">
        <p>Your staff attendance &amp; 3-month backup data is stored permanently inside this browser/app offline.</p>
        <div style="background:#ecfdf5; border:1px solid #a7f3d0; padding:12px; border-radius:10px;">
          <strong>Install as Real App Icon:</strong>
          <ul style="margin:6px 0 0 18px; line-height:1.6;">
            ${
              isFile
                ? `<li>In Chrome / Edge: click <strong>Menu (⋮ / …) → Save and share / Apps → Create shortcut / Install</strong> (tick <em>Open as window</em>).</li>
                   <li>Or open the GitHub Pages HTTPS link and click <strong>Download App</strong> for 1-click Android/Desktop PWA install.</li>`
                : `<li><strong>Android Chrome:</strong> Tap <strong>⋮ → Install app / Add to Home screen</strong>.</li>
                   <li><strong>Windows Chrome / Edge:</strong> Click the Install icon in the address bar.</li>`
            }
          </ul>
        </div>
        <button type="button" id="quickBackupDlBtn" class="btn btn-success btn-sm">⬇️ Download 3-Month Backup File (.json)</button>
      </div>
      `
    );
    document.getElementById('quickBackupDlBtn')?.addEventListener('click', downloadBackupJson);
  });

  function downloadBackupJson() {
    const json = Storage.exportBackupJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `supermarket_3month_backup_${Logic.getLocalDate()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('3-Month Backup downloaded!');
  }

  function playTone(kind) {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      if (kind === 'in') {
        osc.frequency.setValueAtTime(880, audioCtx.currentTime);
        osc.frequency.setValueAtTime(1174, audioCtx.currentTime + 0.08);
      } else if (kind === 'out') {
        osc.frequency.setValueAtTime(700, audioCtx.currentTime);
        osc.frequency.setValueAtTime(560, audioCtx.currentTime + 0.08);
      } else {
        osc.frequency.setValueAtTime(280, audioCtx.currentTime);
      }
      gain.gain.setValueAtTime(0.14, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.22);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.24);
    } catch {}
  }

  // ============ CLOCK & SCANNER SCREEN ============
  function updateClock() {
    document.getElementById('liveClock').textContent = new Date().toLocaleTimeString('en-IN', { hour12: true });
    document.getElementById('todayDateLabel').textContent = Logic.getLocalDate();
  }
  updateClock();
  setInterval(updateClock, 1000);

  function renderScanLines(timeline) {
    if (!timeline || !timeline.length) return '<small style="color:#64748b;">-</small>';
    return `<div class="scan-line-list">${timeline
      .map(
        (t) =>
          `<div class="scan-line-item"><span class="scan-seq-tag ${t.type === 'IN' ? 'in' : 'out'}">${t.seq}. ${esc(t.type)}</span><span>${esc(Logic.formatDisplayTime(t.time))}</span></div>`
      )
      .join('')}</div>`;
  }

  function renderStatusBadges(r) {
    const inBadge = `<span class="badge ${r.is_late ? 'badge-amber' : 'badge-green'}">${esc(r.in_status_text)}</span>`;
    let outCls = 'badge-teal';
    if (r.out_status_text.includes('EARLY')) outCls = 'badge-amber';
    else if (r.out_status_text.includes('ON TIME')) outCls = 'badge-green';
    const outBadge = `<span class="badge ${outCls}">${esc(r.out_status_text)}</span>`;
    return `<div style="display:flex; flex-direction:column; gap:4px; align-items:flex-start;">${inBadge}${outBadge}</div>`;
  }

  function renderTodayScannerTable() {
    const rows = Logic.getTodayScannerRows();
    const tbody = document.getElementById('todayScanTable');
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:#64748b;">No QR scans today yet. Scan a Staff QR ID card above.</td></tr>';
      return;
    }
    tbody.innerHTML = rows
      .map((r) => {
        const curOut = r.current_out === 'Working...' || r.current_out === '-'
          ? `<span class="badge badge-teal">${esc(r.current_out)}</span>`
          : `<strong>${esc(Logic.formatDisplayTime(r.current_out))}</strong>`;
        return `
          <tr>
            <td><strong>${esc(r.full_name)}</strong></td>
            <td><code>${esc(r.emp_id)}</code></td>
            <td>${esc(Logic.formatDisplayTime(r.real_in))}</td>
            <td><strong>${esc(Logic.formatDisplayTime(r.current_in))}</strong></td>
            <td>${esc(Logic.formatDisplayTime(r.real_out))}</td>
            <td>${curOut}</td>
            <td>${renderScanLines(r.scan_timeline)}</td>
            <td>${renderStatusBadges(r)}</td>
          </tr>
        `;
      })
      .join('');
  }

  const qrInput = document.getElementById('qrInput');
  const scanResultBox = document.getElementById('scanResultBox');
  let scanBusy = false;

  async function handleQrScan(rawCode, source = 'QR_SCAN') {
    if (scanBusy || !String(rawCode || '').trim()) return;
    scanBusy = true;
    try {
      const res = await Logic.processQrScan(rawCode, { source });
      if (!res.ok) {
        playTone('err');
        scanResultBox.className = 'scan-result-card err';
        scanResultBox.innerHTML = `<strong>${esc(res.message)}</strong>`;
        scanResultBox.classList.remove('hidden');
        return;
      }

      playTone(res.scan_type === 'IN' ? 'in' : 'out');
      const isLate = res.in_status_text && res.in_status_text.includes('LATE');
      const st = res.staff;
      const curOutDisp = res.current_out_time ? Logic.formatDisplayTime(res.current_out_time) : 'Working Now';

      scanResultBox.className = `scan-result-card ${isLate ? 'late' : 'ok'}`;
      scanResultBox.innerHTML = `
        <div class="scan-person-head">
          <div style="display:flex; align-items:center; gap:12px;">
            ${st.photo_data ? `<img class="avatar" src="${st.photo_data}" alt="${esc(st.full_name)}" />` : `<div class="avatar">${esc(st.full_name.slice(0, 2).toUpperCase())}</div>`}
            <div>
              <div style="font-size:1.2rem; font-weight:800;">${esc(st.full_name)}</div>
              <div style="font-size:0.86rem; color:#475569;">Staff ID: <strong>${esc(st.emp_id)}</strong> · ${esc(st.designation)}</div>
            </div>
          </div>
          <div class="btn-row">
            <span class="badge ${res.scan_type === 'IN' ? 'badge-green' : 'badge-teal'}" style="font-size:0.86rem; padding:6px 12px;">SCAN #${res.scan_number}: ${esc(res.scan_type)}</span>
            <span class="badge ${isLate ? 'badge-amber' : 'badge-green'}">${esc(res.in_status_text)}</span>
            <span class="badge ${res.out_status_text.includes('EARLY') ? 'badge-amber' : 'badge-teal'}">${esc(res.out_status_text)}</span>
          </div>
        </div>
        <div class="time-grid">
          <div class="time-box">
            <small>Real Work Time (IN)</small>
            <strong>${esc(Logic.formatDisplayTime(res.real_work_time))}</strong>
          </div>
          <div class="time-box">
            <small>Current IN Time</small>
            <strong>${esc(Logic.formatDisplayTime(res.current_in_time))}</strong>
          </div>
          <div class="time-box">
            <small>Real Out Going Time</small>
            <strong>${esc(Logic.formatDisplayTime(res.real_out_time))}</strong>
          </div>
          <div class="time-box">
            <small>Current OUT Time</small>
            <strong>${esc(curOutDisp)}</strong>
          </div>
        </div>
        <div class="scan-card-lines">
          <div class="scan-card-lines-title">Today's Scan Sequence (1 by 1)</div>
          ${renderScanLines(res.scan_timeline)}
        </div>
      `;
      scanResultBox.classList.remove('hidden');
      renderTodayScannerTable();
    } finally {
      scanBusy = false;
      qrInput.value = '';
      if (!ownerUnlocked && document.getElementById('modalBackdrop').classList.contains('hidden')) {
        qrInput.focus();
      }
    }
  }

  document.getElementById('scanForm').addEventListener('submit', (e) => {
    e.preventDefault();
    handleQrScan(qrInput.value, 'BARCODE_QR_SCANNER');
  });

  // Supermarket USB 2D Barcode / QR Scanner seamless focus + Tab/Enter support
  qrInput.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && qrInput.value.trim()) {
      e.preventDefault();
      handleQrScan(qrInput.value, 'BARCODE_QR_SCANNER');
    }
  });

  document.addEventListener('keydown', (e) => {
    const ownerVisible = !document.getElementById('ownerSection').classList.contains('hidden');
    const modalVisible = !document.getElementById('modalBackdrop').classList.contains('hidden');
    if (ownerVisible || modalVisible) return;
    const tag = document.activeElement ? document.activeElement.tagName : '';
    if (document.activeElement === qrInput || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key.length === 1 || e.key === 'Enter') {
      qrInput.focus();
    }
  });

  // Camera auto-start, full-frame QR decoding & camera switcher
  let lastCamDecoded = '';
  let lastCamTime = 0;

  async function stopCamera() {
    cameraActive = false;
    document.getElementById('camPanel').classList.add('hidden');
    document.getElementById('toggleCamBtn').textContent = '📷 Open Camera';
    if (cameraInstance) {
      try {
        await cameraInstance.stop();
        cameraInstance.clear();
      } catch {}
      cameraInstance = null;
    }
  }

  async function startCamera(preferredDeviceId = null) {
    if (cameraInstance) {
      try {
        await cameraInstance.stop();
        cameraInstance.clear();
      } catch {}
      cameraInstance = null;
    }
    cameraActive = true;
    document.getElementById('camPanel').classList.remove('hidden');
    document.getElementById('toggleCamBtn').textContent = '✕ Hide Camera';
    document.getElementById('camHint').textContent = 'Hold QR code steady in front of camera...';

    const camSelect = document.getElementById('camSelect');
    const onDecoded = (decoded) => {
      const now = Date.now();
      if (decoded === lastCamDecoded && now - lastCamTime < 3500) return;
      lastCamDecoded = decoded;
      lastCamTime = now;
      handleQrScan(decoded, 'CAMERA_QR');
    };

    try {
      cameraInstance = new window.Html5Qrcode('qrReader', {
        experimentalFeatures: { useBarCodeDetectorIfSupported: true },
        verbose: false,
      });

      let cameraConfig = { facingMode: 'environment' };
      try {
        const devices = await window.Html5Qrcode.getCameras();
        if (devices && devices.length > 0) {
          camSelect.innerHTML = devices
            .map((d, idx) => `<option value="${esc(d.id)}">${esc(d.label || `Camera ${idx + 1}`)}</option>`)
            .join('');
          camSelect.classList.toggle('hidden', devices.length <= 1);

          if (preferredDeviceId) {
            camSelect.value = preferredDeviceId;
            cameraConfig = preferredDeviceId;
          } else {
            const backCam = devices.find((d) => /back|rear|environment/i.test(d.label || ''));
            const chosen = backCam || devices[0];
            camSelect.value = chosen.id;
            cameraConfig = chosen.id;
          }
        }
      } catch {
        // fallback to facingMode environment
      }

      const scanOpts = {
        fps: 15,
        disableFlip: false, // decode both normal and mirrored laptop webcams
      };

      try {
        await cameraInstance.start(cameraConfig, scanOpts, onDecoded, () => {});
      } catch {
        // Fallback if specific camera id or environment constraint fails
        await cameraInstance.start({ facingMode: 'user' }, scanOpts, onDecoded, () => {});
      }
    } catch (err) {
      cameraActive = false;
      document.getElementById('camHint').innerHTML = `<span style="color:#b91c1c;">Camera unavailable (${esc(err?.message || err)}). Use <strong>🖼️ Scan QR Image</strong> above or the Supermarket 2D Scanner box below.</span>`;
    }
  }

  document.getElementById('camSelect').addEventListener('change', (e) => {
    if (e.target.value) startCamera(e.target.value);
  });

  document.getElementById('scanImageFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const tempScanner = new window.Html5Qrcode('qrFileScratch', {
        experimentalFeatures: { useBarCodeDetectorIfSupported: true },
        verbose: false,
      });
      const decoded = await tempScanner.scanFile(file, false);
      handleQrScan(decoded, 'IMAGE_QR');
    } catch {
      showToast('Could not detect a QR code in that image.', 'err');
    } finally {
      e.target.value = '';
    }
  });

  document.getElementById('toggleCamBtn').addEventListener('click', async () => {
    if (cameraActive) {
      await stopCamera();
      qrInput.focus();
    } else {
      await startCamera();
    }
  });

  // ============ OWNER LOGIN (ONLY ADMIN / 13579 CAN VIEW 3-MONTH HISTORY) ============
  document.getElementById('ownerToggleBtn').addEventListener('click', () => {
    if (ownerUnlocked) {
      openOwnerSection();
      return;
    }
    openModal(
      'Owner Login (3-Month History & Staff)',
      `
      <form id="ownerLoginForm">
        <div class="form-group">
          <label>Username</label>
          <input id="olUser" required autocomplete="username" placeholder="owner" />
        </div>
        <div class="form-group">
          <label>Password</label>
          <input id="olPass" type="password" required autocomplete="current-password" placeholder="•••••" />
        </div>
        <p id="olErr" class="badge badge-red hidden" style="margin-bottom:10px; width:100%; justify-content:center;"></p>
        <button type="submit" class="btn btn-primary" style="width:100%;">Login as Owner</button>
      </form>
      `
    );
    setTimeout(() => document.getElementById('olUser').focus(), 40);
    document.getElementById('ownerLoginForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const u = document.getElementById('olUser').value.trim();
      const p = document.getElementById('olPass').value;
      const owner = Storage.getState().owner;
      if (u === owner.username && Storage.simpleHash(p) === owner.passwordHash) {
        ownerUnlocked = true;
        closeModal();
        openOwnerSection();
      } else {
        const err = document.getElementById('olErr');
        err.textContent = 'Invalid username or password.';
        err.classList.remove('hidden');
      }
    });
  });

  function openOwnerSection() {
    stopCamera();
    document.getElementById('scannerSection').classList.add('hidden');
    document.getElementById('ownerSection').classList.remove('hidden');
    document.getElementById('ownerLogoutBtn').classList.remove('hidden');
    document.getElementById('ownerToggleBtn').classList.add('hidden');
    document.getElementById('headerSub').textContent = 'Owner View — Staff & 3-Month History';
    switchOwnerTab(ownerTab);
  }

  function backToScanner() {
    document.getElementById('ownerSection').classList.add('hidden');
    document.getElementById('scannerSection').classList.remove('hidden');
    document.getElementById('headerSub').textContent = 'Staff QR IN / OUT Scanner';
    renderTodayScannerTable();
    startCamera();
    qrInput.focus();
  }

  document.getElementById('backToScannerBtn').addEventListener('click', backToScanner);
  document.getElementById('ownerLogoutBtn').addEventListener('click', () => {
    ownerUnlocked = false;
    document.getElementById('ownerLogoutBtn').classList.add('hidden');
    document.getElementById('ownerToggleBtn').classList.remove('hidden');
    backToScanner();
    showToast('Owner logged out.');
  });

  function switchOwnerTab(tab) {
    ownerTab = tab;
    document.querySelectorAll('.owner-tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.otab === tab);
    });
    if (tab === 'history') renderHistoryTab();
    else if (tab === 'staff') renderStaffTab();
    else if (tab === 'backup') renderBackupTab();
  }

  document.querySelectorAll('.owner-tab-btn').forEach((b) => {
    b.addEventListener('click', () => switchOwnerTab(b.dataset.otab));
  });

  // ============ OWNER TAB 1: 3-MONTH HISTORY + EXCEL/PDF ============
  let histStart = Logic.daysAgoStr(89);
  let histEnd = Logic.getLocalDate();
  let histStaff = '';

  function renderHistoryTab() {
    const state = Storage.getState();
    const rows = Logic.getHistoryRows(histStart, histEnd, histStaff);
    const staffOpts = state.staff.map((s) => `<option value="${s.id}" ${String(histStaff) === String(s.id) ? 'selected' : ''}>${esc(s.emp_id)} - ${esc(s.full_name)}</option>`).join('');

    const tbodyHtml = rows.length
      ? rows
          .map((r) => {
            const curOut = r.current_out === 'Working...' || r.current_out === '-'
              ? esc(r.current_out)
              : esc(Logic.formatDisplayTime(r.current_out));
            return `
              <tr>
                <td>${esc(r.date)}</td>
                <td><code>${esc(r.emp_id)}</code></td>
                <td><strong>${esc(r.full_name)}</strong></td>
                <td>${esc(Logic.formatDisplayTime(r.real_in))}</td>
                <td><strong>${esc(Logic.formatDisplayTime(r.current_in))}</strong></td>
                <td>${esc(Logic.formatDisplayTime(r.real_out))}</td>
                <td><strong>${curOut}</strong></td>
                <td>${renderScanLines(r.scan_timeline)}</td>
                <td>${esc(r.worked)}</td>
                <td>${renderStatusBadges(r)}</td>
              </tr>
            `;
          })
          .join('')
      : '<tr><td colspan="10" style="text-align:center;color:#64748b;">No attendance history found for this range.</td></tr>';

    document.getElementById('ownerTabContent').innerHTML = `
      <div class="card">
        <div class="card-header">
          <h3>3-Month Staff Attendance History (${rows.length} records)</h3>
          <div class="btn-row">
            <button id="hPresetToday" class="btn btn-outline btn-sm">Today</button>
            <button id="hPreset30" class="btn btn-outline btn-sm">30 Days</button>
            <button id="hPreset90" class="btn btn-secondary btn-sm">3 Months (90 Days)</button>
            <button id="hExcelBtn" class="btn btn-success btn-sm">📊 Excel</button>
            <button id="hPdfBtn" class="btn btn-danger btn-sm">📄 PDF</button>
          </div>
        </div>
        <div class="form-grid" style="margin-bottom:14px;">
          <div class="form-group"><label>From Date</label><input id="hStart" type="date" value="${esc(histStart)}" /></div>
          <div class="form-group"><label>To Date</label><input id="hEnd" type="date" value="${esc(histEnd)}" /></div>
          <div class="form-group"><label>Staff Filter</label><select id="hStaff"><option value="">All Staff</option>${staffOpts}</select></div>
          <div class="form-group" style="justify-content:flex-end;"><button id="hApplyBtn" class="btn btn-primary">Filter</button></div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Date</th><th>ID</th><th>Name</th><th>Real IN</th><th>Current IN</th><th>Real OUT</th><th>Current OUT</th><th>All Scan Times</th><th>Worked</th><th>Status (IN &amp; OUT Diff HH:MM:SS)</th></tr>
            </thead>
            <tbody>${tbodyHtml}</tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById('hPresetToday').addEventListener('click', () => { histStart = Logic.getLocalDate(); histEnd = histStart; renderHistoryTab(); });
    document.getElementById('hPreset30').addEventListener('click', () => { histStart = Logic.daysAgoStr(29); histEnd = Logic.getLocalDate(); renderHistoryTab(); });
    document.getElementById('hPreset90').addEventListener('click', () => { histStart = Logic.daysAgoStr(89); histEnd = Logic.getLocalDate(); renderHistoryTab(); });
    document.getElementById('hApplyBtn').addEventListener('click', () => {
      histStart = document.getElementById('hStart').value;
      histEnd = document.getElementById('hEnd').value;
      histStaff = document.getElementById('hStaff').value;
      renderHistoryTab();
    });
    document.getElementById('hExcelBtn').addEventListener('click', () => Logic.exportHistoryExcel(rows, histStart, histEnd));
    document.getElementById('hPdfBtn').addEventListener('click', () => Logic.exportHistoryPdf(rows, histStart, histEnd));
  }

  // ============ OWNER TAB 2: STAFF & QR ID CARDS ============
  function renderStaffTab() {
    const state = Storage.getState();
    const list = state.staff.slice().sort((a, b) => a.emp_id.localeCompare(b.emp_id));
    const rows = list.length
      ? list
          .map(
            (s) => `
          <tr>
            <td><code>${esc(s.emp_id)}</code></td>
            <td><strong>${esc(s.full_name)}</strong></td>
            <td>${esc(s.designation)}</td>
            <td>${esc(s.mobile)}</td>
            <td>${esc(Logic.formatDisplayTime(s.duty_start))} - ${esc(Logic.formatDisplayTime(s.duty_end))}</td>
            <td>${s.is_active ? '<span class="badge badge-green">Active</span>' : '<span class="badge badge-slate">Inactive</span>'}</td>
            <td>
              <div class="btn-row">
                <button class="btn btn-secondary btn-sm" data-card="${s.id}">🪪 QR Card</button>
                <button class="btn btn-outline btn-sm" data-edit="${s.id}">✏️ Edit</button>
              </div>
            </td>
          </tr>
        `
          )
          .join('')
      : '<tr><td colspan="7" style="text-align:center;color:#64748b;">No staff registered yet. Click "+ Add Staff" to create a Staff QR ID Card.</td></tr>';

    document.getElementById('ownerTabContent').innerHTML = `
      <div class="card">
        <div class="card-header">
          <h3>Staff &amp; QR ID Cards (${list.length})</h3>
          <div class="btn-row">
            <button id="dlAllPdfBtn" class="btn btn-success btn-sm">⬇️ Download All QR Cards (PDF)</button>
            <button id="printAllBtn" class="btn btn-outline btn-sm">🖨️ Print All QR Cards</button>
            <button id="addStaffBtn" class="btn btn-primary btn-sm">+ Add Staff</button>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Staff ID</th><th>Staff Name</th><th>Role</th><th>Mobile</th><th>Real Work &amp; Out Time</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById('addStaffBtn').addEventListener('click', () => openStaffModal(null));
    document.getElementById('dlAllPdfBtn').addEventListener('click', () => Logic.downloadAllIdCardsPdf(list.filter((s) => s.is_active), Storage.getState().settings.supermarket_name));
    document.getElementById('printAllBtn').addEventListener('click', () => printCards(list.filter((s) => s.is_active)));
    document.querySelectorAll('[data-edit]').forEach((b) => {
      b.addEventListener('click', () => {
        const st = state.staff.find((x) => x.id === Number(b.dataset.edit));
        if (st) openStaffModal(st);
      });
    });
    document.querySelectorAll('[data-card]').forEach((b) => {
      b.addEventListener('click', () => {
        const st = state.staff.find((x) => x.id === Number(b.dataset.card));
        if (st) openQrModal(st);
      });
    });
  }

  function openStaffModal(staff) {
    const state = Storage.getState();
    const isEdit = Boolean(staff);
    const nextId = `SM${String(state.staff.length + 1).padStart(3, '0')}`;
    openModal(
      isEdit ? `Edit Staff — ${staff.full_name}` : 'Add Staff & Generate QR Code',
      `
      <form id="stForm">
        <div class="form-grid">
          <div class="form-group"><label>Staff Name *</label><input id="stName" required value="${esc(staff?.full_name || '')}" placeholder="e.g. Karthik Raja" /></div>
          <div class="form-group"><label>Staff ID (Encoded in QR) *</label><input id="stId" required value="${esc(staff?.emp_id || nextId)}" style="text-transform:uppercase;" /></div>
          <div class="form-group"><label>Mobile Number</label><input id="stMob" value="${esc(staff?.mobile || '')}" placeholder="9876543210" /></div>
          <div class="form-group"><label>Designation *</label><input id="stRole" required value="${esc(staff?.designation || '')}" placeholder="Cashier / Helper" /></div>
          <div class="form-group"><label>Real Work Time (IN) *</label><input id="stIn" type="time" required value="${esc(staff?.duty_start || '09:00')}" /></div>
          <div class="form-group"><label>Real Out Going Time (OUT) *</label><input id="stOut" type="time" required value="${esc(staff?.duty_end || '21:00')}" /></div>
        </div>
        ${isEdit ? `<div class="form-group"><label style="display:flex;align-items:center;gap:8px;"><input id="stAct" type="checkbox" style="width:auto;" ${staff.is_active ? 'checked' : ''} /> Active Staff</label></div>` : ''}
        <div class="btn-row" style="justify-content:flex-end; margin-top:12px;">
          <button type="submit" class="btn btn-primary">${isEdit ? 'Save Staff' : 'Save & Create QR'}</button>
        </div>
      </form>
      `
    );

    document.getElementById('stForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const empId = document.getElementById('stId').value.trim().toUpperCase();
      const dup = state.staff.find((s) => s.emp_id.toUpperCase() === empId && (!isEdit || s.id !== staff.id));
      if (dup) {
        showToast(`Staff ID ${empId} already exists!`, 'err');
        return;
      }
      if (isEdit) {
        Object.assign(staff, {
          emp_id: empId,
          full_name: document.getElementById('stName').value.trim(),
          mobile: document.getElementById('stMob').value.trim(),
          designation: document.getElementById('stRole').value.trim(),
          duty_start: document.getElementById('stIn').value,
          duty_end: document.getElementById('stOut').value,
          is_active: document.getElementById('stAct').checked,
        });
      } else {
        state.staff.push({
          id: state.nextIds.staff++,
          emp_id: empId,
          full_name: document.getElementById('stName').value.trim(),
          mobile: document.getElementById('stMob').value.trim(),
          designation: document.getElementById('stRole').value.trim(),
          duty_start: document.getElementById('stIn').value,
          duty_end: document.getElementById('stOut').value,
          photo_data: '',
          is_active: true,
        });
      }
      await Storage.persist();
      closeModal();
      showToast('Staff saved!');
      renderStaffTab();
    });
  }

  function buildCardHtml(staff, shopName) {
    const qrUrl = Logic.makeQrDataUrl(staff.emp_id, 240);
    return `
      <div class="id-card-preview">
        <div class="id-card-top"><h4>${esc(shopName)}</h4><p style="font-size:0.72rem;">STAFF QR ATTENDANCE CARD</p></div>
        <div class="id-card-body">
          <div style="font-weight:800; font-size:1.1rem;">${esc(staff.full_name)}</div>
          <div style="color:#047857; font-weight:700; font-size:0.86rem;">ID: ${esc(staff.emp_id)} · ${esc(staff.designation)}</div>
          <div style="font-size:0.78rem; color:#475569; margin-top:4px;">Work Time: ${esc(Logic.formatDisplayTime(staff.duty_start))} - ${esc(Logic.formatDisplayTime(staff.duty_end))}</div>
          <div class="id-card-qr"><img src="${qrUrl}" alt="QR ${esc(staff.emp_id)}" /></div>
          <div style="font-size:0.72rem; color:#64748b;">Scan at counter for IN / OUT</div>
        </div>
      </div>
    `;
  }

  function printCards(list) {
    const shop = Storage.getState().settings.supermarket_name || 'SmartMart Supermarket';
    document.getElementById('printSheet').innerHTML = list.map((s) => buildCardHtml(s, shop)).join('');
    window.print();
  }

  function openQrModal(staff) {
    const shop = Storage.getState().settings.supermarket_name || 'SmartMart Supermarket';
    const qrUrl = Logic.makeQrDataUrl(staff.emp_id, 300);
    openModal(
      `QR ID Card — ${staff.emp_id}`,
      `
      ${buildCardHtml(staff, shop)}
      <div class="btn-row" style="justify-content:center; margin-top:16px;">
        <button id="mPrintBtn" class="btn btn-primary btn-sm">🖨️ Print</button>
        <button id="mPdfBtn" class="btn btn-success btn-sm">⬇️ PDF Card</button>
        <a href="${qrUrl}" download="${esc(staff.emp_id)}_QR.png" class="btn btn-outline btn-sm">⬇️ QR Image</a>
      </div>
      `
    );
    document.getElementById('mPrintBtn').addEventListener('click', () => printCards([staff]));
    document.getElementById('mPdfBtn').addEventListener('click', () => Logic.downloadIdCardPdf(staff, shop));
  }

  // ============ OWNER TAB 3: BACKUP & SETTINGS ============
  function renderBackupTab() {
    const state = Storage.getState();
    const s = state.settings;
    const bakRows = (state.auto_backups || [])
      .slice(0, 30)
      .map((b) => `<tr><td>${esc(b.created_at)}</td><td><span class="badge badge-green">${esc(b.backup_type)}</span></td><td>${b.staff_count} staff / ${b.log_count} scans</td><td><button class="btn btn-outline btn-sm" data-snap="${b.id}">Download</button></td></tr>`)
      .join('');

    document.getElementById('ownerTabContent').innerHTML = `
      <div class="card">
        <div class="card-header"><h3>Supermarket &amp; Scanner Settings</h3></div>
        <form id="setForm">
          <div class="form-grid">
            <div class="form-group"><label>Supermarket Name</label><input id="setShop" value="${esc(s.supermarket_name)}" /></div>
            <div class="form-group"><label>Late Grace Period (min)</label><input id="setGrace" type="number" min="0" value="${esc(s.grace_period_minutes)}" /></div>
            <div class="form-group"><label>Duplicate Scan Wait (sec)</label><input id="setInt" type="number" min="0" value="${esc(s.min_scan_interval_seconds)}" /></div>
          </div>
          <button type="submit" class="btn btn-primary btn-sm">Save Settings</button>
        </form>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3>3-Month Backup Storage</h3>
            <small style="color:#64748b;">Automatic daily backups are kept for 100+ days (3+ months) offline.</small>
          </div>
          <div class="btn-row">
            <button id="bSnapBtn" class="btn btn-secondary btn-sm">📸 Backup Now</button>
            <button id="bDlBtn" class="btn btn-success btn-sm">⬇️ Export Backup (.json)</button>
            <label class="btn btn-outline btn-sm" style="cursor:pointer;">⬆️ Restore (.json)<input id="bResInp" type="file" accept=".json" class="hidden" /></label>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Date &amp; Time</th><th>Type</th><th>Contents</th><th>Download</th></tr></thead>
            <tbody>${bakRows || '<tr><td colspan="4" style="text-align:center;color:#64748b;">No backups yet.</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById('setForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      s.supermarket_name = document.getElementById('setShop').value.trim() || 'SmartMart Supermarket';
      const gVal = document.getElementById('setGrace').value;
      const iVal = document.getElementById('setInt').value;
      s.grace_period_minutes = gVal === '' ? 10 : Math.max(0, Number(gVal));
      s.min_scan_interval_seconds = iVal === '' ? 0 : Math.max(0, Number(iVal));
      await Storage.persist();
      document.getElementById('shopTitle').textContent = s.supermarket_name;
      showToast('Settings saved!');
    });

    document.getElementById('bSnapBtn').addEventListener('click', async () => {
      await Storage.ensureDailyBackupSnapshot(true);
      showToast('3-Month snapshot created!');
      renderBackupTab();
    });

    document.getElementById('bDlBtn').addEventListener('click', downloadBackupJson);
    document.getElementById('bResInp').addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        await Storage.importBackupJson(await f.text());
        document.getElementById('shopTitle').textContent = Storage.getState().settings.supermarket_name;
        showToast('Backup restored!');
        renderBackupTab();
      } catch (err) {
        showToast(err.message, 'err');
      }
    });

    document.querySelectorAll('[data-snap]').forEach((b) => {
      b.addEventListener('click', () => {
        const snap = state.auto_backups.find((x) => x.id === Number(b.dataset.snap));
        if (!snap) return;
        const blob = new Blob([snap.payload_json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `smartmart_snapshot_${snap.backup_date}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      });
    });
  }

  // ============ BOOT ============
  (async function boot() {
    await Storage.init();
    document.getElementById('shopTitle').textContent = Storage.getState().settings.supermarket_name || 'SmartMart Supermarket';
    renderTodayScannerTable();
    startCamera();
    qrInput.focus();
  })();
})();
