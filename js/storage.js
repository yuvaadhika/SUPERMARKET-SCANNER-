window.SmartStorage = (function () {
  const DB_NAME = 'SmartMartSimpleDB_v3';
  const DB_VERSION = 1;
  const FALLBACK_KEY = 'smartmart_simple_fallback_v3';

  let idb = null;
  let state = null;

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

  function defaultStaff3() {
    return [
      {
        id: 1,
        emp_id: 'SM001',
        full_name: 'Ammu',
        mobile: '',
        designation: 'Worker',
        duty_start: '16:00',
        duty_end: '22:00',
        photo_data: '',
        is_active: true,
      },
      {
        id: 2,
        emp_id: 'SM002',
        full_name: 'Prasana',
        mobile: '',
        designation: 'Worker',
        duty_start: '16:30',
        duty_end: '21:30',
        photo_data: '',
        is_active: true,
      },
      {
        id: 3,
        emp_id: 'SM003',
        full_name: 'Shalini',
        mobile: '',
        designation: 'Worker',
        duty_start: '13:00',
        duty_end: '19:00',
        photo_data: '',
        is_active: true,
      },
    ];
  }

  function defaultData() {
    return {
      owner: {
        username: 'admin',
        passwordHash: simpleHash('13579'),
      },
      settings: {
        supermarket_name: 'SmartMart Supermarket',
        grace_period_minutes: 10,
        min_scan_interval_seconds: 0,
        backup_retention_days: 100,
      },
      staff: defaultStaff3(),
      attendance_logs: [],
      daily_attendance: [],
      auto_backups: [],
      nextIds: { staff: 4, logs: 1, daily: 1 },
    };
  }

  function openIdb() {
    return new Promise((resolve) => {
      if (!window.indexedDB) return resolve(null);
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
        const req = tx.objectStore('app_state').get('main');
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
        tx.objectStore('app_state').put({ key: 'main', value });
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
    if (idb) loaded = await readFromIdb(idb);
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
        auto_backups: Array.isArray(loaded.auto_backups) ? loaded.auto_backups : [],
      };
      if (state.settings.min_scan_interval_seconds === 60) {
        state.settings.min_scan_interval_seconds = 0;
      }
    } else {
      state = base;
    }

    await persist();
    await ensureDailyBackupSnapshot(false);
    return state;
  }

  async function persist() {
    if (idb) await writeToIdb(idb, state);
    try {
      localStorage.setItem(FALLBACK_KEY, JSON.stringify(state));
    } catch { }
  }

  async function ensureDailyBackupSnapshot(force = false) {
    const today = nowDateStr();
    const exists = state.auto_backups.some((b) => b.backup_date === today);
    if (!force && exists) return null;

    const payload = JSON.stringify({
      exported_at: nowDateTimeStr(),
      settings: state.settings,
      staff: state.staff,
      attendance_logs: state.attendance_logs,
      daily_attendance: state.daily_attendance,
    });

    const entry = {
      id: Date.now(),
      backup_date: today,
      created_at: nowDateTimeStr(),
      backup_type: force ? 'MANUAL' : 'AUTO_DAILY',
      staff_count: state.staff.length,
      log_count: state.attendance_logs.length,
      size_bytes: payload.length,
      payload_json: payload,
    };

    state.auto_backups.unshift(entry);
    const keep = Math.max(95, Number(state.settings.backup_retention_days || 100));
    if (state.auto_backups.length > keep) {
      state.auto_backups = state.auto_backups.slice(0, keep);
    }
    await persist();
    return entry;
  }

  function exportBackupJson() {
    return JSON.stringify(
      {
        exported_at: nowDateTimeStr(),
        app: 'SmartMart QR Attendance (3-Month Backup)',
        owner: state.owner,
        settings: state.settings,
        staff: state.staff,
        attendance_logs: state.attendance_logs,
        daily_attendance: state.daily_attendance,
        nextIds: state.nextIds,
      },
      null,
      2
    );
  }

  async function importBackupJson(jsonText) {
    const parsed = JSON.parse(jsonText);
    if (!parsed || !Array.isArray(parsed.staff) || !Array.isArray(parsed.attendance_logs)) {
      throw new Error('Invalid backup JSON file.');
    }
    state.staff = parsed.staff;
    state.attendance_logs = parsed.attendance_logs;
    state.daily_attendance = Array.isArray(parsed.daily_attendance) ? parsed.daily_attendance : [];
    if (parsed.settings) state.settings = { ...state.settings, ...parsed.settings };
    state.nextIds = parsed.nextIds || {
      staff: state.staff.reduce((m, s) => Math.max(m, Number(s.id || 0)), 0) + 1,
      logs: state.attendance_logs.reduce((m, l) => Math.max(m, Number(l.id || 0)), 0) + 1,
      daily: state.daily_attendance.reduce((m, d) => Math.max(m, Number(d.id || 0)), 0) + 1,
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
