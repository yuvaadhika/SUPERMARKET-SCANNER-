(function () {
  const { apiFetch, esc, formatMins, formatMoney, todayStr, daysAgoStr, avatarHtml, showToast } =
    window.AppUtils;

  let currentOwner = null;
  let shopName = 'SmartMart Supermarket';
  let activeTab = 'dashboard';
  let eventSource = null;
  let cachedStaff = [];
  let deferredPrompt = null;

  const TAB_TITLES = {
    dashboard: ['Real-Time Owner Dashboard', 'Live attendance status, entry/exit timings, and monthly overview'],
    staff: ['Staff Registration & QR ID Cards', 'Manage supermarket staff, duty timings, salaries, and printable QR ID cards'],
    attendance: ['Attendance History & Approved Leaves', 'Review multi-month logs, record manual entries, and approve paid leaves'],
    salary: ['Monthly Salary & Payroll Calculation', 'Auto-calculate attendance, late deductions, overtime, bonuses, and PDF payslips'],
    reports: ['Reports (Excel & PDF)', 'Generate and download Daily, Weekly, Monthly, Late, Absent, Hours & Salary reports'],
    settings: ['Rules, Owner Account & Daily Backups', 'Configure grace period, duplicate guard, salary rules, credentials, and SQLite backups'],
  };

  // PWA Install Prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    const btn = document.getElementById('installAppBtn');
    if (btn) btn.classList.remove('hidden');
  });

  document.getElementById('installAppBtn')?.addEventListener('click', async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;
    document.getElementById('installAppBtn').classList.add('hidden');
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  // Modal helpers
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

  // Tab navigation
  window.switchTab = function switchTab(tab) {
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
    loadTabContent(tab);
  };

  document.querySelectorAll('.nav-btn, .mobile-nav button').forEach((btn) => {
    btn.addEventListener('click', () => window.switchTab(btn.dataset.tab));
  });

  async function loadTabContent(tab) {
    try {
      if (tab === 'dashboard') await renderDashboard();
      else if (tab === 'staff') await renderStaff();
      else if (tab === 'attendance') await renderAttendance();
      else if (tab === 'salary') await renderSalary();
      else if (tab === 'reports') await renderReports();
      else if (tab === 'settings') await renderSettings();
    } catch (err) {
      if (err.status === 401) {
        handleSessionExpired();
      } else {
        showToast(err.message, 'err');
      }
    }
  }

  // ============ AUTHENTICATION & SSE ============
  function handleSessionExpired() {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    currentOwner = null;
    document.getElementById('appShell').classList.add('hidden');
    document.getElementById('loginView').classList.remove('hidden');
  }

  function startSse() {
    if (eventSource) eventSource.close();
    eventSource = new EventSource('/api/events');
    const pill = document.getElementById('sseStatus');
    eventSource.addEventListener('connected', () => {
      if (pill) pill.innerHTML = '<span class="live-dot"></span> Live Sync';
    });
    eventSource.addEventListener('attendance', (ev) => {
      try {
        const d = JSON.parse(ev.data);
        if (d && d.message) showToast(d.message, 'info');
      } catch {}
      if (activeTab === 'dashboard') renderDashboard();
      if (activeTab === 'attendance') renderAttendance();
    });
    eventSource.onerror = () => {
      if (pill) pill.innerHTML = 'Reconnecting...';
    };
  }

  async function checkAuthAndBoot() {
    const auth = await apiFetch('/api/auth/status');
    shopName = auth.supermarket_name || 'SmartMart Supermarket';
    document.getElementById('loginShopName').textContent = shopName;
    document.getElementById('loginShopSub').textContent = auth.supermarket_subtitle || '';
    document.getElementById('brandTitle').textContent = shopName;

    if (!auth.authenticated) {
      handleSessionExpired();
      return;
    }

    currentOwner = auth.owner;
    document.getElementById('loginView').classList.add('hidden');
    document.getElementById('appShell').classList.remove('hidden');
    document
      .getElementById('defaultPassBanner')
      .classList.toggle('hidden', !currentOwner.must_change_password);
    startSse();
    window.switchTab('dashboard');
  }

  document.getElementById('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('loginError');
    errEl.classList.add('hidden');
    try {
      await apiFetch('/api/auth/login', {
        method: 'POST',
        body: {
          username: document.getElementById('loginUsername').value,
          password: document.getElementById('loginPassword').value,
        },
      });
      await checkAuthAndBoot();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  async function doLogout() {
    await apiFetch('/api/auth/logout', { method: 'POST' });
    handleSessionExpired();
    showToast('Logged out safely.');
  }
  document.getElementById('logoutBtn').addEventListener('click', doLogout);
  document.getElementById('mobileLogoutBtn').addEventListener('click', doLogout);

  // ============ 1. DASHBOARD ============
  async function renderDashboard() {
    const data = await apiFetch('/api/dashboard');
    const k = data.kpis;
    const el = document.getElementById('tab-dashboard');

    const todayRows = data.today_attendance
      .map((r) => {
        let stateBadge = '<span class="badge badge-red">ABSENT</span>';
        if (r.state === 'WORKING') stateBadge = '<span class="badge badge-blue">WORKING NOW</span>';
        else if (r.state === 'CHECKED_OUT') stateBadge = '<span class="badge badge-green">CHECKED OUT</span>';
        else if (r.state === 'ON_LEAVE') stateBadge = '<span class="badge badge-slate">APPROVED LEAVE</span>';

        let puncBadge = '-';
        if (r.punctuality_status === 'ON TIME') puncBadge = '<span class="badge badge-green">ON TIME</span>';
        else if (r.punctuality_status === 'LATE') puncBadge = `<span class="badge badge-amber">LATE (${r.late_minutes}m)</span>`;

        return `
          <tr>
            <td>
              <div class="staff-cell">
                ${avatarHtml(r)}
                <div>
                  <strong>${esc(r.full_name)}</strong><br />
                  <small style="color:#64748b;">${esc(r.emp_id)} · ${esc(r.designation)}</small>
                </div>
              </div>
            </td>
            <td>${esc(r.duty_start)} - ${esc(r.duty_end)}</td>
            <td><strong>${esc(r.first_in || '-')}</strong></td>
            <td><strong>${esc(r.last_out || (r.state === 'WORKING' ? 'On Duty' : '-'))}</strong></td>
            <td>${formatMins(r.total_work_minutes)}</td>
            <td>${puncBadge}</td>
            <td>${stateBadge}</td>
          </tr>
        `;
      })
      .join('');

    const recentRows = data.recent_scans
      .map((s) => {
        const typeBadge =
          s.scan_type === 'IN'
            ? '<span class="badge badge-green">IN</span>'
            : '<span class="badge badge-blue">OUT</span>';
        const stBadge =
          s.status === 'LATE'
            ? `<span class="badge badge-amber">LATE (${s.late_minutes}m)</span>`
            : `<span class="badge badge-slate">${esc(s.status)}</span>`;
        return `
          <tr>
            <td><strong>${esc(s.scan_time)}</strong></td>
            <td>${esc(s.full_name)} <small style="color:#64748b;">(${esc(s.emp_id)})</small></td>
            <td>${typeBadge}</td>
            <td>${stBadge}</td>
          </tr>
        `;
      })
      .join('');

    const monthRows = data.monthly_summary
      .map(
        (m) => `
        <tr>
          <td><strong>${esc(m.emp_id)}</strong></td>
          <td>${esc(m.full_name)}</td>
          <td><span class="badge badge-green">${m.present_days}</span></td>
          <td><span class="badge badge-red">${m.absent_days}</span></td>
          <td><span class="badge badge-slate">${m.leave_days}</span></td>
          <td><span class="badge badge-amber">${m.late_count}</span></td>
          <td>${(m.total_work_minutes / 60).toFixed(1)} hrs</td>
          <td><strong>${formatMoney(m.net_salary)}</strong></td>
        </tr>
      `
      )
      .join('');

    el.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Total Active Staff</div>
          <div class="kpi-value">${k.total_staff}</div>
        </div>
        <div class="kpi-card green">
          <div class="kpi-label">Present Today</div>
          <div class="kpi-value">${k.present_staff}</div>
        </div>
        <div class="kpi-card red">
          <div class="kpi-label">Absent Today</div>
          <div class="kpi-value">${k.absent_staff}</div>
        </div>
        <div class="kpi-card amber">
          <div class="kpi-label">Late Staff</div>
          <div class="kpi-value">${k.late_staff}</div>
        </div>
        <div class="kpi-card indigo">
          <div class="kpi-label">Currently Working</div>
          <div class="kpi-value">${k.currently_working}</div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <h3>Today's Attendance &amp; Entry/Exit Timings (${esc(data.today)})</h3>
            <button class="btn btn-outline btn-sm" onclick="window.switchTab('dashboard')">↻ Refresh</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Staff</th>
                  <th>Shift</th>
                  <th>First IN</th>
                  <th>Last OUT</th>
                  <th>Hours</th>
                  <th>Punctuality</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                ${todayRows || '<tr><td colspan="7" style="text-align:center;color:#64748b;">No staff registered yet. Add staff in Staff & QR IDs.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <h3>Recent QR Scans (Live)</h3>
            <a href="/scanner" target="_blank" class="btn btn-secondary btn-sm">Open Scanner</a>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Staff</th>
                  <th>IN/OUT</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                ${recentRows || '<tr><td colspan="4" style="text-align:center;color:#64748b;">No QR scans recorded yet today.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3>Monthly Attendance Summary (${data.month}/${data.year})</h3>
          <button class="btn btn-secondary btn-sm" onclick="window.switchTab('salary')">Manage Monthly Payroll →</button>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Emp ID</th>
                <th>Staff Name</th>
                <th>Present Days</th>
                <th>Absent Days</th>
                <th>Paid Leave</th>
                <th>Late Count</th>
                <th>Worked Hours</th>
                <th>Est. Net Salary</th>
              </tr>
            </thead>
            <tbody>
              ${monthRows || '<tr><td colspan="8" style="text-align:center;color:#64748b;">No active staff records.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  // ============ 2. STAFF & QR ID CARDS ============
  let staffSearch = '';
  let showInactiveStaff = false;

  async function renderStaff() {
    const res = await apiFetch(`/api/staff?includeInactive=${showInactiveStaff ? '1' : '0'}`);
    cachedStaff = res.staff || [];
    const filtered = cachedStaff.filter((s) => {
      const q = staffSearch.toLowerCase();
      return (
        !q ||
        s.full_name.toLowerCase().includes(q) ||
        s.emp_id.toLowerCase().includes(q) ||
        s.designation.toLowerCase().includes(q) ||
        s.mobile.includes(q)
      );
    });

    const rows = filtered
      .map(
        (s) => `
      <tr>
        <td>
          <div class="staff-cell">
            ${avatarHtml(s)}
            <div>
              <strong>${esc(s.full_name)}</strong><br />
              <small style="color:#64748b;">Joined: ${esc(s.joining_date)}</small>
            </div>
          </div>
        </td>
        <td><code>${esc(s.emp_id)}</code></td>
        <td>${esc(s.designation)}</td>
        <td>${esc(s.mobile)}</td>
        <td>${esc(s.duty_start)} - ${esc(s.duty_end)}</td>
        <td>${formatMoney(s.monthly_salary)}<br><small style="color:#64748b;">${formatMoney(s.per_day_salary)}/day</small></td>
        <td>${s.is_active ? '<span class="badge badge-green">Active</span>' : '<span class="badge badge-slate">Inactive</span>'}</td>
        <td>
          <div class="btn-row">
            <button class="btn btn-secondary btn-sm" data-action="idcard" data-id="${s.id}">🪪 ID Card</button>
            <button class="btn btn-outline btn-sm" data-action="edit" data-id="${s.id}">✏️ Edit</button>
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
          <h3>Supermarket Staff Directory (${filtered.length})</h3>
          <div class="btn-row">
            <a href="/idcard-print" target="_blank" class="btn btn-outline btn-sm">🖨️ Print All ID Cards</a>
            <button id="addStaffBtn" class="btn btn-primary btn-sm">+ Add New Staff</button>
          </div>
        </div>

        <div class="btn-row" style="margin-bottom:14px;">
          <input id="staffSearchInput" type="search" placeholder="Search by Name, Emp ID, Designation, Mobile..." value="${esc(staffSearch)}" style="max-width:340px;" />
          <label style="display:flex; align-items:center; gap:6px; font-size:0.86rem; cursor:pointer;">
            <input id="toggleInactiveChk" type="checkbox" style="width:auto;" ${showInactiveStaff ? 'checked' : ''} />
            Show Inactive Staff
          </label>
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Staff Member</th>
                <th>Emp ID</th>
                <th>Designation</th>
                <th>Mobile</th>
                <th>Duty Shift</th>
                <th>Salary</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${rows || '<tr><td colspan="8" style="text-align:center;color:#64748b;">No matching staff found. Click "+ Add New Staff" to register.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById('addStaffBtn').addEventListener('click', () => openStaffModal(null));
    document.getElementById('staffSearchInput').addEventListener('input', (e) => {
      staffSearch = e.target.value;
      renderStaff();
    });
    document.getElementById('toggleInactiveChk').addEventListener('change', (e) => {
      showInactiveStaff = e.target.checked;
      renderStaff();
    });

    el.querySelectorAll('button[data-action="edit"]').forEach((b) => {
      b.addEventListener('click', () => {
        const st = cachedStaff.find((x) => x.id === Number(b.dataset.id));
        if (st) openStaffModal(st);
      });
    });

    el.querySelectorAll('button[data-action="idcard"]').forEach((b) => {
      b.addEventListener('click', () => {
        const st = cachedStaff.find((x) => x.id === Number(b.dataset.id));
        if (st) openIdCardModal(st);
      });
    });
  }

  function resizeImageToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const maxDim = 380;
          const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.85));
        };
        img.onerror = reject;
        img.src = reader.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  function openStaffModal(staff) {
    const isEdit = Boolean(staff);
    const nextSuggestedId = `SM${String(cachedStaff.length + 1).padStart(3, '0')}`;
    let pendingPhotoData = '';

    openModal(
      isEdit ? `Edit Staff — ${staff.full_name}` : 'Register New Staff Member',
      `
      <form id="staffForm">
        <div class="form-grid">
          <div class="form-group">
            <label>Staff Name *</label>
            <input id="sfName" required value="${esc(staff?.full_name || '')}" placeholder="e.g. Karthik Raja" />
          </div>
          <div class="form-group">
            <label>Unique Employee ID *</label>
            <input id="sfEmpId" required value="${esc(staff?.emp_id || nextSuggestedId)}" placeholder="e.g. SM001" style="text-transform:uppercase;" />
          </div>
          <div class="form-group">
            <label>Mobile Number *</label>
            <input id="sfMobile" required value="${esc(staff?.mobile || '')}" placeholder="9876543210" />
          </div>
          <div class="form-group">
            <label>Designation *</label>
            <input id="sfDesig" required value="${esc(staff?.designation || '')}" placeholder="Cashier / Billing / Helper" />
          </div>
          <div class="form-group">
            <label>Joining Date *</label>
            <input id="sfJoin" type="date" required value="${esc(staff?.joining_date || todayStr())}" />
          </div>
          <div class="form-group">
            <label>Duty Start Time *</label>
            <input id="sfStart" type="time" required value="${esc(staff?.duty_start || '09:00')}" />
          </div>
          <div class="form-group">
            <label>Duty End Time *</label>
            <input id="sfEnd" type="time" required value="${esc(staff?.duty_end || '21:00')}" />
          </div>
          <div class="form-group">
            <label>Monthly Salary (₹) *</label>
            <input id="sfMonthly" type="number" step="0.01" min="0" required value="${esc(staff?.monthly_salary ?? 15000)}" />
          </div>
          <div class="form-group">
            <label>Per Day Salary (₹) *</label>
            <input id="sfPerDay" type="number" step="0.01" min="0" required value="${esc(staff?.per_day_salary ?? 500)}" />
          </div>
          <div class="form-group">
            <label>Staff Photo (Optional)</label>
            <input id="sfPhoto" type="file" accept="image/*" />
          </div>
        </div>

        ${
          isEdit
            ? `<div class="form-group">
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                  <input id="sfActive" type="checkbox" style="width:auto;" ${staff.is_active ? 'checked' : ''} />
                  Active Staff (uncheck to deactivate without deleting history)
                </label>
              </div>`
            : ''
        }

        <div class="btn-row" style="justify-content:flex-end; margin-top:14px;">
          <button type="button" class="btn btn-outline" id="sfCancel">Cancel</button>
          <button type="submit" class="btn btn-primary">${isEdit ? 'Save Changes' : 'Register & Generate QR'}</button>
        </div>
      </form>
      `
    );

    const monthlyEl = document.getElementById('sfMonthly');
    const perDayEl = document.getElementById('sfPerDay');
    monthlyEl.addEventListener('input', () => {
      const m = Number(monthlyEl.value || 0);
      perDayEl.value = (m / 30).toFixed(2);
    });

    document.getElementById('sfPhoto').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        pendingPhotoData = await resizeImageToDataUrl(file);
        showToast('Photo ready to upload.', 'info');
      } catch {
        showToast('Could not process image file.', 'err');
      }
    });

    document.getElementById('sfCancel').addEventListener('click', closeModal);
    document.getElementById('staffForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const payload = {
          full_name: document.getElementById('sfName').value.trim(),
          emp_id: document.getElementById('sfEmpId').value.trim().toUpperCase(),
          mobile: document.getElementById('sfMobile').value.trim(),
          designation: document.getElementById('sfDesig').value.trim(),
          joining_date: document.getElementById('sfJoin').value,
          duty_start: document.getElementById('sfStart').value,
          duty_end: document.getElementById('sfEnd').value,
          monthly_salary: Number(document.getElementById('sfMonthly').value),
          per_day_salary: Number(document.getElementById('sfPerDay').value),
          photo_data: pendingPhotoData || undefined,
        };
        if (isEdit) {
          payload.is_active = document.getElementById('sfActive').checked;
          await apiFetch(`/api/staff/${staff.id}`, { method: 'PUT', body: payload });
          showToast('Staff details updated!');
        } else {
          await apiFetch('/api/staff', { method: 'POST', body: payload });
          showToast('Staff registered & QR code generated!');
        }
        closeModal();
        await renderStaff();
      } catch (err) {
        showToast(err.message, 'err');
      }
    });
  }

  function openIdCardModal(staff) {
    const initials = staff.full_name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((x) => x[0].toUpperCase())
      .join('');
    const photoHtml = staff.photo_path
      ? `<img class="id-card-photo" src="${esc(staff.photo_path)}" alt="${esc(staff.full_name)}" />`
      : `<div class="id-card-photo">${esc(initials)}</div>`;

    openModal(
      `Staff QR ID Card — ${staff.emp_id}`,
      `
      <div class="id-card-preview">
        <div class="id-card-top">
          <h4>${esc(shopName)}</h4>
          <p>STAFF IDENTITY &amp; ATTENDANCE CARD</p>
        </div>
        <div class="id-card-body">
          ${photoHtml}
          <div style="font-weight:800; font-size:1.1rem;">${esc(staff.full_name)}</div>
          <div style="color:#1d4ed8; font-weight:700; font-size:0.86rem;">${esc(staff.designation)}</div>
          <div style="margin:6px auto; display:inline-block; background:#eff6ff; color:#1e40af; font-weight:800; padding:3px 12px; border-radius:999px; font-size:0.85rem;">ID: ${esc(staff.emp_id)}</div>
          <div style="font-size:0.78rem; color:#475569;">Duty: ${esc(staff.duty_start)} - ${esc(staff.duty_end)}</div>
          <img class="id-card-qr" src="/api/staff/${staff.id}/qr.png?t=${Date.now()}" alt="QR" />
          <div style="font-size:0.72rem; color:#64748b;">QR encodes ONLY Employee ID (${esc(staff.emp_id)})</div>
        </div>
      </div>
      <div class="btn-row" style="justify-content:center; margin-top:16px;">
        <a href="/idcard-print?id=${staff.id}" target="_blank" class="btn btn-primary btn-sm">🖨️ Print ID Card</a>
        <a href="/api/staff/${staff.id}/idcard.pdf" class="btn btn-success btn-sm">⬇️ Download PDF Card</a>
        <a href="/api/staff/${staff.id}/qr.png" download="${esc(staff.emp_id)}_QR.png" class="btn btn-outline btn-sm">⬇️ Download QR PNG</a>
      </div>
      `
    );
  }

  // ============ 3. ATTENDANCE HISTORY & APPROVED LEAVE ============
  let attStart = daysAgoStr(7);
  let attEnd = todayStr();
  let attStaffId = '';

  async function renderAttendance() {
    if (!cachedStaff.length) {
      const sRes = await apiFetch('/api/staff');
      cachedStaff = sRes.staff || [];
    }
    const q = new URLSearchParams({
      startDate: attStart,
      endDate: attEnd,
      ...(attStaffId ? { staffId: attStaffId } : {}),
    });
    const [dailyRes, logsRes, leavesRes] = await Promise.all([
      apiFetch(`/api/attendance/daily?${q}`),
      apiFetch(`/api/attendance/logs?${q}`),
      apiFetch(`/api/leaves?month=${Number(todayStr().split('-')[1])}&year=${Number(todayStr().split('-')[0])}`),
    ]);

    const staffOptions = cachedStaff
      .map(
        (s) =>
          `<option value="${s.id}" ${String(attStaffId) === String(s.id) ? 'selected' : ''}>${esc(
            s.emp_id
          )} - ${esc(s.full_name)}</option>`
      )
      .join('');

    const dailyHtml = (dailyRes.records || [])
      .map((r) => {
        const pBadge =
          r.punctuality_status === 'LATE'
            ? `<span class="badge badge-amber">LATE (${r.late_minutes}m)</span>`
            : '<span class="badge badge-green">ON TIME</span>';
        return `
          <tr>
            <td>${esc(r.work_date)}</td>
            <td><strong>${esc(r.full_name)}</strong> <small>(${esc(r.emp_id)})</small></td>
            <td>${esc(r.first_in || '-')}</td>
            <td>${esc(r.last_out || (r.currently_in ? 'Working' : '-'))}</td>
            <td>${formatMins(r.total_work_minutes)}</td>
            <td>${r.overtime_minutes > 0 ? formatMins(r.overtime_minutes) : '-'}</td>
            <td>${pBadge}</td>
          </tr>
        `;
      })
      .join('');

    const logsHtml = (logsRes.logs || [])
      .map(
        (l) => `
        <tr>
          <td>${esc(l.scan_date)} ${esc(l.scan_time)}</td>
          <td>${esc(l.full_name)} (${esc(l.emp_id)})</td>
          <td><span class="badge ${l.scan_type === 'IN' ? 'badge-green' : 'badge-blue'}">${esc(l.scan_type)}</span></td>
          <td>${esc(l.status)}</td>
          <td><small>${esc(l.source)}${l.note ? ` — ${esc(l.note)}` : ''}</small></td>
          <td><button class="btn btn-outline btn-sm" data-del-log="${l.id}">Delete</button></td>
        </tr>
      `
      )
      .join('');

    const leavesHtml = (leavesRes.leaves || [])
      .map(
        (lv) => `
        <tr>
          <td>${esc(lv.leave_date)}</td>
          <td>${esc(lv.full_name)} (${esc(lv.emp_id)})</td>
          <td><span class="badge badge-blue">${esc(lv.leave_type)}</span></td>
          <td>${esc(lv.reason || '-')}</td>
          <td><button class="btn btn-outline btn-sm" data-del-leave="${lv.id}">Remove</button></td>
        </tr>
      `
      )
      .join('');

    const el = document.getElementById('tab-attendance');
    el.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h3>Attendance History Filter</h3>
          <div class="btn-row">
            <button id="manualEntryBtn" class="btn btn-primary btn-sm">+ Manual IN/OUT</button>
            <button id="addLeaveBtn" class="btn btn-secondary btn-sm">+ Approve Leave</button>
          </div>
        </div>
        <div class="form-grid">
          <div class="form-group">
            <label>From Date</label>
            <input id="attStartInput" type="date" value="${esc(attStart)}" />
          </div>
          <div class="form-group">
            <label>To Date</label>
            <input id="attEndInput" type="date" value="${esc(attEnd)}" />
          </div>
          <div class="form-group">
            <label>Staff Filter</label>
            <select id="attStaffSelect">
              <option value="">All Staff</option>
              ${staffOptions}
            </select>
          </div>
          <div class="form-group" style="justify-content:flex-end;">
            <button id="applyAttFilter" class="btn btn-primary">Apply Filter</button>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h3>Daily Attendance Summary</h3></div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th><th>Staff</th><th>First IN</th><th>Last OUT</th><th>Worked</th><th>Overtime</th><th>Punctuality</th>
              </tr>
            </thead>
            <tbody>${dailyHtml || '<tr><td colspan="7" style="text-align:center;color:#64748b;">No attendance records in this date range.</td></tr>'}</tbody>
          </table>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header"><h3>Raw IN / OUT Scan Logs</h3></div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>Date &amp; Time</th><th>Staff</th><th>Type</th><th>Status</th><th>Source</th><th>Action</th></tr>
              </thead>
              <tbody>${logsHtml || '<tr><td colspan="6" style="text-align:center;color:#64748b;">No scan logs found.</td></tr>'}</tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-header"><h3>Approved Paid Leaves (This Month)</h3></div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>Date</th><th>Staff</th><th>Type</th><th>Reason</th><th>Action</th></tr>
              </thead>
              <tbody>${leavesHtml || '<tr><td colspan="5" style="text-align:center;color:#64748b;">No approved leaves this month.</td></tr>'}</tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    document.getElementById('applyAttFilter').addEventListener('click', () => {
      attStart = document.getElementById('attStartInput').value;
      attEnd = document.getElementById('attEndInput').value;
      attStaffId = document.getElementById('attStaffSelect').value;
      renderAttendance();
    });

    document.getElementById('manualEntryBtn').addEventListener('click', openManualAttendanceModal);
    document.getElementById('addLeaveBtn').addEventListener('click', openLeaveModal);

    el.querySelectorAll('button[data-del-log]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!confirm('Delete this scan log entry and recalculate day summary?')) return;
        await apiFetch(`/api/attendance/logs/${b.dataset.delLog}`, { method: 'DELETE' });
        showToast('Log entry deleted.');
        renderAttendance();
      });
    });

    el.querySelectorAll('button[data-del-leave]').forEach((b) => {
      b.addEventListener('click', async () => {
        await apiFetch(`/api/leaves/${b.dataset.delLeave}`, { method: 'DELETE' });
        showToast('Leave removed.');
        renderAttendance();
      });
    });
  }

  function openManualAttendanceModal() {
    const opts = cachedStaff
      .map((s) => `<option value="${s.id}">${esc(s.emp_id)} - ${esc(s.full_name)}</option>`)
      .join('');
    openModal(
      'Manual Attendance Entry (Owner Override)',
      `
      <form id="manualAttForm">
        <div class="form-group"><label>Staff Member</label><select id="maStaff" required>${opts}</select></div>
        <div class="form-grid">
          <div class="form-group"><label>Date</label><input id="maDate" type="date" required value="${todayStr()}" /></div>
          <div class="form-group"><label>Time</label><input id="maTime" type="time" required value="09:00" /></div>
          <div class="form-group"><label>Scan Type</label><select id="maType"><option value="IN">IN</option><option value="OUT">OUT</option></select></div>
        </div>
        <div class="form-group"><label>Reason / Note</label><input id="maNote" placeholder="e.g. Forgot ID card" /></div>
        <div class="btn-row" style="justify-content:flex-end;">
          <button type="submit" class="btn btn-primary">Save Attendance</button>
        </div>
      </form>
      `
    );
    document.getElementById('manualAttForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await apiFetch('/api/attendance/manual', {
          method: 'POST',
          body: {
            staffId: Number(document.getElementById('maStaff').value),
            scanDate: document.getElementById('maDate').value,
            scanTime: document.getElementById('maTime').value,
            scanType: document.getElementById('maType').value,
            note: document.getElementById('maNote').value,
          },
        });
        showToast('Manual attendance recorded!');
        closeModal();
        renderAttendance();
      } catch (err) {
        showToast(err.message, 'err');
      }
    });
  }

  function openLeaveModal() {
    const opts = cachedStaff
      .map((s) => `<option value="${s.id}">${esc(s.emp_id)} - ${esc(s.full_name)}</option>`)
      .join('');
    openModal(
      'Approve Paid Leave',
      `
      <form id="leaveForm">
        <div class="form-group"><label>Staff Member</label><select id="lvStaff" required>${opts}</select></div>
        <div class="form-grid">
          <div class="form-group"><label>Leave Date</label><input id="lvDate" type="date" required value="${todayStr()}" /></div>
          <div class="form-group"><label>Leave Type</label><select id="lvType"><option value="PAID">Paid Leave</option><option value="WEEKLY_OFF">Approved Off</option><option value="MEDICAL">Medical Leave</option></select></div>
        </div>
        <div class="form-group"><label>Reason</label><input id="lvReason" placeholder="Optional reason" /></div>
        <div class="btn-row" style="justify-content:flex-end;">
          <button type="submit" class="btn btn-primary">Approve Leave</button>
        </div>
      </form>
      `
    );
    document.getElementById('leaveForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await apiFetch('/api/leaves', {
          method: 'POST',
          body: {
            staffId: Number(document.getElementById('lvStaff').value),
            leaveDate: document.getElementById('lvDate').value,
            leaveType: document.getElementById('lvType').value,
            reason: document.getElementById('lvReason').value,
          },
        });
        showToast('Leave approved!');
        closeModal();
        renderAttendance();
      } catch (err) {
        showToast(err.message, 'err');
      }
    });
  }

  // ============ 4. SALARY & PAYROLL ============
  let salMonth = Number(todayStr().split('-')[1]);
  let salYear = Number(todayStr().split('-')[0]);

  async function renderSalary() {
    const data = await apiFetch(`/api/salary?month=${salMonth}&year=${salYear}`);
    const r = data.rules;

    const rowsHtml = data.items
      .map(
        (it) => `
      <tr data-staff-id="${it.staff_id}">
        <td><strong>${esc(it.full_name)}</strong><br><small style="color:#64748b;">${esc(it.emp_id)} · ${esc(it.designation)}</small></td>
        <td>${it.present_days} / ${it.total_working_days}<br><small>Leave: ${it.leave_days} | Absent: ${it.absent_days}</small></td>
        <td>${it.late_count} lates<br><small>${it.total_late_minutes}m total</small></td>
        <td>${(it.total_work_minutes / 60).toFixed(1)}h<br><small>OT: ${(it.overtime_minutes / 60).toFixed(1)}h</small></td>
        <td>${formatMoney(it.base_salary)}<br><small>${formatMoney(it.per_day_salary)}/day</small></td>
        <td style="color:#b91c1c;">-${formatMoney(it.absent_deduction + it.late_deduction)}<br><small>Abs: ${it.absent_deduction} | Late: ${it.late_deduction}</small></td>
        <td style="color:#047857;">+${formatMoney(it.overtime_pay)}</td>
        <td><input type="number" step="10" class="sal-bonus" value="${it.bonus}" style="width:90px; padding:6px;" /></td>
        <td><input type="number" step="10" class="sal-ded" value="${it.other_deductions}" style="width:90px; padding:6px;" /></td>
        <td><strong>${formatMoney(it.net_salary)}</strong><br><span class="badge ${it.status === 'FINALIZED' ? 'badge-green' : 'badge-blue'}">${esc(it.status)}</span></td>
        <td><a class="btn btn-secondary btn-sm" href="/api/salary/${it.staff_id}/payslip.pdf?month=${salMonth}&year=${salYear}">📄 Payslip</a></td>
      </tr>
    `
      )
      .join('');

    const el = document.getElementById('tab-salary');
    el.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h3>Monthly Salary Calculation</h3>
          <div class="btn-row">
            <select id="salMonthSel" style="width:140px;">
              ${Array.from({ length: 12 }, (_, i) => {
                const m = i + 1;
                const label = new Date(2026, i, 1).toLocaleString('en-US', { month: 'long' });
                return `<option value="${m}" ${m === salMonth ? 'selected' : ''}>${label}</option>`;
              }).join('')}
            </select>
            <input id="salYearInput" type="number" value="${salYear}" style="width:100px;" />
            <button id="salLoadBtn" class="btn btn-outline btn-sm">Load</button>
            <button id="salSaveBtn" class="btn btn-primary btn-sm">💾 Save Draft</button>
            <button id="salFinalizeBtn" class="btn btn-success btn-sm">✅ Finalize Payroll</button>
          </div>
        </div>
        <p style="font-size:0.84rem; color:#475569; margin-bottom:12px;">
          Active Rules: Late Deduction = <strong>${r.late_deduction_enabled ? `${r.lates_per_deduction} lates → ${r.late_deduction_days} day salary` : 'Off'}</strong> |
          Overtime Rate = <strong>${r.overtime_enabled ? `${r.overtime_rate_multiplier}x hourly` : 'Off'}</strong> |
          Basis = <strong>${esc(r.working_days_basis)}</strong> (adjust anytime in Setup).
        </p>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Staff</th>
                <th>Days</th>
                <th>Late</th>
                <th>Hours / OT</th>
                <th>Base Salary</th>
                <th>Auto Deductions</th>
                <th>OT Pay</th>
                <th>Bonus (₹)</th>
                <th>Advance/Other (₹)</th>
                <th>Net Salary</th>
                <th>Statement</th>
              </tr>
            </thead>
            <tbody id="salaryRowsBody">
              ${rowsHtml || '<tr><td colspan="11" style="text-align:center;color:#64748b;">No active staff found.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById('salLoadBtn').addEventListener('click', () => {
      salMonth = Number(document.getElementById('salMonthSel').value);
      salYear = Number(document.getElementById('salYearInput').value);
      renderSalary();
    });

    async function savePayroll(finalize) {
      const adjustments = [];
      document.querySelectorAll('#salaryRowsBody tr[data-staff-id]').forEach((tr) => {
        adjustments.push({
          staff_id: Number(tr.dataset.staffId),
          bonus: Number(tr.querySelector('.sal-bonus').value || 0),
          other_deductions: Number(tr.querySelector('.sal-ded').value || 0),
        });
      });
      await apiFetch('/api/salary/save', {
        method: 'POST',
        body: { month: salMonth, year: salYear, adjustments, finalize },
      });
      showToast(finalize ? 'Payroll finalized and saved!' : 'Payroll draft saved!');
      renderSalary();
    }

    document.getElementById('salSaveBtn').addEventListener('click', () => savePayroll(false));
    document.getElementById('salFinalizeBtn').addEventListener('click', () => savePayroll(true));
  }

  // ============ 5. REPORTS (7 REPORTS IN EXCEL & PDF) ============
  let repType = 'daily';
  let repDate = todayStr();
  let repStart = daysAgoStr(6);
  let repEnd = todayStr();
  let repMonth = Number(todayStr().split('-')[1]);
  let repYear = Number(todayStr().split('-')[0]);

  async function renderReports() {
    const params = new URLSearchParams({
      type: repType,
      date: repDate,
      startDate: repStart,
      endDate: repEnd,
      month: repMonth,
      year: repYear,
    });
    const preview = await apiFetch(`/api/reports/preview?${params}`);

    const el = document.getElementById('tab-reports');
    el.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h3>Generate Supermarket Reports</h3>
          <div class="btn-row">
            <a class="btn btn-success btn-sm" href="/api/reports/export?${params}&format=xlsx">📊 Download Excel (.xlsx)</a>
            <a class="btn btn-danger btn-sm" href="/api/reports/export?${params}&format=pdf">📄 Download PDF (.pdf)</a>
          </div>
        </div>

        <div class="form-grid">
          <div class="form-group">
            <label>Report Type</label>
            <select id="repTypeSel">
              <option value="daily" ${repType === 'daily' ? 'selected' : ''}>1. Daily Attendance Report</option>
              <option value="weekly" ${repType === 'weekly' ? 'selected' : ''}>2. Weekly Attendance Report</option>
              <option value="monthly" ${repType === 'monthly' ? 'selected' : ''}>3. Monthly Attendance Report</option>
              <option value="late" ${repType === 'late' ? 'selected' : ''}>4. Late Arrival Report</option>
              <option value="absent" ${repType === 'absent' ? 'selected' : ''}>5. Absent Staff Report</option>
              <option value="working_hours" ${repType === 'working_hours' ? 'selected' : ''}>6. Working Hours Report</option>
              <option value="salary" ${repType === 'salary' ? 'selected' : ''}>7. Monthly Salary Report</option>
            </select>
          </div>
          <div class="form-group ${repType === 'daily' ? '' : 'hidden'}">
            <label>Date</label>
            <input id="repDateInp" type="date" value="${esc(repDate)}" />
          </div>
          <div class="form-group ${['weekly', 'late', 'absent', 'working_hours'].includes(repType) ? '' : 'hidden'}">
            <label>Start Date</label>
            <input id="repStartInp" type="date" value="${esc(repStart)}" />
          </div>
          <div class="form-group ${['weekly', 'late', 'absent', 'working_hours'].includes(repType) ? '' : 'hidden'}">
            <label>End Date</label>
            <input id="repEndInp" type="date" value="${esc(repEnd)}" />
          </div>
          <div class="form-group ${['monthly', 'salary'].includes(repType) ? '' : 'hidden'}">
            <label>Month</label>
            <select id="repMonthInp">
              ${Array.from({ length: 12 }, (_, i) => {
                const m = i + 1;
                const lbl = new Date(2026, i, 1).toLocaleString('en-US', { month: 'long' });
                return `<option value="${m}" ${m === repMonth ? 'selected' : ''}>${lbl}</option>`;
              }).join('')}
            </select>
          </div>
          <div class="form-group ${['monthly', 'salary'].includes(repType) ? '' : 'hidden'}">
            <label>Year</label>
            <input id="repYearInp" type="number" value="${repYear}" />
          </div>
          <div class="form-group" style="justify-content:flex-end;">
            <button id="repPreviewBtn" class="btn btn-primary">Preview Report</button>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3>${esc(preview.title)}</h3>
          <span class="badge badge-blue">${preview.rows.length} rows</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>${preview.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr>
            </thead>
            <tbody>
              ${
                preview.rows.length
                  ? preview.rows
                      .map((r) => `<tr>${r.map((cell) => `<td>${esc(cell)}</td>`).join('')}</tr>`)
                      .join('')
                  : `<tr><td colspan="${preview.columns.length}" style="text-align:center;color:#64748b;">No records found for this report filter.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    const applyAndReload = () => {
      repType = document.getElementById('repTypeSel').value;
      if (document.getElementById('repDateInp')) repDate = document.getElementById('repDateInp').value;
      if (document.getElementById('repStartInp')) repStart = document.getElementById('repStartInp').value;
      if (document.getElementById('repEndInp')) repEnd = document.getElementById('repEndInp').value;
      if (document.getElementById('repMonthInp')) repMonth = Number(document.getElementById('repMonthInp').value);
      if (document.getElementById('repYearInp')) repYear = Number(document.getElementById('repYearInp').value);
      renderReports();
    };

    document.getElementById('repTypeSel').addEventListener('change', applyAndReload);
    document.getElementById('repPreviewBtn').addEventListener('click', applyAndReload);
  }

  // ============ 6. SETTINGS, OWNER SECURITY & BACKUPS ============
  async function renderSettings() {
    const [setRes, bakRes] = await Promise.all([apiFetch('/api/settings'), apiFetch('/api/backups')]);
    const s = setRes.settings;

    const bakRows = (bakRes.logs || [])
      .map(
        (b) => `
      <tr>
        <td>${esc(b.created_at)}</td>
        <td><code>${esc(b.filename)}</code></td>
        <td><span class="badge badge-blue">${esc(b.backup_type)}</span></td>
        <td>${(b.size_bytes / 1024).toFixed(1)} KB</td>
        <td><span class="badge ${b.status === 'SUCCESS' ? 'badge-green' : 'badge-red'}">${esc(b.status)}</span></td>
        <td>${b.exists ? `<a class="btn btn-outline btn-sm" href="/api/backups/download/${b.id}">Download</a>` : '<small>Moved/Missing</small>'}</td>
      </tr>
    `
      )
      .join('');

    const el = document.getElementById('tab-settings');
    el.innerHTML = `
      <div class="grid-2">
        <div class="card">
          <div class="card-header"><h3>Supermarket Attendance &amp; Salary Rules</h3></div>
          <form id="settingsForm">
            <div class="form-grid">
              <div class="form-group"><label>Supermarket Name</label><input id="stShop" value="${esc(s.supermarket_name)}" /></div>
              <div class="form-group"><label>Late Grace Period (min)</label><input id="stGrace" type="number" min="0" value="${esc(s.grace_period_minutes)}" /></div>
              <div class="form-group"><label>Duplicate Scan Guard (sec)</label><input id="stInterval" type="number" min="0" value="${esc(s.min_scan_interval_seconds)}" /></div>
              <div class="form-group"><label>Early Leave Grace (min)</label><input id="stEarly" type="number" min="0" value="${esc(s.early_leave_grace_minutes)}" /></div>
              <div class="form-group"><label>Overtime Enabled</label>
                <select id="stOtEn"><option value="1" ${s.overtime_enabled === '1' ? 'selected' : ''}>Yes</option><option value="0" ${s.overtime_enabled === '0' ? 'selected' : ''}>No</option></select>
              </div>
              <div class="form-group"><label>Overtime Grace (min)</label><input id="stOtGrace" type="number" min="0" value="${esc(s.overtime_grace_minutes)}" /></div>
              <div class="form-group"><label>Overtime Rate Multiplier</label><input id="stOtMul" type="number" step="0.1" min="0" value="${esc(s.overtime_rate_multiplier)}" /></div>
              <div class="form-group"><label>Late Deduction Enabled</label>
                <select id="stLateEn"><option value="1" ${s.late_deduction_enabled === '1' ? 'selected' : ''}>Yes</option><option value="0" ${s.late_deduction_enabled === '0' ? 'selected' : ''}>No</option></select>
              </div>
              <div class="form-group"><label>Lates Count Per Deduction</label><input id="stLateCnt" type="number" min="1" value="${esc(s.lates_per_deduction)}" /></div>
              <div class="form-group"><label>Days Deducted Per Block</label><input id="stLateDays" type="number" step="0.25" min="0" value="${esc(s.late_deduction_days)}" /></div>
              <div class="form-group"><label>Working Days Basis</label>
                <select id="stBasis">
                  <option value="calendar" ${s.working_days_basis === 'calendar' ? 'selected' : ''}>Actual Calendar Days</option>
                  <option value="fixed_26" ${s.working_days_basis === 'fixed_26' ? 'selected' : ''}>Fixed 26 Days</option>
                  <option value="fixed_30" ${s.working_days_basis === 'fixed_30' ? 'selected' : ''}>Fixed 30 Days</option>
                </select>
              </div>
              <div class="form-group"><label>Weekly Off Day</label>
                <select id="stOff">
                  <option value="none" ${s.weekly_off_day === 'none' ? 'selected' : ''}>Open All 7 Days</option>
                  <option value="0" ${s.weekly_off_day === '0' ? 'selected' : ''}>Sunday</option>
                  <option value="1" ${s.weekly_off_day === '1' ? 'selected' : ''}>Monday</option>
                  <option value="2" ${s.weekly_off_day === '2' ? 'selected' : ''}>Tuesday</option>
                  <option value="3" ${s.weekly_off_day === '3' ? 'selected' : ''}>Wednesday</option>
                  <option value="4" ${s.weekly_off_day === '4' ? 'selected' : ''}>Thursday</option>
                  <option value="5" ${s.weekly_off_day === '5' ? 'selected' : ''}>Friday</option>
                  <option value="6" ${s.weekly_off_day === '6' ? 'selected' : ''}>Saturday</option>
                </select>
              </div>
              <div class="form-group"><label>Auto Daily Backup Hour (0-23)</label><input id="stBakHr" type="number" min="0" max="23" value="${esc(s.backup_hour)}" /></div>
              <div class="form-group"><label>Backup Retention (Days)</label><input id="stBakRet" type="number" min="60" value="${esc(s.backup_retention_days)}" /></div>
              <div class="form-group"><label>Optional Kiosk PIN</label><input id="stPin" value="${esc(s.scanner_pin)}" placeholder="Leave blank for open counter kiosk" /></div>
            </div>
            <div class="form-group"><label>Backup Folder Path (Separate Location Supported)</label><input id="stBakDir" value="${esc(s.backup_dir)}" /></div>
            <button type="submit" class="btn btn-primary">Save Rules &amp; Settings</button>
          </form>
        </div>

        <div class="card">
          <div class="card-header"><h3>Owner Login Security</h3></div>
          <form id="credsForm">
            <div class="form-group"><label>Owner Display Name</label><input id="crName" required value="${esc(currentOwner.full_name)}" /></div>
            <div class="form-group"><label>Owner Username</label><input id="crUser" required value="${esc(currentOwner.username)}" /></div>
            <div class="form-group"><label>Current Password *</label><input id="crCurPass" type="password" required placeholder="Enter current password" /></div>
            <div class="form-group"><label>New Password (min 6 chars)</label><input id="crNewPass" type="password" placeholder="Leave blank to keep existing password" /></div>
            <button type="submit" class="btn btn-primary">Update Owner Credentials</button>
          </form>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3>Database History &amp; Daily Backups</h3>
            <small style="color:#64748b;">Backup folder: <code>${esc(bakRes.backup_dir)}</code> | Attendance records are preserved permanently.</small>
          </div>
          <button id="runBackupNowBtn" class="btn btn-success btn-sm">💾 Backup Database Now</button>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Date &amp; Time</th><th>Backup File</th><th>Type</th><th>Size</th><th>Status</th><th>Download</th></tr>
            </thead>
            <tbody>${bakRows || '<tr><td colspan="6" style="text-align:center;color:#64748b;">No backups recorded yet.</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById('settingsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      await apiFetch('/api/settings', {
        method: 'PUT',
        body: {
          supermarket_name: document.getElementById('stShop').value,
          grace_period_minutes: document.getElementById('stGrace').value,
          min_scan_interval_seconds: document.getElementById('stInterval').value,
          early_leave_grace_minutes: document.getElementById('stEarly').value,
          overtime_enabled: document.getElementById('stOtEn').value,
          overtime_grace_minutes: document.getElementById('stOtGrace').value,
          overtime_rate_multiplier: document.getElementById('stOtMul').value,
          late_deduction_enabled: document.getElementById('stLateEn').value,
          lates_per_deduction: document.getElementById('stLateCnt').value,
          late_deduction_days: document.getElementById('stLateDays').value,
          working_days_basis: document.getElementById('stBasis').value,
          weekly_off_day: document.getElementById('stOff').value,
          backup_hour: document.getElementById('stBakHr').value,
          backup_retention_days: document.getElementById('stBakRet').value,
          backup_dir: document.getElementById('stBakDir').value,
          scanner_pin: document.getElementById('stPin').value,
        },
      });
      shopName = document.getElementById('stShop').value;
      document.getElementById('brandTitle').textContent = shopName;
      showToast('Settings saved successfully!');
    });

    document.getElementById('credsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await apiFetch('/api/auth/change-credentials', {
          method: 'POST',
          body: {
            fullName: document.getElementById('crName').value,
            newUsername: document.getElementById('crUser').value,
            currentPassword: document.getElementById('crCurPass').value,
            newPassword: document.getElementById('crNewPass').value,
          },
        });
        currentOwner = res.owner;
        document
          .getElementById('defaultPassBanner')
          .classList.toggle('hidden', !currentOwner.must_change_password);
        showToast('Owner credentials updated!');
        renderSettings();
      } catch (err) {
        showToast(err.message, 'err');
      }
    });

    document.getElementById('runBackupNowBtn').addEventListener('click', async () => {
      try {
        const res = await apiFetch('/api/backups/run', { method: 'POST' });
        showToast(`Backup created: ${res.backup.filename}`);
        renderSettings();
      } catch (err) {
        showToast(err.message, 'err');
      }
    });
  }

  checkAuthAndBoot();
})();
