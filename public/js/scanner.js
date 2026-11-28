(function () {
  const qrInput = document.getElementById('qrInput');
  const scanForm = document.getElementById('scanForm');
  const scanBanner = document.getElementById('scanBanner');
  const recentBody = document.getElementById('recentScansBody');
  const pinRow = document.getElementById('pinRow');
  const kioskPin = document.getElementById('kioskPin');
  const modeUsbBtn = document.getElementById('modeUsbBtn');
  const modeCameraBtn = document.getElementById('modeCameraBtn');
  const usbPanel = document.getElementById('usbScannerPanel');
  const cameraPanel = document.getElementById('cameraPanel');

  let html5Scanner = null;
  let cameraActive = false;
  let isProcessing = false;
  let audioCtx = null;

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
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
    } catch {
      // ignore audio context restrictions
    }
  }

  function updateClock() {
    const now = new Date();
    document.getElementById('liveClock').textContent = now.toLocaleTimeString('en-IN', {
      hour12: true,
    });
    document.getElementById('liveDate').textContent = now.toLocaleDateString('en-IN', {
      weekday: 'long',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }
  updateClock();
  setInterval(updateClock, 1000);

  async function loadConfig() {
    try {
      const res = await fetch('/api/scanner/config');
      const cfg = await res.json();
      document.getElementById('shopTitle').textContent = cfg.supermarket_name || 'SmartMart Supermarket';
      document.getElementById('intervalLabel').textContent = cfg.min_scan_interval_seconds ?? 60;
      if (cfg.pin_required) {
        pinRow.classList.remove('hidden');
      }
    } catch {
      // ignore
    }
  }

  async function loadRecent() {
    try {
      const res = await fetch('/api/scanner/recent');
      const data = await res.json();
      if (!data.scans || data.scans.length === 0) {
        recentBody.innerHTML =
          '<tr><td colspan="5" style="text-align:center; color:#64748b;">No attendance scans recorded yet today.</td></tr>';
        return;
      }
      recentBody.innerHTML = data.scans
        .map((s) => {
          const actionBadge =
            s.scan_type === 'IN'
              ? '<span class="badge badge-green">IN</span>'
              : '<span class="badge badge-blue">OUT</span>';
          let statusBadge = `<span class="badge badge-slate">${esc(s.status)}</span>`;
          if (s.status === 'ON TIME') statusBadge = '<span class="badge badge-green">ON TIME</span>';
          if (s.status === 'LATE') statusBadge = `<span class="badge badge-amber">LATE (${s.late_minutes}m)</span>`;
          if (s.status === 'EARLY OUT') statusBadge = '<span class="badge badge-amber">EARLY OUT</span>';
          return `
            <tr>
              <td><strong>${esc(s.scan_time)}</strong></td>
              <td>${esc(s.full_name)}<br><small style="color:#64748b;">${esc(s.designation)}</small></td>
              <td><code>${esc(s.emp_id)}</code></td>
              <td>${actionBadge}</td>
              <td>${statusBadge}</td>
            </tr>
          `;
        })
        .join('');
    } catch {
      // ignore
    }
  }

  function showResultBanner(type, html) {
    scanBanner.className = `scan-result-banner ${type}`;
    scanBanner.innerHTML = html;
    scanBanner.classList.remove('hidden');
  }

  async function submitScan(rawCode, source = 'QR_SCAN') {
    const code = String(rawCode || '').trim();
    if (!code || isProcessing) return;
    isProcessing = true;

    try {
      const res = await fetch('/api/scanner/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          source,
          pin: kioskPin ? kioskPin.value : '',
        }),
      });
      const data = await res.json();

      if (!res.ok || !data.ok) {
        if (data.duplicate) {
          playTone('warn');
          showResultBanner(
            'warning',
            `<div>
              <div style="font-size:1.15rem; font-weight:800;">Duplicate Scan Prevented</div>
              <div>${esc(data.message)}</div>
              <small>Last recorded: ${esc(data.last_scan_type)} at ${esc(data.last_scan_time)}</small>
            </div>`
          );
        } else {
          playTone('err');
          showResultBanner(
            'error',
            `<div>
              <div style="font-size:1.15rem; font-weight:800;">Scan Not Accepted</div>
              <div>${esc(data.message || data.error || 'Unknown error')}</div>
            </div>`
          );
        }
        return;
      }

      playTone(data.scan_type === 'IN' ? 'in' : 'out');
      const st = data.staff;
      const initials = st.full_name
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((x) => x[0].toUpperCase())
        .join('');
      const avatar = st.photo_path
        ? `<img src="${esc(st.photo_path)}" style="width:68px;height:68px;border-radius:12px;object-fit:cover;border:2px solid #10b981;" />`
        : `<div style="width:68px;height:68px;border-radius:12px;background:#d1fae5;color:#065f46;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:1.4rem;">${esc(initials)}</div>`;

      const statusNote =
        data.scan_type === 'IN'
          ? `Punctuality: <strong>${esc(data.status)}</strong>${data.late_minutes > 0 ? ` (${data.late_minutes} min late)` : ''}`
          : `Session Worked: <strong>${data.session_minutes} min</strong> | Today Total: <strong>${(
              data.total_work_minutes / 60
            ).toFixed(2)} hrs</strong>`;

      showResultBanner(
        data.status === 'LATE' ? 'warning' : 'success',
        `${avatar}
         <div style="flex:1;">
           <div style="font-size:1.25rem; font-weight:800;">
             ${esc(st.full_name)} — CHECKED ${esc(data.scan_type)}
           </div>
           <div style="font-size:0.95rem; margin-top:2px;">
             ID: <strong>${esc(st.emp_id)}</strong> | ${esc(st.designation)} | Time: <strong>${esc(data.scan_time)}</strong>
           </div>
           <div style="font-size:0.9rem; margin-top:4px;">${statusNote}</div>
         </div>`
      );
      await loadRecent();
    } catch (err) {
      playTone('err');
      showResultBanner('error', `<div><strong>Connection Error:</strong> ${esc(err.message)}</div>`);
    } finally {
      isProcessing = false;
      if (qrInput) {
        qrInput.value = '';
        if (!cameraActive) qrInput.focus();
      }
    }
  }

  scanForm.addEventListener('submit', (e) => {
    e.preventDefault();
    submitScan(qrInput.value, 'QR_SCAN');
  });

  // Keep USB 2D scanner focus smooth unless user is typing Kiosk PIN
  document.addEventListener('click', (e) => {
    if (!cameraActive && e.target !== kioskPin && e.target.tagName !== 'BUTTON' && e.target.tagName !== 'A') {
      qrInput.focus();
    }
  });

  // Redirect stray barcode scanner keystrokes directly to qrInput
  document.addEventListener('keydown', (e) => {
    if (cameraActive) return;
    if (document.activeElement === qrInput || document.activeElement === kioskPin) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key.length === 1 || e.key === 'Enter') {
      qrInput.focus();
    }
  });

  // Camera Scanner Mode (Mobile / Webcam)
  async function startCamera() {
    if (typeof Html5Qrcode === 'undefined') {
      document.getElementById('cameraHint').textContent = 'Camera QR library could not load.';
      return;
    }
    cameraActive = true;
    usbPanel.classList.add('hidden');
    cameraPanel.classList.remove('hidden');
    modeCameraBtn.classList.replace('btn-secondary', 'btn-primary');
    modeUsbBtn.classList.replace('btn-primary', 'btn-secondary');

    try {
      html5Scanner = new Html5Qrcode('qrReader');
      let lastDecoded = '';
      let lastDecodedAt = 0;
      await html5Scanner.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 240, height: 240 } },
        (decodedText) => {
          const now = Date.now();
          if (decodedText === lastDecoded && now - lastDecodedAt < 3500) return;
          lastDecoded = decodedText;
          lastDecodedAt = now;
          submitScan(decodedText, 'CAMERA_QR');
        },
        () => {}
      );
    } catch (err) {
      document.getElementById('cameraHint').innerHTML =
        `<span style="color:#b91c1c;">Camera unavailable (${esc(
          err?.message || err
        )}). Note: Mobile browsers require HTTPS or localhost for camera access; USB 2D scanners work on any HTTP LAN address.</span>`;
    }
  }

  async function stopCamera() {
    cameraActive = false;
    cameraPanel.classList.add('hidden');
    usbPanel.classList.remove('hidden');
    modeUsbBtn.classList.replace('btn-secondary', 'btn-primary');
    modeCameraBtn.classList.replace('btn-primary', 'btn-secondary');
    if (html5Scanner) {
      try {
        await html5Scanner.stop();
        html5Scanner.clear();
      } catch {
        // ignore
      }
      html5Scanner = null;
    }
    qrInput.focus();
  }

  modeCameraBtn.addEventListener('click', () => {
    if (!cameraActive) startCamera();
  });
  modeUsbBtn.addEventListener('click', () => {
    if (cameraActive) stopCamera();
  });
  document.getElementById('refreshRecentBtn').addEventListener('click', loadRecent);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  loadConfig();
  loadRecent();
  setInterval(loadRecent, 20000);
})();
