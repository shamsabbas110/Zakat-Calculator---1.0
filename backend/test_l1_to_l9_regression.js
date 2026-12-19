require('node:dns/promises').setServers(['1.1.1.1', '8.8.8.8']);
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { execFileSync } = require('child_process');
process.env.NODE_ENV = 'test';
require('dotenv').config({ path: path.join(__dirname, '.env') });

const assert = require('assert');
const http = require('http');
const axios = require('axios');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const connectDB = require('./config/db');
const app = require('./app');
const User = require('./models/User');
const ZakatRecord = require('./models/ZakatRecord');
const PastRate = require('./models/PastRate');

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
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseURL = `http://127.0.0.1:${port}`;

    const feHelpersUrl = pathToFileURL(path.resolve(__dirname, '../frontend/src/utils/historyTotals.js')).href;
    const {
      formatINR,
      formatDateOnlyDisplay
    } = await import(feHelpersUrl);

    const readFe = (relPath) => fs.readFileSync(path.resolve(__dirname, '../frontend', relPath), 'utf8');

    const tag = `l1_9_${Date.now()}`;
    const userEmail = `${tag}_u@example.com`;
    const pass = 'TestPassword123!';
    createdUserEmails.push(userEmail);
    const hashedPassword = await bcrypt.hash(pass, 10);
    const userDoc = await User.create({
      name: 'Phase 6 Tester',
      email: userEmail,
      password: hashedPassword,
      authProvider: 'local',
      role: 'user'
    });

    const loginRes = await axios.post(`${baseURL}/api/auth/login`, { email: userEmail, password: pass });
    const authHeaders = { headers: { Authorization: `Bearer ${loginRes.data.token}` } };

    // M2 + L5: /rates coverage metadata & future/out-of-range guards
    await runCase('M2 & L5: /api/zakat/rates reports DB minSupportedDate, maxSupportedDate, and maxSupportedYears', async () => {
      const oldest = await PastRate.findOne().sort({ date: 1 }).lean();
      const newest = await PastRate.findOne().sort({ date: -1 }).lean();
      assert.ok(oldest && newest, 'PastRate must contain historical records');

      const res = await axios.get(`${baseURL}/api/zakat/rates`);
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.data.minSupportedDate, '2021-01-01');
      assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(res.data.maxSupportedDate), 'maxSupportedDate should be YYYY-MM-DD');
      assert.strictEqual(res.data.maxSupportedDate, new Date(newest.date).toISOString().split('T')[0]);
      assert.ok(Number.isInteger(res.data.maxSupportedYears) && res.data.maxSupportedYears >= 1 && res.data.maxSupportedYears <= 25);
    });

    await runCase('M2 & L5: /past-bulk rejects all-future dates cleanly with HTTP 400 instead of returning ₹0', async () => {
      let thrown = null;
      try {
        await axios.post(`${baseURL}/api/zakat/past-bulk`, {
          startDate: '2029-01-15',
          yearsCount: 1,
          wealthArray: [{ cash: 100000, goldGm: 0, silverGm: 0 }]
        });
      } catch (e) {
        thrown = e;
      }
      assert.ok(thrown && thrown.response, 'Expected HTTP error');
      assert.strictEqual(thrown.response.status, 400);
    });

    // M13: Vercel security headers
    await runCase('M13: frontend/vercel.json includes CSP and hardening security headers alongside SPA rewrite', async () => {
      const vercelCfg = JSON.parse(readFe('vercel.json'));
      assert.ok(Array.isArray(vercelCfg.rewrites) && vercelCfg.rewrites.length > 0, 'SPA rewrite must remain');
      assert.ok(Array.isArray(vercelCfg.headers) && vercelCfg.headers.length > 0, 'Security headers block required');
      const rootHeaders = vercelCfg.headers.find((h) => h.source === '/(.*)');
      assert.ok(rootHeaders && Array.isArray(rootHeaders.headers), 'Catch-all headers rule required');
      const map = Object.fromEntries(rootHeaders.headers.map((h) => [h.key, h.value]));
      assert.strictEqual(map['X-Content-Type-Options'], 'nosniff');
      assert.strictEqual(map['X-Frame-Options'], 'SAMEORIGIN');
      assert.ok(map['Referrer-Policy'], 'Referrer-Policy required');
      assert.ok(map['Strict-Transport-Security'], 'HSTS required');
      assert.strictEqual(map['Cross-Origin-Opener-Policy'], 'same-origin-allow-popups');
      assert.ok(map['Content-Security-Policy'].includes('https://accounts.google.com'), 'CSP must allow Google Identity');
      assert.ok(map['Content-Security-Policy'].includes('https://*.onrender.com') || map['Content-Security-Policy'].includes('https://zakat-calculator-backend-1-0.onrender.com'), 'CSP must allow Render backend');
    });

    // L1: Formatting consistency
    await runCase('L1: formatINR formats Indian currency grouping cleanly and pages reuse shared formatINR', async () => {
      assert.strictEqual(formatINR(257500), '₹2,57,500.00');
      assert.strictEqual(formatINR(38607.47), '₹38,607.47');
      assert.strictEqual(formatINR(0), '₹0.00');
      assert.strictEqual(formatDateOnlyDisplay('2025-03-15'), '15-03-2025');

      for (const file of ['src/pages/Dashboard.jsx', 'src/pages/Profile.jsx', 'src/pages/CurrentZakat.jsx', 'src/pages/MissedZakat.jsx', 'src/pages/Admin.jsx']) {
        const src = readFe(file);
        assert.ok(src.includes('formatINR('), `${file} should use formatINR`);
        assert.ok(!src.includes('.toFixed(3)'), `${file} should not display 3-decimal Nisab values`);
      }
    });

    // L2 & L3: Accessibility attributes & semantic Hawl checkbox
    await runCase('L2 & L3: CurrentZakat Hawl checkbox & form labels across CurrentZakat, MissedZakat, and Admin are properly associated', async () => {
      const currSrc = readFe('src/pages/CurrentZakat.jsx');
      const cssSrc = readFe('src/styles/global.css');
      assert.ok(currSrc.includes('<label') && currSrc.includes('htmlFor="hasHawl"'), 'Hawl toggle must use semantic label');
      assert.ok(currSrc.includes('id="hasHawl"') && currSrc.includes('type="checkbox"'), 'Hawl toggle must use checkbox input');
      assert.ok(currSrc.includes("e.key === 'Enter'"), 'Hawl toggle should support Enter key');
      assert.ok(cssSrc.includes('.toggle-group--interactive:focus-within') && cssSrc.includes('.sr-only'), 'Global CSS must include focus-within & sr-only');

      assert.ok(currSrc.includes('htmlFor="netCash"') && currSrc.includes('id="netCash"'));
      assert.ok(currSrc.includes('htmlFor="goldGm"') && currSrc.includes('id="goldGm"'));
      assert.ok(currSrc.includes('htmlFor="silverGm"') && currSrc.includes('id="silverGm"'));

      const missedSrc = readFe('src/pages/MissedZakat.jsx');
      assert.ok(missedSrc.includes('htmlFor="missed-years-count"') && missedSrc.includes('id="missed-years-count"'));
      assert.ok(missedSrc.includes('htmlFor="missed-start-date"') && missedSrc.includes('id="missed-start-date"'));
      assert.ok(missedSrc.includes('missed-cash-${index}') && missedSrc.includes('missed-gold-${index}') && missedSrc.includes('missed-silver-${index}'));
      assert.ok(missedSrc.includes('htmlFor="missed-restart-date"') && missedSrc.includes('id="missed-restart-date"'));

      const adminSrc = readFe('src/pages/Admin.jsx');
      assert.ok(adminSrc.includes('htmlFor="admin-gold-rate"') && adminSrc.includes('id="admin-gold-rate"'));
      assert.ok(adminSrc.includes('htmlFor="admin-silver-rate"') && adminSrc.includes('id="admin-silver-rate"'));
    });

    // L4: Optional Gold/Silver in MissedZakat + backend /past-bulk cash-only calculation & C3 safety
    await runCase('L4: MissedZakat gold/silver inputs are optional, normalized to 0, while backend rejects invalid negative/empty payloads', async () => {
      const missedSrc = readFe('src/pages/MissedZakat.jsx');
      const cashLine = missedSrc.split('\n').find((l) => l.includes('missed-cash-${index}') && l.includes('<input')) || '';
      const goldLine = missedSrc.split('\n').find((l) => l.includes('missed-gold-${index}') && l.includes('<input')) || '';
      const silverLine = missedSrc.split('\n').find((l) => l.includes('missed-silver-${index}') && l.includes('<input')) || '';
      assert.ok(cashLine.includes('required'), 'Cash input keeps required attribute');
      assert.ok(!goldLine.includes('required'), 'Gold input must not have required attribute');
      assert.ok(!silverLine.includes('required'), 'Silver input must not have required attribute');

      const validRes = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
        startDate: '2024-03-10',
        yearsCount: 1,
        wealthArray: [{ cash: 200000, goldGm: 0, silverGm: 0 }]
      });
      assert.strictEqual(validRes.status, 200);
      assert.strictEqual(validRes.data.yearlyBreakdown.length, 1);
      assert.strictEqual(validRes.data.yearlyBreakdown[0].userWealth, 200000);

      let badRes = null;
      try {
        await axios.post(`${baseURL}/api/zakat/past-bulk`, {
          startDate: '2024-03-10',
          yearsCount: 1,
          wealthArray: [{ cash: 200000, goldGm: -5, silverGm: 0 }]
        });
      } catch (e) {
        badRes = e;
      }
      assert.strictEqual(badRes?.response?.status, 400);
    });

    // L5 Frontend check: MissedZakat dynamic selector
    await runCase('L5: MissedZakat dynamically renders supported years from /rates instead of hardcoded 5 years', async () => {
      const missedSrc = readFe('src/pages/MissedZakat.jsx');
      assert.ok(!missedSrc.includes('[1, 2, 3, 4, 5].map'), 'Hardcoded 5-year list must be removed');
      assert.ok(missedSrc.includes('supportedRange.maxSupportedYears'), 'Selector must bind to supportedRange.maxSupportedYears');
      assert.ok(missedSrc.includes("API.get('/rates')"), 'MissedZakat must fetch /rates');
    });

    // L7: IST date formatting across distinct OS timezones
    await runCase('L7: Date-only formatting stays consistent across Asia/Kolkata, America/New_York, and Asia/Dhaka', async () => {
      const script = `
        import(${JSON.stringify(feHelpersUrl)}).then(({ formatDateOnlyDisplay, toLocalIsoDateString }) => {
          const disp = formatDateOnlyDisplay('2025-03-15T00:00:00.000Z');
          const localIso = toLocalIsoDateString(new Date(2025, 2, 15, 23, 30, 0));
          if (disp !== '15-03-2025' || localIso !== '2025-03-15') {
            process.exit(2);
          }
          process.stdout.write('OK');
        });
      `;
      for (const tz of ['Asia/Kolkata', 'America/New_York', 'Asia/Dhaka']) {
        const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
          env: { ...process.env, TZ: tz },
          encoding: 'utf8'
        });
        assert.strictEqual(out.trim(), 'OK', `Failed in timezone ${tz}`);
      }
      const currSrc = readFe('src/pages/CurrentZakat.jsx');
      assert.ok(currSrc.includes('formatDateOnlyDisplay(isoStr)') || currSrc.includes('formatDateOnlyDisplay(marketData.date)'), 'CurrentZakat must display IST date via formatDateOnlyDisplay');
    });

    // L8: Auto-save error handling & retry with preserved idempotencyKey
    await runCase('L8: CurrentZakat & MissedZakat handle save errors cleanly with Retry Save and same idempotencyKey', async () => {
      const currSrc = readFe('src/pages/CurrentZakat.jsx');
      const missedSrc = readFe('src/pages/MissedZakat.jsx');
      assert.ok(currSrc.includes("Couldn't save to history. Please try again.") && currSrc.includes('Retry Save'));
      assert.ok(missedSrc.includes("Couldn't save to history. Please try again.") && missedSrc.includes('Retry Save'));
      assert.ok(currSrc.includes('saveCurrentRecord(pendingSavePayload)') && missedSrc.includes('saveMissedRecord(pendingSavePayload)'));

      const retryKey = `l8_retry_${Date.now()}`;
      // First save attempt fails validation (never saved)
      let failErr = null;
      try {
        await axios.post(`${baseURL}/api/zakat/save`, {
          type: 'Current Zakat',
          totalWealth: -10,
          zakatAmount: 0,
          status: 'Below Nisab',
          idempotencyKey: retryKey
        }, authHeaders);
      } catch (e) {
        failErr = e;
      }
      assert.strictEqual(failErr?.response?.status, 400);

      // Retry with same idempotencyKey succeeds once
      const retrySuccess = await axios.post(`${baseURL}/api/zakat/save`, {
        type: 'Current Zakat',
        totalWealth: 250000,
        zakatAmount: 6250,
        status: 'Zakat Due',
        idempotencyKey: retryKey
      }, authHeaders);
      assert.strictEqual(retrySuccess.status, 201);

      // Second retry with same idempotencyKey deduplicates safely
      const dedupRes = await axios.post(`${baseURL}/api/zakat/save`, {
        type: 'Current Zakat',
        totalWealth: 250000,
        zakatAmount: 6250,
        status: 'Zakat Due',
        idempotencyKey: retryKey
      }, authHeaders);
      assert.strictEqual(dedupRes.status, 200);
      assert.strictEqual(dedupRes.data.duplicate, true);
    });

    // L9: AuthContext softened 409 copy + registerLimiter throttling
    await runCase('L9: AuthContext masks duplicate email UI confirmation and backend registerLimiter throttles repeated failed probes', async () => {
      const authCtxSrc = readFe('src/context/AuthContext.jsx');
      assert.ok(authCtxSrc.includes('err.response?.status === 409'), 'AuthContext should handle 409 carefully');
      assert.ok(authCtxSrc.includes('Unable to complete registration with these details'), 'AuthContext should display non-confirming message');

      // Ensure duplicate email keeps HTTP 409 and creates zero duplicate users
      let dupErr = null;
      try {
        await axios.post(`${baseURL}/api/auth/register`, {
          name: 'Dup Probe',
          email: userEmail,
          password: 'ValidPassword123!'
        });
      } catch (e) {
        dupErr = e;
      }
      assert.strictEqual(dupErr?.response?.status, 409);
      const count = await User.countDocuments({ email: userEmail });
      assert.strictEqual(count, 1);

      // Exhaust registerLimiter (max: 25, we already made 1 failed request above -> 24 more failed, 25th triggers 429)
      let hit429 = false;
      for (let i = 0; i < 28; i++) {
        try {
          await axios.post(`${baseURL}/api/auth/register`, {
            name: 'Rate Probe',
            email: userEmail,
            password: 'ValidPassword123!'
          });
        } catch (e) {
          if (e.response?.status === 429) {
            hit429 = true;
            assert.ok(e.response.headers['retry-after'], 'Retry-After header expected on 429');
            break;
          }
        }
      }
      assert.ok(hit429, 'Expected registerLimiter to return HTTP 429 after repeated failed probes');
    });

    console.log(`\nSummary: ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    if (createdUserEmails.length > 0) {
      const users = await User.find({ email: { $in: createdUserEmails } }).select('_id').lean();
      const ids = users.map((u) => u._id);
      if (ids.length > 0) {
        await ZakatRecord.deleteMany({ userId: { $in: ids } });
        await User.deleteMany({ _id: { $in: ids } });
      }
    }
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await mongoose.disconnect();
  }
}

runTests().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
