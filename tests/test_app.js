const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// Use isolated temp DB & backup directory before loading app modules
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smartmart-test-'));
const config = require('../src/config');
config.DB_PATH = path.join(tmpRoot, 'test.db');
config.DEFAULT_BACKUP_DIR = path.join(tmpRoot, 'backups');
config.SECRET_PATH = path.join(tmpRoot, '.session_secret');
fs.mkdirSync(config.DEFAULT_BACKUP_DIR, { recursive: true });

const { getDb, closeDb, getLocalDate, setSettings } = require('../src/db');
const { processQrScan } = require('../src/attendance');
const { performBackup } = require('../src/backup');
const { createApp } = require('../server');

async function runTests() {
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  let cookieHeader = '';

  async function req(method, urlPath, body = null) {
    const headers = {};
    if (cookieHeader) headers.Cookie = cookieHeader;
    if (body !== null) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      cookieHeader = setCookie.split(';')[0];
    }
    return res;
  }

  try {
    console.log('1. Testing unauthenticated owner route protection...');
    const unauth = await req('GET', '/api/staff');
    assert.equal(unauth.status, 401);

    console.log('2. Testing owner login...');
    const badLogin = await req('POST', '/api/auth/login', {
      username: 'owner',
      password: 'wrong',
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await req('POST', '/api/auth/login', {
      username: 'owner',
      password: 'admin123',
    });
    assert.equal(goodLogin.status, 200);
    const loginJson = await goodLogin.json();
    assert.equal(loginJson.owner.username, 'owner');

    console.log('3. Testing staff registration & QR/ID card generation...');
    const staff1Res = await req('POST', '/api/staff', {
      emp_id: 'SM001',
      full_name: 'Karthik Raja',
      mobile: '9876543210',
      designation: 'Cashier',
      joining_date: getLocalDate(),
      duty_start: '09:00',
      duty_end: '18:00',
      monthly_salary: 15000,
      per_day_salary: 500,
    });
    assert.equal(staff1Res.status, 201);
    const staff1 = (await staff1Res.json()).staff;

    const staff2Res = await req('POST', '/api/staff', {
      emp_id: 'SM002',
      full_name: 'Priya Dharshini',
      mobile: '9876500011',
      designation: 'Billing Executive',
      joining_date: getLocalDate(),
      duty_start: '09:00',
      duty_end: '18:00',
      monthly_salary: 18000,
      per_day_salary: 600,
    });
    assert.equal(staff2Res.status, 201);

    // Duplicate Employee ID should fail with 409
    const dupStaffRes = await req('POST', '/api/staff', {
      emp_id: 'sm001',
      full_name: 'Duplicate',
      mobile: '9000000000',
      designation: 'Helper',
    });
    assert.equal(dupStaffRes.status, 409);

    // QR PNG & PDF ID Card
    const qrRes = await req('GET', `/api/staff/${staff1.id}/qr.png`);
    assert.equal(qrRes.status, 200);
    const qrBuf = Buffer.from(await qrRes.arrayBuffer());
    assert.equal(qrBuf.slice(0, 4).toString('hex'), '89504e47'); // PNG signature

    const idCardPdfRes = await req('GET', `/api/staff/${staff1.id}/idcard.pdf`);
    assert.equal(idCardPdfRes.status, 200);
    const idCardBuf = Buffer.from(await idCardPdfRes.arrayBuffer());
    assert.equal(idCardBuf.slice(0, 4).toString('utf8'), '%PDF');

    console.log('4. Testing QR scan IN/OUT, duplicate guard & late arrival...');
    const db = getDb();
    setSettings(db, { grace_period_minutes: '10', min_scan_interval_seconds: '60' });

    const todayParts = getLocalDate().split('-').map(Number);
    const makeTime = (h, m, s = 0) =>
      new Date(todayParts[0], todayParts[1] - 1, todayParts[2], h, m, s);

    // SM001 arrives at 09:05 -> ON TIME (within 10m grace)
    const scan1 = processQrScan('SM001', { nowDate: makeTime(9, 5, 0) });
    assert.equal(scan1.ok, true);
    assert.equal(scan1.scan_type, 'IN');
    assert.equal(scan1.status, 'ON TIME');

    // Duplicate scan 20 seconds later -> rejected
    const dupScan = processQrScan('SM001', { nowDate: makeTime(9, 5, 20) });
    assert.equal(dupScan.ok, false);
    assert.equal(dupScan.duplicate, true);

    // SM002 arrives at 09:25 -> LATE (25 min past 09:00, grace 10m)
    const scan2 = processQrScan('SM002', { nowDate: makeTime(9, 25, 0) });
    assert.equal(scan2.ok, true);
    assert.equal(scan2.scan_type, 'IN');
    assert.equal(scan2.status, 'LATE');
    assert.equal(scan2.late_minutes, 25);

    // SM001 scans OUT at 19:00 -> 9h 55m worked (55m overtime)
    const scan1Out = processQrScan('SM001', { nowDate: makeTime(19, 0, 0) });
    assert.equal(scan1Out.ok, true);
    assert.equal(scan1Out.scan_type, 'OUT');
    assert.equal(scan1Out.total_work_minutes, 595);

    // SM001 third scan at 19:05 -> IN (RE-ENTRY)
    const scan1Third = processQrScan('SM001', { nowDate: makeTime(19, 5, 0) });
    assert.equal(scan1Third.ok, true);
    assert.equal(scan1Third.scan_type, 'IN');
    assert.equal(scan1Third.status, 'RE-ENTRY');

    console.log('5. Testing real-time dashboard KPIs...');
    const dashRes = await req('GET', '/api/dashboard');
    assert.equal(dashRes.status, 200);
    const dash = await dashRes.json();
    assert.equal(dash.kpis.total_staff, 2);
    assert.equal(dash.kpis.present_staff, 2);
    assert.equal(dash.kpis.absent_staff, 0);
    assert.equal(dash.kpis.late_staff, 1);
    assert.equal(dash.kpis.currently_working, 2);

    console.log('6. Testing monthly salary calculation & PDF payslip...');
    const salSaveRes = await req('POST', '/api/salary/save', {
      month: todayParts[1],
      year: todayParts[0],
      adjustments: [{ staff_id: staff1.id, bonus: 500, other_deductions: 0 }],
      finalize: true,
    });
    assert.equal(salSaveRes.status, 200);
    const salJson = await salSaveRes.json();
    const s1Pay = salJson.items.find((i) => i.emp_id === 'SM001');
    assert.equal(s1Pay.bonus, 500);
    assert.equal(s1Pay.status, 'FINALIZED');

    const payslipRes = await req(
      'GET',
      `/api/salary/${staff1.id}/payslip.pdf?month=${todayParts[1]}&year=${todayParts[0]}`
    );
    assert.equal(payslipRes.status, 200);
    const payslipBuf = Buffer.from(await payslipRes.arrayBuffer());
    assert.equal(payslipBuf.slice(0, 4).toString('utf8'), '%PDF');

    console.log('7. Testing all 7 Excel and PDF reports...');
    const reportTypes = ['daily', 'weekly', 'monthly', 'late', 'absent', 'working_hours', 'salary'];
    for (const type of reportTypes) {
      const xlsxRes = await req(
        'GET',
        `/api/reports/export?type=${type}&format=xlsx&month=${todayParts[1]}&year=${todayParts[0]}`
      );
      assert.equal(xlsxRes.status, 200, `${type} xlsx failed`);
      const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
      assert.equal(xlsxBuf.slice(0, 2).toString('utf8'), 'PK', `${type} not valid xlsx zip`);

      const pdfRes = await req(
        'GET',
        `/api/reports/export?type=${type}&format=pdf&month=${todayParts[1]}&year=${todayParts[0]}`
      );
      assert.equal(pdfRes.status, 200, `${type} pdf failed`);
      const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
      assert.equal(pdfBuf.slice(0, 4).toString('utf8'), '%PDF', `${type} not valid pdf`);
    }

    console.log('8. Testing SQLite database backup...');
    const bak = await performBackup('MANUAL');
    assert.equal(bak.status, 'SUCCESS');
    assert.equal(fs.existsSync(bak.filepath), true);

    console.log('9. Testing logout...');
    const logoutRes = await req('POST', '/api/auth/logout');
    assert.equal(logoutRes.status, 200);
    const postLogout = await req('GET', '/api/staff');
    assert.equal(postLogout.status, 401);

    console.log('\nALL TESTS PASSED SUCCESSFULLY!');
  } finally {
    server.close();
    closeDb();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
