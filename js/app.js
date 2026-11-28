(function () {
  const Storage = window.SmartStorage;
  const Logic = window.SmartLogic;

  let isOwnerLoggedIn = false;
  let activeTab = 'dashboard';
  let deferredInstallPrompt = null;
  let html5Camera = null;
  let cameraRunning = false;
  let audioCtx = null;

  const TAB_TITLES = {
    dashboard: ['Real-Time Attendance Dashboard', 'Staff IN/OUT timings, punctuality, and 3-month overview'],
    scanner: ['QR Code Attendance Scanner', 'Scan Staff QR ID Card — auto-detects IN / OUT and ON TIME / LATE'],
    staff: ['Staff Registration & QR ID Cards', 'Add staff, manage shift timings, and print/download QR ID cards'],
    attendance: ['3-Month Attendance History & Leaves', 'View 90+ days of IN/OUT timings, manual entries, and approved leaves'],
    reports: ['Attendance Reports (Excel & PDF)', 'Generate Daily, Weekly, Monthly, 3-Month, Late & Working Hours reports'],
    settings: ['3-Month Backups, Rules & Owner Setup', 'Download/restore 3-month JSON backups, configure grace period, and change password'],
  };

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
    window.__toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function avatarHtml(staff) {
    if (staff.photo_data) {
      return `<img class="avatar" src="${staff.photo_data}" alt="${esc(staff.full_name)}" />`;
    }
    const initials = String(staff.full_name || 'SM')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0].toUpperCase())
      .join('');
    return `<div class="avatar">${esc(initials || 'SM')}</div>`;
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

  // ============ PWA SERVICE WORKER & DOWNLOAD/INSTALL APP ============
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
  });

  async function handleDownloadAppClick() {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      if (choice && choice.outcome === 'accepted') {
        showToast('App installed! You can now open it offline from your device.');
      }
      deferredInstallPrompt = null;
      return;
    }

    const isFile = location.protocol === 'file:';
    openModal(
      'Download & Install Offline App',
      `
      <div style="display:flex; flex-direction:column; gap:12px;">
        <p style="font-size:0.92rem; color:#334155;">
          This app stores all Staff details, QR IN/OUT logs, and <strong>3-month daily backups</strong> directly on your device so it works <strong>100% offline</strong>.
        </p>

        <div style="background:#eff6ff; border:1px solid #bfdbfe; padding:12px; border-radius:10px; font-size:0.86rem;">
          <strong>1. Install as Real Desktop / Android App:</strong>
          <ul style="margin:6px 0 0 18px; line-height:1.6;">
            ${
              isFile
                ? `<li>In Chrome / Edge right now: click <strong>Menu (⋮ or …) → Cast, save, and share → Create shortcut / Install page as app</strong> (tick <em>Open as window</em>).</li>
                   <li>Or open the live GitHub Pages link over <strong>HTTPS</strong> and tap <strong>Download App</strong> for 1-click Android/Desktop PWA install.</li>`
                : `<li><strong>Android Chrome:</strong> Tap Browser Menu <strong>⋮ → Install app / Add to Home screen</strong>.</li>
                   <li><strong>Windows Chrome / Edge:</strong> Click the <strong>Install icon</strong> in the address bar or Menu → <strong>Install SmartMart QR Attendance App</strong>.</li>`
            }
          </ul>
        </div>

        <div style="background:#f8fafc; border:1px solid #e2e8f0; padding:12px; border-radius:10px; font-size:0.86rem;">
          <strong>2. Download Your 3-Month Data Backup File:</strong>
          <p style="margin:4px 0 10px; color:#475569;">Save a copy of all staff + IN/OUT history to your phone/PC/pendrive anytime.</p>
          <button type="button" id="modalDlBackupBtn" class="btn btn-success btn-sm">⬇️ Download Full 3-Month Backup (.json)</button>
        </div>
      </div>
      `
    );

    document.getElementById('modalDlBackupBtn')?.addEventListener('click', () => {
      triggerBackupJsonDownload();
    });
  }

  document.querySelectorAll('.js-download-app').forEach((btn) => {
    btn.addEventListener('click', handleDownloadAppClick);
  });

  function triggerBackupJsonDownload() {
    const json = Storage.exportBackupJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `smartmart_3month_backup_${Logic.getLocalDate()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('3-Month Backup JSON downloaded!');
  }

  // ============ AUDIO BEEP FEEDBACK ============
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
        osc.frequency.setValueAtTime(1174, audioCtx.currentTime + 0.09);
      } else if (kind === 'out') {
        osc.frequency.setValueAtTime(740, audioCtx.currentTime);
        osc.frequency.setValueAtTime(587, audioCtx.currentTime + 0.1);
      } else if (kind === 'warn') {
        osc.frequency.setValueAtTime(440, audioCtx.currentTime);
      } else {
        osc.frequency.setValueAtTime(260, audioCtx.currentTime);
      }
      gain.gain.setValueAtTime(0.14, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.24);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.25);
    } catch {}
  }

  async function stopCameraIfRunning() {
    cameraRunning = false;
    if (html5Camera) {
      try {
        await html5Camera.stop();
        html5Camera.clear();
      } catch {}
      html5Camera = null;
    }
  }

  // ============ NAVIGATION & AUTH ============
  window.switchTab = async function switchTab(tab) {
    await stopCameraIfRunning();
    activeTab = tab;
    document.querySelectorAll('.nav-btn, .mobile-nav button').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('hidden', p.id !== `tab-${tab}`);
    });
    const [t, sub] = TAB_TITLES[tab] || ['Dashboard', ''];
    document.getElementById('pageTitle').textContent = t;
    document.getElementById('pageSubtitle').textContent = sub;

    if (tab === 'dashboard') renderDashboard();
    else if (tab === 'scanner') renderScannerInto(document.getElementById('tab-scanner'));
    else if (tab === 'staff') renderStaff();
    else if (tab === 'attendance') renderAttendance();
    else if (tab === 'reports') renderReports();
    else if (tab === 'settings') renderSettings();
  };

  document.querySelectorAll('.nav-btn, .mobile-nav button').forEach((b) => {
    b.addEventListener('click', () => window.switchTab(b.dataset.tab));
  });

  function updateBranding() {
    const s = Storage.getState().settings;
    const name = s.supermarket_name || 'SmartMart Supermarket';
    document.getElementById('loginShopName').textContent = name;
    document.getElementById('loginShopSub').textContent = s.supermarket_subtitle || '';
    document.getElementById('brandTitle').textContent = name;
    document.getElementById('kioskShopTitle').textContent = name;
  }

  function showLoginScreen() {
    stopCameraIfRunning();
    isOwnerLoggedIn = false;
    sessionStorage.removeItem('sm_owner_unlocked');
    document.getElementById('appShell').classList.add('hidden');
    document.getElementById('kioskView').classList.add('hidden');
    document.getElementById('loginView').classList.remove('hidden');
  }

  function showOwnerApp() {
    isOwnerLoggedIn = true;
    sessionStorage.setItem('sm_owner_unlocked', '1');
    document.getElementById('loginView').classList.add('hidden');
    document.getElementById('kioskView').classList.add('hidden');
    document.getElementById('appShell').classList.remove('hidden');
    const mustChange = Storage.getState().owner.must_change_password;
    document.getElementById('defaultPassBanner').classList.toggle('hidden', !mustChange);
    window.switchTab('dashboard');
  }

  document.getElementById('loginForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const u = document.getElementById('loginUsername').value.trim();
    const p = document.getElementById('loginPassword').value;
    const owner = Storage.getState().owner;
    const errEl = document.getElementById('loginError');
    if (u === owner.username && Storage.simpleHash(p) === owner.passwordHash) {
      errEl.classList.add('hidden');
      showOwnerApp();
    } else {
      errEl.textContent = 'Invalid username or password.';
      errEl.classList.remove('hidden');
    }
  });

  document.getElementById('openKioskFromLogin').addEventListener('click', () => {
    document.getElementById('loginView').classList.add('hidden');
    document.getElementById('kioskView').classList.remove('hidden');
    renderScannerInto(document.getElementById('kioskScannerMount'));
  });

  document.getElementById('kioskBackBtn').addEventListener('click', showLoginScreen);
  document.getElementById('logoutBtn').addEventListener('click', showLoginScreen);
  document.getElementById('mobileLogoutBtn').addEventListener('click', showLoginScreen);

  // ============ 1. DASHBOARD ============
  function renderDashboard() {
    const snap = Logic.getDashboardSnapshot();
    const k = snap.kpis;

    const todayRows = snap.todayBoard
      .map((r) => {
        let stateBadge = '<span class="badge badge-red">ABSENT</span>';
        if (r.state === 'WORKING') stateBadge = '<span class="badge badge-blue">WORKING</span>';
        else if (r.state === 'CHECKED_OUT') stateBadge = '<span class="badge badge-green">CHECKED OUT</span>';
        else if (r.state === 'ON_LEAVE') stateBadge = '<span class="badge badge-slate">LEAVE</span>';

        let pBadge = '-';
        if (r.punctuality_status === 'ON TIME') pBadge = '<span class="badge badge-green">ON TIME</span>';
        else if (r.punctuality_status === 'LATE') pBadge = `<span class="badge badge-amber">LATE (${r.late_minutes}m)</span>`;

        return `
          <tr>
            <td>
              <div class="staff-cell">
                ${avatarHtml(r)}
                <div><strong>${esc(r.full_name)}</strong><br><small style="color:#64748b;">${esc(r.emp_id)} · ${esc(r.designation)}</small></div>
              </div>
            </td>
            <td>${esc(r.duty_start)}-${esc(r.duty_end)}</td>
            <td><strong>${esc(r.first_in || '-')}</strong></td>
            <td><strong>${esc(r.last_out || (r.state === 'WORKING' ? 'On Duty' : '-'))}</strong></td>
            <td>${Logic.formatMins(r.total_work_minutes)}</td>
            <td>${pBadge}</td>
            <td>${stateBadge}</td>
          </tr>
        `;
      })
      .join('');

    const recentRows = snap.recentScans
      .map((s) => {
        const tBadge = s.scan_type === 'IN' ? '<span class="badge badge-green">IN</span>' : '<span class="badge badge-blue">OUT</span>';
        const stBadge = s.status === 'LATE' ? `<span class="badge badge-amber">LATE (${s.late_minutes}m)</span>` : `<span class="badge badge-slate">${esc(s.status)}</span>`;
        return `
          <tr>
            <td><strong>${esc(s.scan_time)}</strong></td>
            <td>${esc(s.full_name)} <small>(${esc(s.emp_id)})</small></td>
            <td>${tBadge}</td>
            <td>${stBadge}</td>
          </tr>
        `;
      })
      .join('');

    const sumRows = snap.summaryRows
      .map(
        (m) => `
      <tr>
        <td><code>${esc(m.emp_id)}</code></td>
        <td><strong>${esc(m.full_name)}</strong></td>
        <td>${esc(m.designation)}</td>
        <td><span class="badge badge-green">${m.month_present} days</span></td>
        <td><span class="badge badge-amber">${m.month_late}</span></td>
        <td>${m.month_hours} hrs</td>
        <td><span class="badge badge-blue">${m.qtr_present} days</span></td>
        <td>${m.qtr_hours} hrs</td>
      </tr>
    `
      )
      .join('');

    document.getElementById('tab-dashboard').innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">Total Staff</div><div class="kpi-value">${k.total_staff}</div></div>
        <div class="kpi-card green"><div class="kpi-label">Present Today</div><div class="kpi-value">${k.present_staff}</div></div>
        <div class="kpi-card red"><div class="kpi-label">Absent Today</div><div class="kpi-value">${k.absent_staff}</div></div>
        <div class="kpi-card amber"><div class="kpi-label">Late Staff</div><div class="kpi-value">${k.late_staff}</div></div>
        <div class="kpi-card indigo"><div class="kpi-label">Currently Working</div><div class="kpi-value">${k.currently_working}</div></div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <h3>Today's Staff IN / OUT Timings (${esc(snap.today)})</h3>
            <button class="btn btn-primary btn-sm" onclick="window.switchTab('scanner')">📷 Scan QR</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Staff</th><th>Shift</th><th>First IN</th><th>Last OUT</th><th>Hours</th><th>Punctuality</th><th>Status</th></tr></thead>
              <tbody>${todayRows || '<tr><td colspan="7" style="text-align:center;color:#64748b;">No staff added yet. Go to Staff & QR IDs to register staff.</td></tr>'}</tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <h3>Recent QR Scans Today</h3>
            <button class="btn btn-outline btn-sm" onclick="window.switchTab('attendance')">3-Month History →</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Time</th><th>Staff</th><th>IN/OUT</th><th>Status</th></tr></thead>
              <tbody>${recentRows || '<tr><td colspan="4" style="text-align:center;color:#64748b;">No scans today yet.</td></tr>'}</tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3>Monthly &amp; 3-Month (90-Day) Attendance Summary</h3>
          <button class="btn btn-secondary btn-sm" onclick="window.switchTab('settings')">💾 Backup Data</button>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Emp ID</th><th>Staff Name</th><th>Role</th><th>This Month Present</th><th>This Month Late</th><th>This Month Hours</th><th>3-Month Present</th><th>3-Month Hours</th></tr></thead>
            <tbody>${sumRows || '<tr><td colspan="8" style="text-align:center;color:#64748b;">No active staff registered.</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  // ============ 2. QR SCANNER (USB 2D + CAMERA) ============
  function renderScannerInto(container) {
    const state = Storage.getState();
    const settings = state.settings;
    const pinRequired = Boolean(settings.scanner_pin && settings.scanner_pin.trim());

    container.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h3>Scan Staff QR ID Card (Auto IN / OUT)</h3>
            <div id="scLiveClock" class="scanner-clock"></div>
          </div>
          <div class="btn-row">
            <button type="button" id="scModeUsb" class="btn btn-primary btn-sm">🔫 2D USB Scanner</button>
            <button type="button" id="scModeCam" class="btn btn-secondary btn-sm">📷 Camera Scan</button>
          </div>
        </div>

        <div id="scPinWrap" class="form-group ${pinRequired ? '' : 'hidden'}" style="max-width:260px;">
          <label>Kiosk PIN</label>
          <input id="scPinInput" type="password" placeholder="Enter Scanner PIN" />
        </div>

        <div id="scUsbPanel">
          <form id="scForm" style="display:flex; gap:10px; flex-wrap:wrap;">
            <input id="scQrInput" type="text" autofocus autocomplete="off"
              placeholder="Scan Staff QR ID Card (or enter Employee ID like SM001 + Enter)"
              style="flex:1; min-width:230px; font-size:1.1rem; padding:13px; font-weight:700; border:2px solid #2563eb;" />
            <button type="submit" class="btn btn-primary" style="min-width:140px;">Mark IN / OUT</button>
          </form>
          <p style="margin-top:8px; font-size:0.82rem; color:#475569;">
            💡 First scan = <strong>IN</strong>, second valid scan = <strong>OUT</strong>, third scan = <strong>IN</strong>. Duplicate scans within <strong>${esc(settings.min_scan_interval_seconds)}s</strong> are blocked automatically.
          </p>
        </div>

        <div id="scCamPanel" class="hidden" style="margin-top:12px;">
          <div id="scQrReader" style="max-width:400px; margin:0 auto; border-radius:12px; overflow:hidden;"></div>
          <p id="scCamHint" style="text-align:center; font-size:0.82rem; color:#475569; margin-top:8px;">
            Point your mobile/laptop camera at the staff QR ID card.
          </p>
        </div>

        <div id="scBanner" class="scan-result-banner hidden"></div>
      </div>

      <div class="card">
        <div class="card-header"><h3>Today's Recent QR Scans</h3></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Time</th><th>Staff</th><th>Emp ID</th><th>IN / OUT</th><th>Status</th></tr></thead>
            <tbody id="scRecentBody"></tbody>
          </table>
        </div>
      </div>
    `;

    const clockEl = container.querySelector('#scLiveClock');
    const tickClock = () => {
      if (!document.body.contains(clockEl)) return;
      clockEl.textContent = new Date().toLocaleTimeString('en-IN', { hour12: true });
    };
    tickClock();
    clearInterval(window.__scClockTimer);
    window.__scClockTimer = setInterval(tickClock, 1000);

    const qrInput = container.querySelector('#scQrInput');
    const pinInput = container.querySelector('#scPinInput');
    const banner = container.querySelector('#scBanner');
    const recentBody = container.querySelector('#scRecentBody');

    function refreshScannerRecent() {
      const snap = Logic.getDashboardSnapshot();
      recentBody.innerHTML = snap.recentScans.length
        ? snap.recentScans
            .map((s) => {
              const aBadge = s.scan_type === 'IN' ? '<span class="badge badge-green">IN</span>' : '<span class="badge badge-blue">OUT</span>';
              let sBadge = `<span class="badge badge-slate">${esc(s.status)}</span>`;
              if (s.status === 'ON TIME') sBadge = '<span class="badge badge-green">ON TIME</span>';
              if (s.status === 'LATE') sBadge = `<span class="badge badge-amber">LATE (${s.late_minutes}m)</span>`;
              if (s.status === 'EARLY OUT') sBadge = '<span class="badge badge-amber">EARLY OUT</span>';
              return `<tr><td><strong>${esc(s.scan_time)}</strong></td><td>${esc(s.full_name)}</td><td><code>${esc(s.emp_id)}</code></td><td>${aBadge}</td><td>${sBadge}</td></tr>`;
            })
            .join('')
        : '<tr><td colspan="5" style="text-align:center;color:#64748b;">Waiting for today\'s QR scans...</td></tr>';
    }
    refreshScannerRecent();

    let busy = false;
    async function handleScan(code, source) {
      if (busy || !String(code || '').trim()) return;
      if (pinRequired && pinInput.value.trim() !== settings.scanner_pin.trim()) {
        playTone('err');
        banner.className = 'scan-result-banner error';
        banner.innerHTML = '<div><strong>Invalid Kiosk PIN!</strong> Enter the correct scanner PIN first.</div>';
        banner.classList.remove('hidden');
        return;
      }
      busy = true;
      try {
        const res = await Logic.processQrScan(code, { source });
        if (!res.ok) {
          playTone(res.duplicate ? 'warn' : 'err');
          banner.className = `scan-result-banner ${res.duplicate ? 'warning' : 'error'}`;
          banner.innerHTML = `<div><strong>${res.duplicate ? 'Duplicate Scan Ignored' : 'Scan Not Accepted'}</strong><div>${esc(res.message)}</div></div>`;
          banner.classList.remove('hidden');
        } else {
          playTone(res.scan_type === 'IN' ? 'in' : 'out');
          const st = res.staff;
          const note =
            res.scan_type === 'IN'
              ? `Status: <strong>${esc(res.status)}</strong>${res.late_minutes > 0 ? ` (${res.late_minutes} min late)` : ''}`
              : `Session: <strong>${res.session_minutes} min</strong> | Today Worked: <strong>${Logic.formatMins(res.total_work_minutes)}</strong>`;
          banner.className = `scan-result-banner ${res.status === 'LATE' ? 'warning' : 'success'}`;
          banner.innerHTML = `
            ${avatarHtml(st)}
            <div>
              <div style="font-size:1.2rem; font-weight:800;">${esc(st.full_name)} — CHECKED ${esc(res.scan_type)}</div>
              <div>ID: <strong>${esc(st.emp_id)}</strong> · ${esc(st.designation)} · Time: <strong>${esc(res.scan_time)}</strong></div>
              <div style="margin-top:3px;">${note}</div>
            </div>
          `;
          banner.classList.remove('hidden');
          refreshScannerRecent();
        }
      } finally {
        busy = false;
        qrInput.value = '';
        if (!cameraRunning) qrInput.focus();
      }
    }

    container.querySelector('#scForm').addEventListener('submit', (e) => {
      e.preventDefault();
      handleScan(qrInput.value, 'QR_SCAN');
    });

    container.querySelector('#scModeCam').addEventListener('click', async () => {
      if (cameraRunning) return;
      cameraRunning = true;
      container.querySelector('#scUsbPanel').classList.add('hidden');
      container.querySelector('#scCamPanel').classList.remove('hidden');
      container.querySelector('#scModeCam').classList.replace('btn-secondary', 'btn-primary');
      container.querySelector('#scModeUsb').classList.replace('btn-primary', 'btn-secondary');
      try {
        html5Camera = new window.Html5Qrcode('scQrReader');
        let lastCode = '';
        let lastTime = 0;
        await html5Camera.start(
          { facingMode: 'environment' },
          { fps: 10, qrbox: { width: 230, height: 230 } },
          (decoded) => {
            const now = Date.now();
            if (decoded === lastCode && now - lastTime < 3500) return;
            lastCode = decoded;
            lastTime = now;
            handleScan(decoded, 'CAMERA_QR');
          },
          () => {}
        );
      } catch (err) {
        container.querySelector('#scCamHint').innerHTML = `<span style="color:#b91c1c;">Camera unavailable (${esc(err?.message || err)}). USB 2D Barcode/QR Scanner works directly in 2D USB Scanner mode even offline!</span>`;
      }
    });

    container.querySelector('#scModeUsb').addEventListener('click', async () => {
      await stopCameraIfRunning();
      container.querySelector('#scCamPanel').classList.add('hidden');
      container.querySelector('#scUsbPanel').classList.remove('hidden');
      container.querySelector('#scModeUsb').classList.replace('btn-secondary', 'btn-primary');
      container.querySelector('#scModeCam').classList.replace('btn-primary', 'btn-secondary');
      qrInput.focus();
    });

    setTimeout(() => qrInput.focus(), 50);
  }

  // ============ 3. STAFF & QR ID CARDS (NO SALARY) ============
  let staffSearch = '';
  let showInactive = false;

  function renderStaff() {
    const state = Storage.getState();
    const q = staffSearch.toLowerCase();
    const list = state.staff
      .filter((s) => (showInactive || s.is_active))
      .filter((s) => !q || s.full_name.toLowerCase().includes(q) || s.emp_id.toLowerCase().includes(q) || s.designation.toLowerCase().includes(q) || s.mobile.includes(q))
      .sort((a, b) => a.emp_id.localeCompare(b.emp_id));

    const rows = list
      .map(
        (s) => `
      <tr>
        <td><div class="staff-cell">${avatarHtml(s)}<div><strong>${esc(s.full_name)}</strong><br><small style="color:#64748b;">Joined: ${esc(s.joining_date)}</small></div></div></td>
        <td><code>${esc(s.emp_id)}</code></td>
        <td>${esc(s.designation)}</td>
        <td>${esc(s.mobile)}</td>
        <td>${esc(s.duty_start)} - ${esc(s.duty_end)}</td>
        <td>${s.is_active ? '<span class="badge badge-green">Active</span>' : '<span class="badge badge-slate">Inactive</span>'}</td>
        <td>
          <div class="btn-row">
            <button class="btn btn-secondary btn-sm" data-idcard="${s.id}">🪪 QR ID Card</button>
            <button class="btn btn-outline btn-sm" data-edit="${s.id}">✏️ Edit</button>
          </div>
        </td>
      </tr>
    `
      )
      .join('');

    const el = document.getElementById('tab-staff');
    el.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h3>Staff Directory (${list.length})</h3>
          <div class="btn-row">
            <button id="printAllCardsBtn" class="btn btn-outline btn-sm">🖨️ Print All ID Cards</button>
            <button id="addStaffBtn" class="btn btn-primary btn-sm">+ Register New Staff</button>
          </div>
        </div>
        <div class="btn-row" style="margin-bottom:14px;">
          <input id="staffSearchInp" type="search" value="${esc(staffSearch)}" placeholder="Search Name, Emp ID, Designation, Mobile..." style="max-width:340px;" />
          <label style="display:flex; align-items:center; gap:6px; font-size:0.86rem; cursor:pointer;">
            <input id="showInactiveChk" type="checkbox" style="width:auto;" ${showInactive ? 'checked' : ''} /> Show Inactive
          </label>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Staff Name</th><th>Emp ID</th><th>Designation</th><th>Mobile</th><th>Duty Shift</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>${rows || '<tr><td colspan="7" style="text-align:center;color:#64748b;">No staff registered yet. Click "+ Register New Staff".</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById('addStaffBtn').addEventListener('click', () => openStaffModal(null));
    document.getElementById('printAllCardsBtn').addEventListener('click', () => printIdCards(state.staff.filter((s) => s.is_active)));
    document.getElementById('staffSearchInp').addEventListener('input', (e) => {
      staffSearch = e.target.value;
      renderStaff();
    });
    document.getElementById('showInactiveChk').addEventListener('change', (e) => {
      showInactive = e.target.checked;
      renderStaff();
    });
    el.querySelectorAll('[data-edit]').forEach((b) => {
      b.addEventListener('click', () => {
        const st = state.staff.find((x) => x.id === Number(b.dataset.edit));
        if (st) openStaffModal(st);
      });
    });
    el.querySelectorAll('[data-idcard]').forEach((b) => {
      b.addEventListener('click', () => {
        const st = state.staff.find((x) => x.id === Number(b.dataset.idcard));
        if (st) openIdCardModal(st);
      });
    });
  }

  function resizePhoto(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const max = 320;
          const scale = Math.min(1, max / Math.max(img.width, img.height));
          const c = document.createElement('canvas');
          c.width = Math.round(img.width * scale);
          c.height = Math.round(img.height * scale);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          resolve(c.toDataURL('image/jpeg', 0.82));
        };
        img.onerror = reject;
        img.src = reader.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  function openStaffModal(staff) {
    const state = Storage.getState();
    const isEdit = Boolean(staff);
    const suggestedId = `SM${String(state.staff.length + 1).padStart(3, '0')}`;
    let pendingPhoto = staff ? staff.photo_data || '' : '';

    openModal(
      isEdit ? `Edit Staff — ${staff.full_name}` : 'Register New Staff Member',
      `
      <form id="staffForm">
        <div class="form-grid">
          <div class="form-group"><label>Staff Name *</label><input id="sfName" required value="${esc(staff?.full_name || '')}" placeholder="e.g. Karthik Raja" /></div>
          <div class="form-group"><label>Unique Employee ID *</label><input id="sfEmpId" required value="${esc(staff?.emp_id || suggestedId)}" style="text-transform:uppercase;" /></div>
          <div class="form-group"><label>Mobile Number *</label><input id="sfMobile" required value="${esc(staff?.mobile || '')}" placeholder="9876543210" /></div>
          <div class="form-group"><label>Designation *</label><input id="sfDesig" required value="${esc(staff?.designation || '')}" placeholder="Cashier / Billing / Helper" /></div>
          <div class="form-group"><label>Joining Date *</label><input id="sfJoin" type="date" required value="${esc(staff?.joining_date || Logic.getLocalDate())}" /></div>
          <div class="form-group"><label>Duty Start Time *</label><input id="sfStart" type="time" required value="${esc(staff?.duty_start || '09:00')}" /></div>
          <div class="form-group"><label>Duty End Time *</label><input id="sfEnd" type="time" required value="${esc(staff?.duty_end || '21:00')}" /></div>
          <div class="form-group"><label>Staff Photo (Optional)</label><input id="sfPhoto" type="file" accept="image/*" /></div>
        </div>
        ${
          isEdit
            ? `<div class="form-group"><label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input id="sfActive" type="checkbox" style="width:auto;" ${staff.is_active ? 'checked' : ''} /> Active Staff</label></div>`
            : ''
        }
        <div class="btn-row" style="justify-content:flex-end; margin-top:12px;">
          <button type="button" class="btn btn-outline" id="sfCancel">Cancel</button>
          <button type="submit" class="btn btn-primary">${isEdit ? 'Save Changes' : 'Register & Generate QR'}</button>
        </div>
      </form>
      `
    );

    document.getElementById('sfCancel').addEventListener('click', closeModal);
    document.getElementById('sfPhoto').addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      pendingPhoto = await resizePhoto(f);
      showToast('Photo ready!', 'info');
    });

    document.getElementById('staffForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const empId = document.getElementById('sfEmpId').value.trim().toUpperCase();
      const dup = state.staff.find((s) => s.emp_id.toUpperCase() === empId && (!isEdit || s.id !== staff.id));
      if (dup) {
        showToast(`Employee ID ${empId} already exists!`, 'err');
        return;
      }
      const now = Logic.getLocalDateTime();
      if (isEdit) {
        Object.assign(staff, {
          emp_id: empId,
          full_name: document.getElementById('sfName').value.trim(),
          mobile: document.getElementById('sfMobile').value.trim(),
          designation: document.getElementById('sfDesig').value.trim(),
          joining_date: document.getElementById('sfJoin').value,
          duty_start: document.getElementById('sfStart').value,
          duty_end: document.getElementById('sfEnd').value,
          photo_data: pendingPhoto,
          is_active: document.getElementById('sfActive').checked,
          updated_at: now,
        });
        showToast('Staff updated!');
      } else {
        state.staff.push({
          id: state.nextIds.staff++,
          emp_id: empId,
          full_name: document.getElementById('sfName').value.trim(),
          mobile: document.getElementById('sfMobile').value.trim(),
          designation: document.getElementById('sfDesig').value.trim(),
          joining_date: document.getElementById('sfJoin').value,
          duty_start: document.getElementById('sfStart').value,
          duty_end: document.getElementById('sfEnd').value,
          photo_data: pendingPhoto,
          is_active: true,
          created_at: now,
          updated_at: now,
        });
        showToast('Staff registered & QR generated!');
      }
      await Storage.persist();
      closeModal();
      renderStaff();
    });
  }

  function buildIdCardHtml(staff, shopName) {
    const qrUrl = Logic.makeQrDataUrl(staff.emp_id, 220);
    const initials = String(staff.full_name || 'SM').split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join('');
    const photo = staff.photo_data
      ? `<img class="id-card-photo" src="${staff.photo_data}" alt="${esc(staff.full_name)}" />`
      : `<div class="id-card-photo">${esc(initials)}</div>`;
    return `
      <div class="id-card-preview">
        <div class="id-card-top"><h4>${esc(shopName)}</h4><p>STAFF IDENTITY &amp; QR CARD</p></div>
        <div class="id-card-body">
          ${photo}
          <div style="font-weight:800; font-size:1.06rem;">${esc(staff.full_name)}</div>
          <div style="color:#1d4ed8; font-weight:700; font-size:0.86rem;">${esc(staff.designation)}</div>
          <div style="margin:6px auto; display:inline-block; background:#eff6ff; color:#1e40af; font-weight:800; padding:3px 12px; border-radius:999px; font-size:0.84rem;">ID: ${esc(staff.emp_id)}</div>
          <div style="font-size:0.78rem; color:#475569;">Duty: ${esc(staff.duty_start)} - ${esc(staff.duty_end)}</div>
          <div class="id-card-qr"><img src="${qrUrl}" alt="QR ${esc(staff.emp_id)}" /></div>
          <div style="font-size:0.72rem; color:#64748b;">Scan at counter for IN / OUT attendance</div>
        </div>
      </div>
    `;
  }

  function printIdCards(list) {
    const shopName = Storage.getState().settings.supermarket_name || 'SmartMart Supermarket';
    const sheet = document.getElementById('printSheet');
    sheet.innerHTML = list.map((s) => buildIdCardHtml(s, shopName)).join('');
    window.print();
  }

  function openIdCardModal(staff) {
    const shopName = Storage.getState().settings.supermarket_name || 'SmartMart Supermarket';
    const qrUrl = Logic.makeQrDataUrl(staff.emp_id, 300);
    openModal(
      `QR ID Card — ${staff.emp_id}`,
      `
      ${buildIdCardHtml(staff, shopName)}
      <div class="btn-row" style="justify-content:center; margin-top:16px;">
        <button type="button" id="cardPrintBtn" class="btn btn-primary btn-sm">🖨️ Print Card</button>
        <button type="button" id="cardPdfBtn" class="btn btn-success btn-sm">⬇️ Download PDF Card</button>
        <a href="${qrUrl}" download="${esc(staff.emp_id)}_QR.png" class="btn btn-outline btn-sm">⬇️ Download QR PNG</a>
      </div>
      `
    );
    document.getElementById('cardPrintBtn').addEventListener('click', () => printIdCards([staff]));
    document.getElementById('cardPdfBtn').addEventListener('click', () => Logic.downloadIdCardPdf(staff, shopName));
  }

  // ============ 4. 3-MONTH ATTENDANCE HISTORY & LEAVES ============
  let attStart = Logic.daysAgoStr(89); // Default full 3 months view!
  let attEnd = Logic.getLocalDate();
  let attStaffFilter = '';

  function renderAttendance() {
    const state = Storage.getState();
    const staffById = new Map(state.staff.map((s) => [s.id, s]));
    const sid = attStaffFilter ? Number(attStaffFilter) : null;

    const dailyRecs = state.daily_attendance
      .filter((d) => d.work_date >= attStart && d.work_date <= attEnd && (!sid || d.staff_id === sid))
      .sort((a, b) => (b.work_date === a.work_date ? a.emp_id.localeCompare(b.emp_id) : b.work_date.localeCompare(a.work_date)));

    const rawLogs = state.attendance_logs
      .filter((l) => l.scan_date >= attStart && l.scan_date <= attEnd && (!sid || l.staff_id === sid))
      .sort((a, b) => (b.scan_datetime === a.scan_datetime ? b.id - a.id : b.scan_datetime.localeCompare(a.scan_datetime)))
      .slice(0, 300);

    const dailyHtml = dailyRecs
      .map((r) => {
        const st = staffById.get(r.staff_id);
        const pBadge = r.punctuality_status === 'LATE' ? `<span class="badge badge-amber">LATE (${r.late_minutes}m)</span>` : '<span class="badge badge-green">ON TIME</span>';
        return `<tr><td>${esc(r.work_date)}</td><td><strong>${esc(st ? st.full_name : r.emp_id)}</strong> <small>(${esc(r.emp_id)})</small></td><td>${esc(r.first_in || '-')}</td><td>${esc(r.last_out || (r.currently_in ? 'Working' : '-'))}</td><td>${Logic.formatMins(r.total_work_minutes)}</td><td>${pBadge}</td></tr>`;
      })
      .join('');

    const logsHtml = rawLogs
      .map((l) => {
        const st = staffById.get(l.staff_id);
        return `<tr><td>${esc(l.scan_date)} ${esc(l.scan_time)}</td><td>${esc(st ? st.full_name : l.emp_id)} (${esc(l.emp_id)})</td><td><span class="badge ${l.scan_type === 'IN' ? 'badge-green' : 'badge-blue'}">${esc(l.scan_type)}</span></td><td>${esc(l.status)}</td><td><button class="btn btn-outline btn-sm" data-del-log="${l.id}">Delete</button></td></tr>`;
      })
      .join('');

    const leavesHtml = state.approved_leaves
      .slice()
      .sort((a, b) => b.leave_date.localeCompare(a.leave_date))
      .slice(0, 50)
      .map((lv) => {
        const st = staffById.get(lv.staff_id);
        return `<tr><td>${esc(lv.leave_date)}</td><td>${esc(st ? st.full_name : '')} (${esc(st ? st.emp_id : '')})</td><td><span class="badge badge-blue">${esc(lv.leave_type)}</span></td><td>${esc(lv.reason || '-')}</td><td><button class="btn btn-outline btn-sm" data-del-leave="${lv.id}">Remove</button></td></tr>`;
      })
      .join('');

    const opts = state.staff.map((s) => `<option value="${s.id}" ${String(attStaffFilter) === String(s.id) ? 'selected' : ''}>${esc(s.emp_id)} - ${esc(s.full_name)}</option>`).join('');

    const el = document.getElementById('tab-attendance');
    el.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h3>3-Month Staff IN / OUT History</h3>
          <div class="btn-row">
            <button id="presetToday" class="btn btn-outline btn-sm">Today</button>
            <button id="preset7" class="btn btn-outline btn-sm">7 Days</button>
            <button id="preset30" class="btn btn-outline btn-sm">30 Days</button>
            <button id="preset90" class="btn btn-secondary btn-sm">3 Months (90 Days)</button>
            <button id="manualAttBtn" class="btn btn-primary btn-sm">+ Manual IN/OUT</button>
            <button id="addLeaveBtn" class="btn btn-success btn-sm">+ Approve Leave</button>
          </div>
        </div>
        <div class="form-grid">
          <div class="form-group"><label>From Date</label><input id="attStart" type="date" value="${esc(attStart)}" /></div>
          <div class="form-group"><label>To Date</label><input id="attEnd" type="date" value="${esc(attEnd)}" /></div>
          <div class="form-group"><label>Staff</label><select id="attStaff"><option value="">All Staff</option>${opts}</select></div>
          <div class="form-group" style="justify-content:flex-end;"><button id="attApplyBtn" class="btn btn-primary">Filter Logs</button></div>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h3>Daily IN / OUT &amp; Working Hours (${dailyRecs.length} records)</h3></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Date</th><th>Staff</th><th>First IN</th><th>Last OUT</th><th>Total Hours</th><th>Punctuality</th></tr></thead>
            <tbody>${dailyHtml || '<tr><td colspan="6" style="text-align:center;color:#64748b;">No attendance logs in this range.</td></tr>'}</tbody>
          </table>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header"><h3>Detailed Scan Log</h3></div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Date &amp; Time</th><th>Staff</th><th>IN/OUT</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>${logsHtml || '<tr><td colspan="5" style="text-align:center;color:#64748b;">No scan logs.</td></tr>'}</tbody>
            </table>
          </div>
        </div>
        <div class="card">
          <div class="card-header"><h3>Approved Leaves</h3></div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Date</th><th>Staff</th><th>Type</th><th>Reason</th><th>Action</th></tr></thead>
              <tbody>${leavesHtml || '<tr><td colspan="5" style="text-align:center;color:#64748b;">No leaves recorded.</td></tr>'}</tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    const applyRange = (days) => {
      attStart = Logic.daysAgoStr(days);
      attEnd = Logic.getLocalDate();
      renderAttendance();
    };
    document.getElementById('presetToday').addEventListener('click', () => applyRange(0));
    document.getElementById('preset7').addEventListener('click', () => applyRange(6));
    document.getElementById('preset30').addEventListener('click', () => applyRange(29));
    document.getElementById('preset90').addEventListener('click', () => applyRange(89));
    document.getElementById('attApplyBtn').addEventListener('click', () => {
      attStart = document.getElementById('attStart').value;
      attEnd = document.getElementById('attEnd').value;
      attStaffFilter = document.getElementById('attStaff').value;
      renderAttendance();
    });

    document.getElementById('manualAttBtn').addEventListener('click', () => {
      const activeOpts = state.staff.filter((s) => s.is_active).map((s) => `<option value="${s.id}">${esc(s.emp_id)} - ${esc(s.full_name)}</option>`).join('');
      openModal('Manual IN / OUT Entry', `
        <form id="manForm">
          <div class="form-group"><label>Staff</label><select id="mStaff" required>${activeOpts}</select></div>
          <div class="form-grid">
            <div class="form-group"><label>Date</label><input id="mDate" type="date" required value="${Logic.getLocalDate()}" /></div>
            <div class="form-group"><label>Time</label><input id="mTime" type="time" required value="09:00" /></div>
            <div class="form-group"><label>Type</label><select id="mType"><option value="IN">IN</option><option value="OUT">OUT</option></select></div>
          </div>
          <div class="form-group"><label>Note</label><input id="mNote" placeholder="e.g. Forgot QR ID card" /></div>
          <button type="submit" class="btn btn-primary">Save Entry</button>
        </form>
      `);
      document.getElementById('manForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        await Logic.addManualAttendance({
          staffId: document.getElementById('mStaff').value,
          scanDate: document.getElementById('mDate').value,
          scanTime: document.getElementById('mTime').value,
          scanType: document.getElementById('mType').value,
          note: document.getElementById('mNote').value,
        });
        closeModal();
        showToast('Manual IN/OUT saved!');
        renderAttendance();
      });
    });

    document.getElementById('addLeaveBtn').addEventListener('click', () => {
      const activeOpts = state.staff.filter((s) => s.is_active).map((s) => `<option value="${s.id}">${esc(s.emp_id)} - ${esc(s.full_name)}</option>`).join('');
      openModal('Approve Staff Leave', `
        <form id="lvForm">
          <div class="form-group"><label>Staff</label><select id="lStaff" required>${activeOpts}</select></div>
          <div class="form-grid">
            <div class="form-group"><label>Leave Date</label><input id="lDate" type="date" required value="${Logic.getLocalDate()}" /></div>
            <div class="form-group"><label>Type</label><select id="lType"><option value="PAID">Approved Leave</option><option value="WEEKLY_OFF">Weekly Off</option><option value="MEDICAL">Medical Leave</option></select></div>
          </div>
          <div class="form-group"><label>Reason</label><input id="lReason" placeholder="Optional reason" /></div>
          <button type="submit" class="btn btn-primary">Approve Leave</button>
        </form>
      `);
      document.getElementById('lvForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const sidVal = Number(document.getElementById('lStaff').value);
        const dtVal = document.getElementById('lDate').value;
        state.approved_leaves = state.approved_leaves.filter((x) => !(x.staff_id === sidVal && x.leave_date === dtVal));
        state.approved_leaves.push({
          id: state.nextIds.leaves++,
          staff_id: sidVal,
          leave_date: dtVal,
          leave_type: document.getElementById('lType').value,
          reason: document.getElementById('lReason').value,
        });
        await Storage.persist();
        closeModal();
        showToast('Leave approved!');
        renderAttendance();
      });
    });

    el.querySelectorAll('[data-del-log]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!confirm('Delete this scan log entry?')) return;
        await Logic.deleteAttendanceLog(b.dataset.delLog);
        showToast('Scan log removed.');
        renderAttendance();
      });
    });

    el.querySelectorAll('[data-del-leave]').forEach((b) => {
      b.addEventListener('click', async () => {
        state.approved_leaves = state.approved_leaves.filter((l) => l.id !== Number(b.dataset.delLeave));
        await Storage.persist();
        showToast('Leave removed.');
        renderAttendance();
      });
    });
  }

  // ============ 5. REPORTS (EXCEL & PDF, NO SALARY) ============
  let repType = 'daily';
  let repDate = Logic.getLocalDate();
  let repStart = Logic.daysAgoStr(89);
  let repEnd = Logic.getLocalDate();
  let repMonth = Number(Logic.getLocalDate().split('-')[1]);
  let repYear = Number(Logic.getLocalDate().split('-')[0]);

  function renderReports() {
    const params = { date: repDate, startDate: repStart, endDate: repEnd, month: repMonth, year: repYear };
    const preview = Logic.buildReportDataset(repType, params);

    const el = document.getElementById('tab-reports');
    el.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h3>Attendance Reports (Excel &amp; PDF)</h3>
          <div class="btn-row">
            <button id="dlExcelBtn" class="btn btn-success btn-sm">📊 Download Excel (.xlsx)</button>
            <button id="dlPdfBtn" class="btn btn-danger btn-sm">📄 Download PDF (.pdf)</button>
          </div>
        </div>
        <div class="form-grid">
          <div class="form-group">
            <label>Report Type</label>
            <select id="repTypeSel">
              <option value="daily" ${repType === 'daily' ? 'selected' : ''}>1. Daily Attendance Report</option>
              <option value="weekly" ${repType === 'weekly' ? 'selected' : ''}>2. Weekly Attendance Report</option>
              <option value="monthly" ${repType === 'monthly' ? 'selected' : ''}>3. Monthly Attendance Report</option>
              <option value="three_months" ${repType === 'three_months' ? 'selected' : ''}>4. 3-Month IN/OUT History Report</option>
              <option value="late" ${repType === 'late' ? 'selected' : ''}>5. Late Arrival Report</option>
              <option value="absent_hours" ${repType === 'absent_hours' ? 'selected' : ''}>6. Absent &amp; Working Hours Report</option>
            </select>
          </div>
          <div class="form-group ${repType === 'daily' ? '' : 'hidden'}"><label>Date</label><input id="repDateInp" type="date" value="${esc(repDate)}" /></div>
          <div class="form-group ${['weekly', 'three_months', 'late', 'absent_hours'].includes(repType) ? '' : 'hidden'}"><label>Start Date</label><input id="repStartInp" type="date" value="${esc(repStart)}" /></div>
          <div class="form-group ${['weekly', 'three_months', 'late', 'absent_hours'].includes(repType) ? '' : 'hidden'}"><label>End Date</label><input id="repEndInp" type="date" value="${esc(repEnd)}" /></div>
          <div class="form-group ${repType === 'monthly' ? '' : 'hidden'}"><label>Month</label>
            <select id="repMonthInp">${Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}" ${i + 1 === repMonth ? 'selected' : ''}>${new Date(2026, i, 1).toLocaleString('en-US', { month: 'long' })}</option>`).join('')}</select>
          </div>
          <div class="form-group ${repType === 'monthly' ? '' : 'hidden'}"><label>Year</label><input id="repYearInp" type="number" value="${repYear}" /></div>
          <div class="form-group" style="justify-content:flex-end;"><button id="repPrevBtn" class="btn btn-primary">Preview</button></div>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h3>${esc(preview.title)}</h3><span class="badge badge-blue">${preview.rows.length} rows</span></div>
        <div class="table-wrap">
          <table>
            <thead><tr>${preview.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
            <tbody>${preview.rows.length ? preview.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${preview.columns.length}" style="text-align:center;color:#64748b;">No records found.</td></tr>`}</tbody>
          </table>
        </div>
      </div>
    `;

    const updateAndRefresh = () => {
      repType = document.getElementById('repTypeSel').value;
      if (document.getElementById('repDateInp')) repDate = document.getElementById('repDateInp').value;
      if (document.getElementById('repStartInp')) repStart = document.getElementById('repStartInp').value;
      if (document.getElementById('repEndInp')) repEnd = document.getElementById('repEndInp').value;
      if (document.getElementById('repMonthInp')) repMonth = Number(document.getElementById('repMonthInp').value);
      if (document.getElementById('repYearInp')) repYear = Number(document.getElementById('repYearInp').value);
      renderReports();
    };

    document.getElementById('repTypeSel').addEventListener('change', () => {
      repType = document.getElementById('repTypeSel').value;
      if (repType === 'weekly') repStart = Logic.daysAgoStr(6);
      if (repType === 'three_months') repStart = Logic.daysAgoStr(89);
      renderReports();
    });
    document.getElementById('repPrevBtn').addEventListener('click', updateAndRefresh);
    document.getElementById('dlExcelBtn').addEventListener('click', () => Logic.downloadReportExcel(repType, params));
    document.getElementById('dlPdfBtn').addEventListener('click', () => Logic.downloadReportPdf(repType, params));
  }

  // ============ 6. 3-MONTH BACKUPS, RULES & OWNER SETTINGS ============
  function renderSettings() {
    const state = Storage.getState();
    const s = state.settings;

    const bakRows = (state.auto_backups || [])
      .map(
        (b) => `
      <tr>
        <td>${esc(b.created_at)}</td>
        <td><span class="badge badge-blue">${esc(b.backup_type)}</span></td>
        <td>${b.staff_count} staff / ${b.log_count} scans</td>
        <td>${(b.size_bytes / 1024).toFixed(1)} KB</td>
        <td><button class="btn btn-outline btn-sm" data-dl-snap="${b.id}">⬇️ Download</button></td>
      </tr>
    `
      )
      .join('');

    const el = document.getElementById('tab-settings');
    el.innerHTML = `
      <div class="grid-2">
        <div class="card">
          <div class="card-header"><h3>Attendance Rules &amp; Shop Info</h3></div>
          <form id="rulesForm">
            <div class="form-grid">
              <div class="form-group"><label>Supermarket Name</label><input id="rShop" value="${esc(s.supermarket_name)}" /></div>
              <div class="form-group"><label>Late Grace Period (minutes)</label><input id="rGrace" type="number" min="0" value="${esc(s.grace_period_minutes)}" /></div>
              <div class="form-group"><label>Duplicate Scan Guard (seconds)</label><input id="rInterval" type="number" min="0" value="${esc(s.min_scan_interval_seconds)}" /></div>
              <div class="form-group"><label>Early Leave Grace (minutes)</label><input id="rEarly" type="number" min="0" value="${esc(s.early_leave_grace_minutes)}" /></div>
              <div class="form-group"><label>Overtime Grace (minutes)</label><input id="rOt" type="number" min="0" value="${esc(s.overtime_grace_minutes)}" /></div>
              <div class="form-group"><label>Optional Scanner Kiosk PIN</label><input id="rPin" value="${esc(s.scanner_pin)}" placeholder="Leave blank for open scanner" /></div>
            </div>
            <button type="submit" class="btn btn-primary">Save Settings</button>
          </form>
        </div>

        <div class="card">
          <div class="card-header"><h3>Owner Login Credentials</h3></div>
          <form id="credsForm">
            <div class="form-group"><label>Owner Username</label><input id="cUser" required value="${esc(state.owner.username)}" /></div>
            <div class="form-group"><label>Current Password *</label><input id="cCur" type="password" required placeholder="Current password" /></div>
            <div class="form-group"><label>New Password (min 6 chars)</label><input id="cNew" type="password" placeholder="Leave blank to keep current password" /></div>
            <button type="submit" class="btn btn-primary">Update Login</button>
          </form>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3>3-Month Attendance Backups (Auto Daily Snapshots + File Export)</h3>
            <small style="color:#64748b;">Attendance logs are stored permanently in IndexedDB &amp; daily auto-backups are kept for 100+ days (3+ months).</small>
          </div>
          <div class="btn-row">
            <button id="snapNowBtn" class="btn btn-secondary btn-sm">📸 Create Snapshot Now</button>
            <button id="dlFullBackupBtn" class="btn btn-success btn-sm">⬇️ Download 3-Month Backup (.json)</button>
            <label class="btn btn-outline btn-sm" style="cursor:pointer;">
              ⬆️ Restore Backup (.json)
              <input id="restoreBackupInp" type="file" accept=".json,application/json" class="hidden" />
            </label>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Backup Date &amp; Time</th><th>Type</th><th>Data Included</th><th>Size</th><th>Download</th></tr></thead>
            <tbody>${bakRows || '<tr><td colspan="5" style="text-align:center;color:#64748b;">No backups yet.</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById('rulesForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      Object.assign(state.settings, {
        supermarket_name: document.getElementById('rShop').value.trim() || 'SmartMart Supermarket',
        grace_period_minutes: Number(document.getElementById('rGrace').value || 10),
        min_scan_interval_seconds: Number(document.getElementById('rInterval').value || 60),
        early_leave_grace_minutes: Number(document.getElementById('rEarly').value || 10),
        overtime_grace_minutes: Number(document.getElementById('rOt').value || 30),
        scanner_pin: document.getElementById('rPin').value.trim(),
      });
      await Storage.persist();
      updateBranding();
      showToast('Settings saved!');
    });

    document.getElementById('credsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const cur = document.getElementById('cCur').value;
      const newP = document.getElementById('cNew').value.trim();
      const newU = document.getElementById('cUser').value.trim();
      if (Storage.simpleHash(cur) !== state.owner.passwordHash) {
        showToast('Current password is incorrect!', 'err');
        return;
      }
      if (newU.length < 3) {
        showToast('Username must be at least 3 characters.', 'err');
        return;
      }
      state.owner.username = newU;
      if (newP) {
        if (newP.length < 6) {
          showToast('New password must be at least 6 characters.', 'err');
          return;
        }
        state.owner.passwordHash = Storage.simpleHash(newP);
        state.owner.must_change_password = false;
      }
      await Storage.persist();
      document.getElementById('defaultPassBanner').classList.toggle('hidden', !state.owner.must_change_password);
      showToast('Owner credentials updated!');
      renderSettings();
    });

    document.getElementById('snapNowBtn').addEventListener('click', async () => {
      await Storage.ensureDailyBackupSnapshot(true);
      showToast('3-Month backup snapshot created!');
      renderSettings();
    });

    document.getElementById('dlFullBackupBtn').addEventListener('click', triggerBackupJsonDownload);

    document.getElementById('restoreBackupInp').addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const text = await f.text();
        await Storage.importBackupJson(text);
        updateBranding();
        showToast('Backup restored successfully!');
        renderSettings();
      } catch (err) {
        showToast(err.message, 'err');
      }
    });

    el.querySelectorAll('[data-dl-snap]').forEach((b) => {
      b.addEventListener('click', () => {
        const snap = state.auto_backups.find((x) => x.id === Number(b.dataset.dlSnap));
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

  // ============ BOOT APPLICATION ============
  (async function boot() {
    await Storage.init();
    updateBranding();
    // Auto daily snapshot check every 15 minutes while app stays open
    setInterval(() => {
      Storage.ensureDailyBackupSnapshot(false).catch(() => {});
    }, 15 * 60 * 1000);

    if (sessionStorage.getItem('sm_owner_unlocked') === '1') {
      showOwnerApp();
    } else {
      showLoginScreen();
    }
  })();
})();
