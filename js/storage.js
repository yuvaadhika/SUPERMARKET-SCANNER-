window.SmartStorage = (function () {
  const DB_NAME = 'SmartMartOfflineAttendanceDB';
  const DB_VERSION = 1;
  const FALLBACK_KEY = 'smartmart_offline_fallback_v1';

  let idb = null;
  let state = {
    owner: null,
    settings: null,
    staff: [],
    attendance_logs: [],
    daily_attendance: [],
    approved_leaves: [],
    auto_backups: [],
    nextIds: { staff: 1, logs: 1, daily: 1, leaves: 1 },
  };

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function nowDateStr(d = new Date()) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function nowDateTimeStr(d = new Date()) {
    return `${nowDateStr(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }

  function simpleHash(str) {
    // Works reliably on both file:// and https:// offline
    let h1 = 0xdeadbeef ^ str.length;
    let h2 = 0x41c6ce57 ^ str.length;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return `smh:${(h2 >>> 0).toString(16)}:${(h1 >>> 0).toString(16)}`;
  }

  function defaultData() {
    return {
      owner: {
        username: 'owner',
        passwordHash: simpleHash('admin123'),
        full_name: 'Supermarket Owner',
        must_change_password: true,
      },
      settings: {
        supermarket_name: 'SmartMart Supermarket',
        supermarket_subtitle: 'Staff QR Attendance & 3-Month History',
        grace_period_minutes: 10,
        min_scan_interval_seconds: 60,
        early_leave_grace_minutes: 10,
        overtime_grace_minutes: 30,
        backup_retention_days: 100, // Keep 3+ months daily snapshots
        scanner_pin: '',
      },
      staff: [],
      attendance_logs: [],
      daily_attendance: [],
      approved_leaves: [],
      auto_backups: [],
      nextIds: { staff: 1, logs: 1, daily: 1, leaves: 1 },
    };
  }

  function openIdb() {
    return new Promise((resolve) => {
      if (!window.indexedDB) {
        resolve(null);
        return;
      }
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains('app_state')) {
            db.createObjectStore('app_state', { keyPath: 'key' });
          }
        };
        req.onsuccess = (e) => resolve(e.target.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  function readFromIdb(db) {
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('app_state', 'readonly');
        const store = tx.objectStore('app_state');
        const req = store.get('main');
        req.onsuccess = () => resolve(req.result ? req.result.value : null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  function writeToIdb(db, value) {
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('app_state', 'readwrite');
        const store = tx.objectStore('app_state');
        store.put({ key: 'main', value });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  async function init() {
    idb = await openIdb();
    let loaded = null;
    if (idb) {
      loaded = await readFromIdb(idb);
    }
    if (!loaded) {
      try {
        const raw = localStorage.getItem(FALLBACK_KEY);
        if (raw) loaded = JSON.parse(raw);
      } catch {
        loaded = null;
      }
    }

    const base = defaultData();
    if (loaded && typeof loaded === 'object') {
      state = {
        ...base,
        ...loaded,
        owner: { ...base.owner, ...(loaded.owner || {}) },
        settings: { ...base.settings, ...(loaded.settings || {}) },
        nextIds: { ...base.nextIds, ...(loaded.nextIds || {}) },
        staff: Array.isArray(loaded.staff) ? loaded.staff : [],
        attendance_logs: Array.isArray(loaded.attendance_logs) ? loaded.attendance_logs : [],
        daily_attendance: Array.isArray(loaded.daily_attendance) ? loaded.daily_attendance : [],
        approved_leaves: Array.isArray(loaded.approved_leaves) ? loaded.approved_leaves : [],
        auto_backups: Array.isArray(loaded.auto_backups) ? loaded.auto_backups : [],
      };
    } else {
      state = base;
    }

    await persist();
    await ensureDailyBackupSnapshot();
    return state;
  }

  async function persist() {
    if (idb) {
      await writeToIdb(idb, state);
    }
    try {
      localStorage.setItem(FALLBACK_KEY, JSON.stringify(state));
    } catch {
      // Ignore quota error if many large photos are stored; IndexedDB still persists everything
    }
  }

  async function ensureDailyBackupSnapshot(force = false) {
    const today = nowDateStr();
    const existingIdx = state.auto_backups.findIndex((b) => b.backup_date === today);
    if (!force && existingIdx !== -1) return null;

    const snapshotPayload = {
      exported_at: nowDateTimeStr(),
      app: 'SmartMart QR Attendance (3-Month Offline Backup)',
      settings: state.settings,
      staff: state.staff,
      attendance_logs: state.attendance_logs,
      daily_attendance: state.daily_attendance,
      approved_leaves: state.approved_leaves,
    };

    const jsonStr = JSON.stringify(snapshotPayload);
    const entry = {
      id: Date.now(),
      backup_date: today,
      created_at: nowDateTimeStr(),
      backup_type: force ? 'MANUAL' : 'AUTO_DAILY',
      staff_count: state.staff.length,
      log_count: state.attendance_logs.length,
      size_bytes: jsonStr.length,
      payload_json: jsonStr,
    };

    if (force) {
      state.auto_backups.unshift(entry);
    } else if (existingIdx === -1) {
      state.auto_backups.unshift(entry);
    }

    // Keep at least 100 days (3+ months) of snapshots without ever deleting live attendance logs
    const maxSnapshots = Math.max(95, Number(state.settings.backup_retention_days || 100));
    if (state.auto_backups.length > maxSnapshots) {
      state.auto_backups = state.auto_backups.slice(0, maxSnapshots);
    }

    await persist();
    return entry;
  }

  function exportBackupJson() {
    return JSON.stringify(
      {
        exported_at: nowDateTimeStr(),
        app: 'SmartMart QR Attendance (Offline 3-Month Backup)',
        version: 2,
        owner: state.owner,
        settings: state.settings,
        staff: state.staff,
        attendance_logs: state.attendance_logs,
        daily_attendance: state.daily_attendance,
        approved_leaves: state.approved_leaves,
        nextIds: state.nextIds,
      },
      null,
      2
    );
  }

  async function importBackupJson(jsonText) {
    const parsed = JSON.parse(jsonText);
    if (!parsed || !Array.isArray(parsed.staff) || !Array.isArray(parsed.attendance_logs)) {
      throw new Error('Invalid backup file format.');
    }
    const base = defaultData();
    state.staff = parsed.staff;
    state.attendance_logs = parsed.attendance_logs;
    state.daily_attendance = Array.isArray(parsed.daily_attendance) ? parsed.daily_attendance : [];
    state.approved_leaves = Array.isArray(parsed.approved_leaves) ? parsed.approved_leaves : [];
    state.settings = { ...base.settings, ...(parsed.settings || {}) };
    if (parsed.owner && parsed.owner.username && parsed.owner.passwordHash) {
      state.owner = parsed.owner;
    }
    state.nextIds = parsed.nextIds || {
      staff: state.staff.reduce((m, s) => Math.max(m, Number(s.id || 0)), 0) + 1,
      logs: state.attendance_logs.reduce((m, l) => Math.max(m, Number(l.id || 0)), 0) + 1,
      daily: state.daily_attendance.reduce((m, d) => Math.max(m, Number(d.id || 0)), 0) + 1,
      leaves: state.approved_leaves.reduce((m, l) => Math.max(m, Number(l.id || 0)), 0) + 1,
    };
    await persist();
    await ensureDailyBackupSnapshot(true);
    return state;
  }

  return {
    init,
    persist,
    getState: () => state,
    simpleHash,
    ensureDailyBackupSnapshot,
    exportBackupJson,
    importBackupJson,
  };
})();
