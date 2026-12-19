require('node:dns/promises').setServers(['1.1.1.1', '8.8.8.8']);
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
process.env.NODE_ENV = 'test';
require('dotenv').config({ path: path.join(__dirname, '.env') });

const assert = require('assert');
const http = require('http');
const axios = require('axios');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const moment = require('moment-hijri');
require('moment-timezone');

const connectDB = require('./config/db');
const app = require('./app');
const User = require('./models/User');
const ZakatRecord = require('./models/ZakatRecord');
const PastZakatRecord = require('./models/PastZakatRecord');
const PastRate = require('./models/PastRate');
const {
  parseStrictNumber,
  parseBooleanFlag,
  validateStrictIsoDate,
  MAX_YEARS_COUNT,
  DEFAULT_MAX_FINANCIAL_VALUE
} = require('./utils/numericValidation');

async function runTests() {
  let server;
  const createdUserEmails = [];
  let passed = 0;
  let failed = 0;

  const runCase = async (name, fn) => {
    try {
      await fn();
      console.log(`PASS: ${name}`);
      passed++;
    } catch (err) {
      console.error(`FAIL: ${name} -> ${err.message}`);
      failed++;
    }
  };

  try {
    await connectDB();
    const latestRate = await PastRate.findOne().sort({ date: -1 }).lean();
    assert.ok(latestRate, 'Requires at least one PastRate document');
    const silverRate = Number(latestRate.silverRatePerGram);
    const nisab = 612.36 * silverRate;

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseURL = `http://127.0.0.1:${port}`;

    const tag = `m1_14_${Date.now()}`;
    const userAEmail = `${tag}_a@example.com`;
    const userBEmail = `${tag}_b@example.com`;
    const pass = 'TestPassword123!';
    createdUserEmails.push(userAEmail, userBEmail);

    const hashedPassword = await bcrypt.hash(pass, 10);
    await User.create([
      { name: 'User A', email: userAEmail, password: hashedPassword, authProvider: 'local', role: 'user' },
      { name: 'User B', email: userBEmail, password: hashedPassword, authProvider: 'local', role: 'user' }
    ]);

    const loginA = await axios.post(`${baseURL}/api/auth/login`, { email: userAEmail, password: pass });
    const loginB = await axios.post(`${baseURL}/api/auth/login`, { email: userBEmail, password: pass });
    const authA = { headers: { Authorization: `Bearer ${loginA.data.token}` } };
    const authB = { headers: { Authorization: `Bearer ${loginB.data.token}` } };

    const feHelpersUrl = pathToFileURL(path.resolve(__dirname, '../frontend/src/utils/historyTotals.js')).href;
    const {
      formatDateOnlyDisplay,
      parseDateOnlyToLocalNoon,
      toLocalIsoDateString,
      getLastCalculatedDisplay
    } = await import(feHelpersUrl);

    console.log(`\n--- Running M1-M14 Phase 5 Regression Suite (${baseURL}) ---\n`);

    // =========================================================================
    // M1: String "false" Treated as True
    // =========================================================================
    await runCase('M1.1: parseBooleanFlag handles true, false, "true", "false", 1, 0, null, undefined & rejects invalid strings', () => {
      assert.deepStrictEqual(parseBooleanFlag(true, 'f'), { valid: true, value: true });
      assert.deepStrictEqual(parseBooleanFlag(false, 'f'), { valid: true, value: false });
      assert.deepStrictEqual(parseBooleanFlag('true', 'f'), { valid: true, value: true });
      assert.deepStrictEqual(parseBooleanFlag('false', 'f'), { valid: true, value: false });
      assert.deepStrictEqual(parseBooleanFlag(1, 'f'), { valid: true, value: true });
      assert.deepStrictEqual(parseBooleanFlag(0, 'f'), { valid: true, value: false });
      assert.deepStrictEqual(parseBooleanFlag('1', 'f'), { valid: true, value: true });
      assert.deepStrictEqual(parseBooleanFlag('0', 'f'), { valid: true, value: false });
      assert.deepStrictEqual(parseBooleanFlag(null, 'f', { defaultValue: false }), { valid: true, value: false });
      assert.deepStrictEqual(parseBooleanFlag(undefined, 'f', { defaultValue: false }), { valid: true, value: false });
      assert.strictEqual(parseBooleanFlag('maybe', 'f').valid, false);
      assert.strictEqual(parseBooleanFlag('yes', 'f').valid, false);
    });

    await runCase('M1.2: "false" behaves identically to false on /current, /past, /calculate-past & invalid flag returns 400', async () => {
      const cash = Math.round(nisab + 100000);
      const rBool = await axios.post(`${baseURL}/api/zakat/current`, { netCash: cash, isOneYearComplete: false });
      const rStr = await axios.post(`${baseURL}/api/zakat/current`, { netCash: cash, isOneYearComplete: 'false' });
      assert.strictEqual(rBool.data.zakatAmount, 0);
      assert.strictEqual(rStr.data.zakatAmount, 0);
      assert.strictEqual(rStr.data.hawlStatus, 'incomplete');

      const arrRes = await axios.post(`${baseURL}/api/zakat/calculate-past`, {
        years: [{ yearLabel: '1445', totalWealth: 200000, droppedBelowNisab: 'false' }]
      });
      assert.strictEqual(arrRes.data.timelineResults[0].droppedBelowNisab, false);
      assert.strictEqual(arrRes.data.grandTotalZakat, 5000);

      let badFlagStatus = null;
      try {
        await axios.post(`${baseURL}/api/zakat/current`, { netCash: 100000, isOneYearComplete: 'not_a_bool' });
      } catch (e) { badFlagStatus = e.response?.status; }
      assert.strictEqual(badFlagStatus, 400);
    });

    // =========================================================================
    // M2: yearsCount Upper Bound
    // =========================================================================
    await runCase(`M2: yearsCount enforces [1, ${MAX_YEARS_COUNT}] boundary on backend endpoints`, async () => {
      const validBound = await axios.post(`${baseURL}/api/zakat/past-dates`, {
        startDate: '2021-01-15',
        yearsCount: MAX_YEARS_COUNT
      });
      assert.strictEqual(validBound.status, 200);
      assert.strictEqual(validBound.data.dates.length, MAX_YEARS_COUNT);

      for (const badYears of [0, -1, 1.5, MAX_YEARS_COUNT + 1, 100, 'abc']) {
        let s = null;
        try {
          await axios.post(`${baseURL}/api/zakat/past-dates`, { startDate: '2021-01-15', yearsCount: badYears });
        } catch (e) { s = e.response?.status; }
        assert.strictEqual(s, 400, `Expected 400 for yearsCount=${badYears}, got ${s}`);
      }

      let bulkTooLong = null;
      try {
        await axios.post(`${baseURL}/api/zakat/calculate-past`, {
          years: Array.from({ length: MAX_YEARS_COUNT + 1 }, () => ({ totalWealth: 1000 }))
        });
      } catch (e) { bulkTooLong = e.response?.status; }
      assert.strictEqual(bulkTooLong, 400);
    });

    // =========================================================================
    // M3: Invalid Date Returns Controlled HTTP 400 (Never 500)
    // =========================================================================
    await runCase('M3: Malformed, impossible, leap-year, null, empty & pre-2021 dates return 400 instead of 500', async () => {
      assert.strictEqual(validateStrictIsoDate('2024-02-29', 'date').valid, true);
      assert.strictEqual(validateStrictIsoDate('2023-02-29', 'date').valid, false);
      assert.strictEqual(validateStrictIsoDate('2021-02-30', 'date').valid, false);

      for (const badDate of ['', null, 'invalid', '2023-02-29', '2021-02-30', '2020-12-31', { a: 1 }]) {
        let s = null;
        try {
          await axios.post(`${baseURL}/api/zakat/past-bulk`, {
            startDate: badDate,
            yearsCount: 1,
            wealthArray: [{ cash: 100000 }]
          });
        } catch (e) { s = e.response?.status; }
        assert.strictEqual(s, 400, `Expected 400 for date=${JSON.stringify(badDate)}, got ${s}`);
      }
    });

    // =========================================================================
    // M4: Hawl Not Met Shows Real Wealth & Nisab (Zakat = 0) & Saves Distinct State
    // =========================================================================
    await runCase('M4: Hawl incomplete shows actual wealth/nisab while keeping zakat=0 & supports all 4 states', async () => {
      const aboveNisabCash = Math.round(nisab + 150000);
      const belowNisabCash = Math.max(0, Math.floor(nisab - 5000));

      // State 1: Wealth >= Nisab, Hawl NOT completed
      const rIncompleteHigh = await axios.post(`${baseURL}/api/zakat/current`, {
        netCash: aboveNisabCash, goldGm: 0, silverGm: 0, isOneYearComplete: false
      });
      assert.strictEqual(rIncompleteHigh.data.totalWealth, aboveNisabCash);
      assert.ok(rIncompleteHigh.data.nisab > 0);
      assert.strictEqual(rIncompleteHigh.data.zakatAmount, 0);
      assert.strictEqual(rIncompleteHigh.data.isEligible, false);
      assert.strictEqual(rIncompleteHigh.data.meetsNisab, true);
      assert.strictEqual(rIncompleteHigh.data.hawlStatus, 'incomplete');

      // Saving actual assessed wealth with 0 Zakat and status is accepted & verified
      const saveIncomplete = await axios.post(`${baseURL}/api/zakat/save`, {
        type: 'Current Zakat',
        totalWealth: aboveNisabCash,
        zakatAmount: 0,
        status: 'Meets Nisab (Hawl Incomplete)',
        sourceInputs: { netCash: aboveNisabCash, goldGm: 0, silverGm: 0, isOneYearComplete: false }
      }, authA);
      assert.strictEqual(saveIncomplete.status, 201);
      assert.strictEqual(saveIncomplete.data.serverVerified, true);
      assert.strictEqual(saveIncomplete.data.data.totalWealth, aboveNisabCash);
      assert.strictEqual(saveIncomplete.data.data.zakatAmount, 0);

      // State 2: Wealth < Nisab, Hawl complete
      const rBelowNisab = await axios.post(`${baseURL}/api/zakat/current`, {
        netCash: belowNisabCash, isOneYearComplete: true
      });
      assert.strictEqual(rBelowNisab.data.meetsNisab, false);
      assert.strictEqual(rBelowNisab.data.hawlStatus, 'below_nisab');
      assert.strictEqual(rBelowNisab.data.zakatAmount, 0);

      // State 3: Hawl broken
      const rBroken = await axios.post(`${baseURL}/api/zakat/current`, {
        netCash: aboveNisabCash, isOneYearComplete: true, droppedBelowNisab: true
      });
      assert.strictEqual(rBroken.data.hawlStatus, 'broken');
      assert.strictEqual(rBroken.data.cycleBroken, true);
      assert.strictEqual(rBroken.data.zakatAmount, 0);

      // State 4: Eligible & due
      const rDue = await axios.post(`${baseURL}/api/zakat/current`, {
        netCash: aboveNisabCash, isOneYearComplete: true
      });
      assert.strictEqual(rDue.data.hawlStatus, 'complete');
      assert.strictEqual(rDue.data.isEligible, true);
      assert.ok(rDue.data.nextDueDateGregorian && rDue.data.nextDueDateHijri);
    });

    // =========================================================================
    // M5: Due Date Not Off-by-One Under -1 Day IST Rule
    // =========================================================================
    await runCase('M5: nextDueDateHijri & nextDueDateGregorian advance exactly +1 Hijri year without double -1 day subtraction', async () => {
      const cash = Math.round(nisab + 150000);
      const res = await axios.post(`${baseURL}/api/zakat/current`, {
        netCash: cash, isOneYearComplete: true
      });
      const hijriMonths = ["Muharram","Safar","Rabi' al-awwal","Rabi' al-thani","Jumada al-ula","Jumada al-akhira","Rajab","Sha'ban","Ramadan","Shawwal","Dhu al-Qi'dah","Dhu al-Hijjah"];
      const parseHijriStr = (str) => {
        const parts = str.replace(' AH', '').trim().split(' ');
        const day = Number(parts[0]);
        const year = Number(parts[parts.length - 1]);
        const month = parts.slice(1, -1).join(' ');
        return { day, month, year };
      };
      const curH = parseHijriStr(res.data.hijriDate);
      const dueH = parseHijriStr(res.data.nextDueDateHijri);

      assert.strictEqual(dueH.year, curH.year + 1, 'Due Hijri year must be +1');
      assert.strictEqual(dueH.month, curH.month, 'Due Hijri month must match');
      assert.strictEqual(dueH.day, curH.day, `Due Hijri day (${dueH.day}) must match current adjusted day (${curH.day}), not 1 day early`);

      // Verify Gregorian due date maps under -1 day IST back to dueH (fixing midnight/leap/TZ consistency)
      const checkM = moment(`${res.data.nextDueDateGregorian}T12:00:00+05:30`).tz('Asia/Kolkata').subtract(1, 'days');
      assert.strictEqual(checkM.iDate(), dueH.day);
      assert.strictEqual(hijriMonths[checkM.iMonth()], dueH.month);
      assert.strictEqual(checkM.iYear(), dueH.year);
    });

    // =========================================================================
    // M6: UTC / Local Date Shift Protection
    // =========================================================================
    await runCase('M6: /api/zakat/rates returns IST YYYY-MM-DD date & frontend helpers preserve date-only strings without UTC shift', async () => {
      const rateRes = await axios.get(`${baseURL}/api/zakat/rates`);
      assert.strictEqual(rateRes.status, 200);
      assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(rateRes.data.date), `Expected IST YYYY-MM-DD date, got ${rateRes.data.date}`);

      assert.strictEqual(formatDateOnlyDisplay('2027-12-08'), '08-12-2027');
      assert.strictEqual(formatDateOnlyDisplay('2026-01-01T00:00:00.000Z'), '01-01-2026');
      const localNoon = parseDateOnlyToLocalNoon('2027-12-08');
      assert.strictEqual(localNoon.getFullYear(), 2027);
      assert.strictEqual(localNoon.getMonth(), 11);
      assert.strictEqual(localNoon.getDate(), 8);
      assert.strictEqual(toLocalIsoDateString(new Date(2026, 0, 5, 0, 10, 0)), '2026-01-05');
    });

    // =========================================================================
    // M7, M8, M9: Delete Error Visibility, No Stale localStorage Fallback, Empty Last Calculated
    // =========================================================================
    await runCase('M7/M8/M9: Dashboard/Profile delete, error surfacing, stale fallback removal & Last Calculated empty state', async () => {
      // M9 unit checks: no records, 1 record, multiple records, deleted -> empty
      assert.strictEqual(getLastCalculatedDisplay([]), 'Not calculated yet');
      assert.strictEqual(getLastCalculatedDisplay([{ _id: 'x' }]), 'Not calculated yet');
      const single = getLastCalculatedDisplay([{ createdAt: '2026-12-19T06:30:00.000Z' }]);
      assert.ok(single.includes('-12-2026') && !single.includes('Not calculated'));
      const multi = getLastCalculatedDisplay([
        { createdAt: '2026-10-01T06:30:00.000Z' },
        { createdAt: '2026-12-15T06:30:00.000Z' }
      ]);
      assert.ok(multi.includes('15-12-2026'));

      // Backend delete isolation & error codes (User B cannot delete User A's record)
      const histA = await axios.get(`${baseURL}/api/zakat/history`, authA);
      const recAId = histA.data.data[0]._id;
      let crossDelStatus = null;
      try {
        await axios.delete(`${baseURL}/api/zakat/${recAId}`, authB);
      } catch (e) { crossDelStatus = e.response?.status; }
      assert.strictEqual(crossDelStatus, 404);

      const okDel = await axios.delete(`${baseURL}/api/zakat/${recAId}`, authA);
      assert.strictEqual(okDel.status, 200);

      // Verify Dashboard.jsx & AuthContext.jsx source safeguards
      const dashSrc = fs.readFileSync(path.resolve(__dirname, '../frontend/src/pages/Dashboard.jsx'), 'utf8');
      assert.ok(!dashSrc.includes("localStorage.getItem('zakatHistory')"), 'Dashboard must not read unscoped stale localStorage zakatHistory');
      assert.ok(dashSrc.includes('getLastCalculatedDisplay(history)'), 'Dashboard must use getLastCalculatedDisplay');
      assert.ok(dashSrc.includes('Failed to delete calculation record'), 'Dashboard must surface delete failures cleanly');
    });

    // =========================================================================
    // M10: Huge Values Overflow Protection
    // =========================================================================
    await runCase('M10: Reject huge values, MAX_SAFE_INTEGER, Infinity, NaN, exponential notation & arithmetic overflow with 400 (zero null results)', async () => {
      assert.strictEqual(parseStrictNumber(0, 'x', { min: 0 }).value, 0);
      assert.strictEqual(parseStrictNumber('133333.33', 'x', { min: 0 }).value, 133333.33);
      assert.strictEqual(parseStrictNumber(DEFAULT_MAX_FINANCIAL_VALUE, 'x', { min: 0 }).valid, true);
      assert.strictEqual(parseStrictNumber(DEFAULT_MAX_FINANCIAL_VALUE + 1, 'x', { min: 0 }).valid, false);
      assert.strictEqual(parseStrictNumber(Number.MAX_SAFE_INTEGER, 'x', { min: 0 }).valid, false);
      assert.strictEqual(parseStrictNumber('1e20', 'x', { min: 0 }).valid, false);

      for (const payload of [
        { netCash: 1e308, goldGm: 0, silverGm: 0, isOneYearComplete: true },
        { netCash: Number.MAX_SAFE_INTEGER, goldGm: 0, silverGm: 0, isOneYearComplete: true },
        { netCash: '1e25', goldGm: 0, silverGm: 0, isOneYearComplete: true },
        { netCash: 0, goldGm: DEFAULT_MAX_FINANCIAL_VALUE + 100, silverGm: 0, isOneYearComplete: true }
      ]) {
        let s = null;
        try {
          await axios.post(`${baseURL}/api/zakat/current`, payload);
        } catch (e) { s = e.response?.status; }
        assert.strictEqual(s, 400, `Expected 400 for overflow payload ${JSON.stringify(payload)}, got ${s}`);
      }
    });

    // =========================================================================
    // M11 & M12: 404 Route & Single GSI Initialization
    // =========================================================================
    await runCase('M11/M12: Catch-all NotFound route configured & GoogleLoginButton guards against duplicate initialization', () => {
      const appSrc = fs.readFileSync(path.resolve(__dirname, '../frontend/src/App.jsx'), 'utf8');
      assert.ok(appSrc.includes('<Route path="*" element={<NotFound />} />'));
      assert.ok(fs.existsSync(path.resolve(__dirname, '../frontend/src/pages/NotFound.jsx')));

      const gsiSrc = fs.readFileSync(path.resolve(__dirname, '../frontend/src/components/GoogleLoginButton.jsx'), 'utf8');
      assert.ok(gsiSrc.includes('gsiInitializedClientId !== clientId'));
      assert.ok(gsiSrc.includes('sharedCredentialCallback'));
      assert.ok(gsiSrc.includes('cancelled = true'));
    });

    // =========================================================================
    // M13: Security Headers (Helmet) & M14: Hijri Date Consistency
    // =========================================================================
    await runCase('M13/M14: Express responses include Helmet security headers & Hijri -1 day IST adjustment is consistent across endpoints', async () => {
      const healthRes = await axios.get(`${baseURL}/api/health`);
      assert.strictEqual(healthRes.headers['x-content-type-options'], 'nosniff');
      assert.strictEqual(healthRes.headers['x-frame-options'], 'SAMEORIGIN');
      assert.strictEqual(healthRes.headers['cross-origin-opener-policy'], 'same-origin-allow-popups');
      assert.strictEqual(healthRes.headers['cross-origin-resource-policy'], 'cross-origin');
      assert.strictEqual(healthRes.headers['x-powered-by'], undefined);

      // M14 consistency check: /rates and /current produce exact matching adjusted Hijri date for today IST
      const rateRes = await axios.get(`${baseURL}/api/zakat/rates`);
      const calcRes = await axios.post(`${baseURL}/api/zakat/current`, { netCash: Math.round(nisab + 100000), isOneYearComplete: true });
      assert.strictEqual(calcRes.data.hijriDate, rateRes.data.hijriDate);
    });

    console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    const users = await User.find({ email: { $in: createdUserEmails } }).select('_id');
    const userIds = users.map((u) => u._id);
    if (userIds.length > 0) {
      await ZakatRecord.deleteMany({ userId: { $in: userIds } });
      await PastZakatRecord.deleteMany({ userId: { $in: userIds } });
    }
    await User.deleteMany({ email: { $in: createdUserEmails } });
    if (server) await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
  }
}

runTests().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
