const dns = require('node:dns/promises');
dns.setServers(['1.1.1.1', '8.8.8.8']);

const path = require('path');
const { pathToFileURL } = require('url');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const assert = require('assert');
const http = require('http');
const axios = require('axios');
const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const connectDB = require('./config/db');
const authRoutes = require('./routes/authRoutes');
const zakatRoutes = require('./routes/zakatRoutes');
const User = require('./models/User');
const ZakatRecord = require('./models/ZakatRecord');
const PastZakatRecord = require('./models/PastZakatRecord');
const PastRate = require('./models/PastRate');

const TEST_TAG = `h1h6_${Date.now()}`;
const TEST_EMAIL = `${TEST_TAG}@example.com`;
const TEST_PASSWORD = 'TestPassword123!';

function approxEqual(a, b, tol = 0.05) {
  return Math.abs(Number(a) - Number(b)) <= tol;
}

async function runTests() {
  let server;
  let testUser = null;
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

    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRoutes);
    app.use('/api/zakat', zakatRoutes);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseURL = `http://127.0.0.1:${port}`;

    // Ensure at least one rate exists for testing without altering DB records
    const latestRate = await PastRate.findOne().sort({ date: -1 }).lean();
    assert.ok(latestRate, 'Test requires at least one PastRate document in DB');
    const silverRate = Number(latestRate.silverRatePerGram);
    const nisab = 612.36 * silverRate;

    // Create temporary isolated test user
    const hashedPassword = await bcrypt.hash(TEST_PASSWORD, 10);
    testUser = await User.create({
      name: 'H1H6 Regression User',
      email: TEST_EMAIL,
      password: hashedPassword,
      authProvider: 'local',
      role: 'user'
    });

    const loginRes = await axios.post(`${baseURL}/api/auth/login`, {
      email: TEST_EMAIL,
      password: TEST_PASSWORD
    });
    const token = loginRes.data.token;
    const authHeaders = { headers: { Authorization: `Bearer ${token}` } };

    console.log(`\n--- Running H1-H6 Regression Suite (${baseURL}) ---\n`);

    // =========================================================================
    // H1: Hawl Broken Cycle Detection
    // =========================================================================
    await runCase('H1.1: String "false" for isOneYearComplete must NOT be treated as completed Hawl', async () => {
      const res = await axios.post(`${baseURL}/api/zakat/current`, {
        netCash: Math.round(nisab + 100000),
        goldGm: 0,
        silverGm: 0,
        isOneYearComplete: 'false'
      });
      assert.strictEqual(res.data.zakatAmount, 0);
      assert.strictEqual(res.data.isEligible, false);
    });

    await runCase('H1.2: Boolean false for isOneYearComplete returns zero Zakat', async () => {
      const res = await axios.post(`${baseURL}/api/zakat/current`, {
        netCash: Math.round(nisab + 100000),
        goldGm: 0,
        silverGm: 0,
        isOneYearComplete: false
      });
      assert.strictEqual(res.data.zakatAmount, 0);
      assert.strictEqual(res.data.isEligible, false);
    });

    await runCase('H1.3: droppedBelowNisab=true marks Hawl as broken and returns zero Zakat', async () => {
      const res = await axios.post(`${baseURL}/api/zakat/current`, {
        netCash: Math.round(nisab + 100000),
        goldGm: 0,
        silverGm: 0,
        isOneYearComplete: true,
        droppedBelowNisab: true
      });
      assert.strictEqual(res.data.zakatAmount, 0);
      assert.strictEqual(res.data.isEligible, false);
      assert.strictEqual(res.data.cycleBroken, true);
      assert.strictEqual(res.data.hawlStatus, 'broken');
    });

    await runCase('H1.4: isHawlBroken=true marks Hawl as broken and returns zero Zakat', async () => {
      const res = await axios.post(`${baseURL}/api/zakat/current`, {
        netCash: Math.round(nisab + 100000),
        goldGm: 0,
        silverGm: 0,
        isOneYearComplete: true,
        isHawlBroken: true
      });
      assert.strictEqual(res.data.zakatAmount, 0);
      assert.strictEqual(res.data.isEligible, false);
      assert.strictEqual(res.data.cycleBroken, true);
      assert.strictEqual(res.data.hawlStatus, 'broken');
    });

    await runCase('H1.5: minWealthDuringHawl below Nisab detects broken Hawl cycle', async () => {
      const res = await axios.post(`${baseURL}/api/zakat/current`, {
        netCash: Math.round(nisab + 100000),
        goldGm: 0,
        silverGm: 0,
        isOneYearComplete: true,
        minWealthDuringHawl: Math.max(0, nisab - 500)
      });
      assert.strictEqual(res.data.zakatAmount, 0);
      assert.strictEqual(res.data.isEligible, false);
      assert.strictEqual(res.data.cycleBroken, true);
      assert.strictEqual(res.data.hawlStatus, 'broken');
    });

    await runCase('H1.6: Valid completed Hawl above Nisab preserves exact 2.5% calculation', async () => {
      const wealth = Math.round(nisab + 200000);
      const res = await axios.post(`${baseURL}/api/zakat/current`, {
        netCash: wealth,
        goldGm: 0,
        silverGm: 0,
        isOneYearComplete: true
      });
      assert.strictEqual(res.data.isEligible, true);
      assert.ok(approxEqual(res.data.zakatAmount, wealth * 0.025));
    });

    await runCase('H1.7: Recent hawlStartDate (< 1 lunar year ago) returns incomplete Hawl with zero Zakat', async () => {
      const twoMonthsAgo = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
      const res = await axios.post(`${baseURL}/api/zakat/current`, {
        netCash: Math.round(nisab + 200000),
        goldGm: 0,
        silverGm: 0,
        isOneYearComplete: true,
        hawlStartDate: twoMonthsAgo
      });
      assert.strictEqual(res.data.isEligible, false);
      assert.strictEqual(res.data.zakatAmount, 0);
      assert.strictEqual(res.data.hawlStatus, 'incomplete');
    });

    // =========================================================================
    // H2: Reject Dates Before 2021 & Malformed Dates
    // =========================================================================
    await runCase('H2.1: /past-dates rejects pre-2021 boundary date 2020-12-31 with 400', async () => {
      let status = null;
      try {
        await axios.post(`${baseURL}/api/zakat/past-dates`, {
          startDate: '2020-12-31',
          yearsCount: 1
        });
      } catch (e) {
        status = e.response?.status;
      }
      assert.strictEqual(status, 400);
    });

    await runCase('H2.2: /past-bulk rejects pre-2021 date 2019-05-10 with 400', async () => {
      let status = null;
      try {
        await axios.post(`${baseURL}/api/zakat/past-bulk`, {
          startDate: '2019-05-10',
          yearsCount: 1,
          wealthArray: [{ cash: 100000, goldGm: 0, silverGm: 0 }]
        });
      } catch (e) {
        status = e.response?.status;
      }
      assert.strictEqual(status, 400);
    });

    await runCase('H2.3: /past rejects pre-2021 date 2020-06-01 with 400', async () => {
      let status = null;
      try {
        await axios.post(`${baseURL}/api/zakat/past`, {
          englishDate: '2020-06-01',
          netCash: 100000,
          goldGm: 0,
          silverGm: 0
        });
      } catch (e) {
        status = e.response?.status;
      }
      assert.strictEqual(status, 400);
    });

    await runCase('H2.4: /past-bulk rejects impossible & malformed dates (2021-02-30, invalid, empty) with 400', async () => {
      for (const badDate of ['2021-02-30', '2021-13-01', 'not-a-date', '']) {
        let status = null;
        try {
          await axios.post(`${baseURL}/api/zakat/past-bulk`, {
            startDate: badDate,
            yearsCount: 1,
            wealthArray: [{ cash: 100000, goldGm: 0, silverGm: 0 }]
          });
        } catch (e) {
          status = e.response?.status;
        }
        assert.strictEqual(status, 400, `Expected 400 for bad date "${badDate}", got ${status}`);
      }
    });

    await runCase('H2.5: /past-dates accepts boundary date 2021-01-01 with 200', async () => {
      const res = await axios.post(`${baseURL}/api/zakat/past-dates`, {
        startDate: '2021-01-01',
        yearsCount: 1
      });
      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.data.dates.length, 1);
    });

    // =========================================================================
    // H3: Server-Side Validation of /api/zakat/save
    // =========================================================================
    await runCase('H3.1: /save rejects tampered zakatAmount (Current Zakat) with 400', async () => {
      let status = null;
      try {
        await axios.post(`${baseURL}/api/zakat/save`, {
          type: 'Current Zakat',
          totalWealth: 200000,
          zakatAmount: 99999
        }, authHeaders);
      } catch (e) {
        status = e.response?.status;
      }
      assert.strictEqual(status, 400);
    });

    await runCase('H3.2: /save rejects zero totalWealth with positive zakatAmount with 400', async () => {
      let status = null;
      try {
        await axios.post(`${baseURL}/api/zakat/save`, {
          type: 'Current Zakat',
          totalWealth: 0,
          zakatAmount: 500
        }, authHeaders);
      } catch (e) {
        status = e.response?.status;
      }
      assert.strictEqual(status, 400);
    });

    await runCase('H3.3: /save rejects Missed Zakat zakatAmount exceeding max 2.5% bound with 400', async () => {
      let status = null;
      try {
        await axios.post(`${baseURL}/api/zakat/save`, {
          type: 'Missed Zakat (Bulk)',
          totalWealth: 200000,
          zakatAmount: 15000
        }, authHeaders);
      } catch (e) {
        status = e.response?.status;
      }
      assert.strictEqual(status, 400);
    });

    await runCase('H3.4: /save rejects tampered derived totals when sourceInputs are supplied with 400', async () => {
      let status = null;
      try {
        await axios.post(`${baseURL}/api/zakat/save`, {
          type: 'Current Zakat',
          totalWealth: 5000,
          zakatAmount: 125,
          sourceInputs: {
            netCash: Math.round(nisab + 200000),
            goldGm: 0,
            silverGm: 0,
            isOneYearComplete: true
          }
        }, authHeaders);
      } catch (e) {
        status = e.response?.status;
      }
      assert.strictEqual(status, 400);
    });

    await runCase('H3.5: /save accepts valid server-verified Current Zakat with sourceInputs (201)', async () => {
      const cash = Math.round(nisab + 200000);
      const res = await axios.post(`${baseURL}/api/zakat/save`, {
        type: 'Current Zakat',
        totalWealth: cash,
        zakatAmount: cash * 0.025,
        gregorianDate: '2026-12-19',
        sourceInputs: {
          netCash: cash,
          goldGm: 0,
          silverGm: 0,
          isOneYearComplete: true
        }
      }, authHeaders);
      assert.strictEqual(res.status, 201);
      assert.strictEqual(res.data.success, true);
      assert.strictEqual(res.data.serverVerified, true);
    });

    await runCase('H3.6: /save rejects string droppedBelowNisab or below-Nisab minWealthDuringHawl in sourceInputs with 400', async () => {
      const cash = Math.round(nisab + 200000);
      let s1 = null;
      try {
        await axios.post(`${baseURL}/api/zakat/save`, {
          type: 'Current Zakat',
          totalWealth: cash,
          zakatAmount: cash * 0.025,
          sourceInputs: { netCash: cash, isOneYearComplete: true, droppedBelowNisab: 'true' }
        }, authHeaders);
      } catch (e) { s1 = e.response?.status; }
      assert.strictEqual(s1, 400);

      let s2 = null;
      try {
        await axios.post(`${baseURL}/api/zakat/save`, {
          type: 'Current Zakat',
          totalWealth: cash,
          zakatAmount: cash * 0.025,
          sourceInputs: { netCash: cash, isOneYearComplete: true, minWealthDuringHawl: Math.max(0, nisab - 500) }
        }, authHeaders);
      } catch (e) { s2 = e.response?.status; }
      assert.strictEqual(s2, 400);
    });

    await runCase('H3.7: /save verifies Missed Zakat sourceInputs segments (accepts valid, rejects tampered)', async () => {
      const calcRes = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
        startDate: '2023-01-15',
        yearsCount: 2,
        wealthArray: [
          { cash: 200000, goldGm: 0, silverGm: 0 },
          { cash: 250000, goldGm: 0, silverGm: 0 }
        ]
      });
      const cumWealth = calcRes.data.yearlyBreakdown.reduce((s, y) => s + (y.userWealth || 0), 0);
      const validSave = await axios.post(`${baseURL}/api/zakat/save`, {
        type: 'Missed Zakat (Bulk)',
        totalWealth: cumWealth,
        zakatAmount: calcRes.data.totalPendingZakat,
        yearsCount: 2,
        underlyingWealth: 250000,
        idempotencyKey: `missed_verified_${Date.now()}`,
        sourceInputs: {
          segments: [{
            startDate: '2023-01-15',
            yearsCount: 2,
            wealthArray: [
              { cash: 200000, goldGm: 0, silverGm: 0 },
              { cash: 250000, goldGm: 0, silverGm: 0 }
            ]
          }]
        }
      }, authHeaders);
      assert.strictEqual(validSave.status, 201);
      assert.strictEqual(validSave.data.serverVerified, true);

      let tamperedStatus = null;
      try {
        await axios.post(`${baseURL}/api/zakat/save`, {
          type: 'Missed Zakat (Bulk)',
          totalWealth: cumWealth,
          zakatAmount: 100, // tampered down from real missed Zakat
          yearsCount: 2,
          underlyingWealth: 250000,
          sourceInputs: {
            segments: [{
              startDate: '2023-01-15',
              yearsCount: 2,
              wealthArray: [
                { cash: 200000, goldGm: 0, silverGm: 0 },
                { cash: 250000, goldGm: 0, silverGm: 0 }
              ]
            }]
          }
        }, authHeaders);
      } catch (e) { tamperedStatus = e.response?.status; }
      assert.strictEqual(tamperedStatus, 400);
    });

    await runCase('H3.8: /save distinguishes legacy unverified payloads and rejects non-object sourceInputs & impossible underlyingWealth', async () => {
      const legacyRes = await axios.post(`${baseURL}/api/zakat/save`, {
        type: 'Current Zakat',
        totalWealth: 165432,
        zakatAmount: 165432 * 0.025,
        idempotencyKey: `legacy_${Date.now()}`
      }, authHeaders);
      assert.strictEqual(legacyRes.status, 201);
      assert.strictEqual(legacyRes.data.serverVerified, false);

      let badSourceStatus = null;
      try {
        await axios.post(`${baseURL}/api/zakat/save`, {
          type: 'Current Zakat',
          totalWealth: 100000,
          zakatAmount: 2500,
          sourceInputs: 'invalid-string'
        }, authHeaders);
      } catch (e) { badSourceStatus = e.response?.status; }
      assert.strictEqual(badSourceStatus, 400);

      let badUnderlyingStatus = null;
      try {
        await axios.post(`${baseURL}/api/zakat/save`, {
          type: 'Missed Zakat (Bulk)',
          totalWealth: 200000,
          zakatAmount: 5000,
          underlyingWealth: 900000
        }, authHeaders);
      } catch (e) { badUnderlyingStatus = e.response?.status; }
      assert.strictEqual(badUnderlyingStatus, 400);
    });

    // =========================================================================
    // H4: Reject Invalid Negative Values (Preserve Zero)
    // =========================================================================
    await runCase('H4.1: Reject negative netCash/goldGm/silverGm on /current with 400', async () => {
      for (const payload of [
        { netCash: -100, goldGm: 0, silverGm: 0, isOneYearComplete: true },
        { netCash: 0, goldGm: -5, silverGm: 0, isOneYearComplete: true },
        { netCash: 0, goldGm: 0, silverGm: -1, isOneYearComplete: true }
      ]) {
        let status = null;
        try {
          await axios.post(`${baseURL}/api/zakat/current`, payload);
        } catch (e) {
          status = e.response?.status;
        }
        assert.strictEqual(status, 400);
      }
    });

    await runCase('H4.2: Reject negative inputs on /past-bulk and /save with 400', async () => {
      let bulkStatus = null;
      try {
        await axios.post(`${baseURL}/api/zakat/past-bulk`, {
          startDate: '2023-01-15',
          yearsCount: 1,
          wealthArray: [{ cash: -50, goldGm: 0, silverGm: 0 }]
        });
      } catch (e) {
        bulkStatus = e.response?.status;
      }
      assert.strictEqual(bulkStatus, 400);

      let saveStatus = null;
      try {
        await axios.post(`${baseURL}/api/zakat/save`, {
          type: 'Current Zakat',
          totalWealth: -1000,
          zakatAmount: 0
        }, authHeaders);
      } catch (e) {
        saveStatus = e.response?.status;
      }
      assert.strictEqual(saveStatus, 400);
    });

    await runCase('H4.3: Legitimate 0 inputs remain valid on /current, /past-bulk, and /save', async () => {
      const cRes = await axios.post(`${baseURL}/api/zakat/current`, {
        netCash: 0, goldGm: 0, silverGm: 0, isOneYearComplete: true
      });
      assert.strictEqual(cRes.status, 200);
      assert.strictEqual(cRes.data.zakatAmount, 0);

      const bRes = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
        startDate: '2023-01-15',
        yearsCount: 1,
        wealthArray: [{ cash: 0, goldGm: 0, silverGm: 0 }]
      });
      assert.strictEqual(bRes.status, 200);

      const sRes = await axios.post(`${baseURL}/api/zakat/save`, {
        type: 'Current Zakat',
        totalWealth: 0,
        zakatAmount: 0,
        gregorianDate: '2026-12-19'
      }, authHeaders);
      assert.strictEqual(sRes.status, 201);
    });

    // =========================================================================
    // H5: Prevent Duplicate Records on Double-Click (Sequential & Concurrent)
    // =========================================================================
    await runCase('H5.1: Concurrent triple-submit to /save creates ONLY 1 DB document', async () => {
      const uniqueWealth = 311111;
      const uniqueZakat = 7777.775;
      const payload = {
        type: 'Current Zakat',
        totalWealth: uniqueWealth,
        zakatAmount: uniqueZakat,
        gregorianDate: '2026-12-19'
      };
      const results = await Promise.all([
        axios.post(`${baseURL}/api/zakat/save`, payload, authHeaders),
        axios.post(`${baseURL}/api/zakat/save`, payload, authHeaders),
        axios.post(`${baseURL}/api/zakat/save`, payload, authHeaders)
      ]);

      const countInDb = await ZakatRecord.countDocuments({
        userId: testUser._id,
        totalWealth: uniqueWealth
      });
      assert.strictEqual(countInDb, 1, `Expected 1 DB doc after concurrent save, found ${countInDb}`);
      const ids = new Set(results.map(r => String(r.data.data._id)));
      assert.strictEqual(ids.size, 1, 'All concurrent responses should reference the same saved record');
    });

    await runCase('H5.2: Rapid sequential duplicate /save returns existing record without duplicating', async () => {
      const uniqueWealth = 422222;
      const payload = {
        type: 'Missed Zakat (Bulk)',
        totalWealth: uniqueWealth,
        zakatAmount: 10555.55,
        yearsCount: 2,
        underlyingWealth: 211111
      };
      const first = await axios.post(`${baseURL}/api/zakat/save`, payload, authHeaders);
      const second = await axios.post(`${baseURL}/api/zakat/save`, payload, authHeaders);

      assert.strictEqual(first.status, 201);
      assert.strictEqual(second.status, 200);
      assert.strictEqual(second.data.duplicate, true);
      assert.strictEqual(String(second.data.data._id), String(first.data.data._id));

      const countInDb = await PastZakatRecord.countDocuments({
        userId: testUser._id,
        totalWealth: uniqueWealth
      });
      assert.strictEqual(countInDb, 1);
    });

    await runCase('H5.3: Distinct calculation immediately after saves as a separate record', async () => {
      const res = await axios.post(`${baseURL}/api/zakat/save`, {
        type: 'Current Zakat',
        totalWealth: 533333,
        zakatAmount: 13333.325,
        gregorianDate: '2026-12-19'
      }, authHeaders);
      assert.strictEqual(res.status, 201);
    });

    await runCase('H5.4: Distinct idempotencyKeys allow intentional repeat saves with identical values, while identical key deduplicates & rejects payload mismatch (409)', async () => {
      const uniqueWealth = 644444;
      const uniqueZakat = 16111.1;
      const key1 = `intent_1_${Date.now()}`;
      const key2 = `intent_2_${Date.now()}`;

      const first = await axios.post(`${baseURL}/api/zakat/save`, {
        type: 'Current Zakat',
        totalWealth: uniqueWealth,
        zakatAmount: uniqueZakat,
        idempotencyKey: key1
      }, authHeaders);
      assert.strictEqual(first.status, 201);

      // Same idempotencyKey + same payload -> deduplicated (200)
      const retry = await axios.post(`${baseURL}/api/zakat/save`, {
        type: 'Current Zakat',
        totalWealth: uniqueWealth,
        zakatAmount: uniqueZakat,
        idempotencyKey: key1
      }, authHeaders);
      assert.strictEqual(retry.status, 200);
      assert.strictEqual(retry.data.duplicate, true);
      assert.strictEqual(String(retry.data.data._id), String(first.data.data._id));

      // Same idempotencyKey + DIFFERENT payload -> 409 Conflict
      let conflictStatus = null;
      try {
        await axios.post(`${baseURL}/api/zakat/save`, {
          type: 'Current Zakat',
          totalWealth: 700000,
          zakatAmount: 17500,
          idempotencyKey: key1
        }, authHeaders);
      } catch (e) { conflictStatus = e.response?.status; }
      assert.strictEqual(conflictStatus, 409);

      // Different idempotencyKey immediately with IDENTICAL values -> must save a second record (201)
      const secondIntentional = await axios.post(`${baseURL}/api/zakat/save`, {
        type: 'Current Zakat',
        totalWealth: uniqueWealth,
        zakatAmount: uniqueZakat,
        idempotencyKey: key2
      }, authHeaders);
      assert.strictEqual(secondIntentional.status, 201);
      assert.notStrictEqual(String(secondIntentional.data.data._id), String(first.data.data._id));

      const countInDb = await ZakatRecord.countDocuments({
        userId: testUser._id,
        totalWealth: uniqueWealth
      });
      assert.strictEqual(countInDb, 2);

      // Source-inputs idempotency check (Current Zakat):
      // Same key + reordered equivalent keys -> 200; same key + identical totals/dates but different valid sourceInputs -> 409; different key -> 201
      const goldRate = Number(latestRate.goldRatePerGram);
      const srcWealth = Math.round(nisab + 200000);
      const srcZakat = srcWealth * 0.025;
      const adjustedNetCash = Number((srcWealth - goldRate - 10 * silverRate).toFixed(6));
      assert.ok(adjustedNetCash > 0, 'Test setup requires positive adjusted cash');

      const srcKey1 = `src_intent_1_${Date.now()}`;
      const srcKey2 = `src_intent_2_${Date.now()}`;
      const srcCommon = {
        type: 'Current Zakat',
        totalWealth: srcWealth,
        zakatAmount: srcZakat,
        gregorianDate: '2026-12-19',
        hijriDate: latestRate.hijriDate
      };

      // 1. First request with cash-only valid sourceInputs -> 201
      const srcFirst = await axios.post(`${baseURL}/api/zakat/save`, {
        ...srcCommon,
        idempotencyKey: srcKey1,
        sourceInputs: { netCash: srcWealth, goldGm: 0, silverGm: 0, isOneYearComplete: true }
      }, authHeaders);
      assert.strictEqual(srcFirst.status, 201);
      assert.strictEqual(srcFirst.data.serverVerified, true);

      // 2. Retry with identical summary + different property insertion order -> 200 duplicate
      const srcRetry = await axios.post(`${baseURL}/api/zakat/save`, {
        ...srcCommon,
        idempotencyKey: srcKey1,
        sourceInputs: { isOneYearComplete: true, silverGm: 0, goldGm: 0, netCash: srcWealth }
      }, authHeaders);
      assert.strictEqual(srcRetry.status, 200);
      assert.strictEqual(srcRetry.data.duplicate, true);
      assert.strictEqual(String(srcRetry.data.data._id), String(srcFirst.data.data._id));

      // 3. Conflict: same key, identical summary values and dates, DIFFERENT valid sourceInputs -> 409
      const altValidSourceInputs = {
        netCash: adjustedNetCash,
        goldGm: 1,
        silverGm: 10,
        isOneYearComplete: true
      };
      let srcConflictStatus = null;
      try {
        await axios.post(`${baseURL}/api/zakat/save`, {
          ...srcCommon,
          idempotencyKey: srcKey1,
          sourceInputs: altValidSourceInputs
        }, authHeaders);
      } catch (e) { srcConflictStatus = e.response?.status; }
      assert.strictEqual(srcConflictStatus, 409);

      // 4. Different idempotencyKey with the alternative valid sourceInputs -> 201 (proves payload passes verification & creates new record)
      const srcDifferentKey = await axios.post(`${baseURL}/api/zakat/save`, {
        ...srcCommon,
        idempotencyKey: srcKey2,
        sourceInputs: altValidSourceInputs
      }, authHeaders);
      assert.strictEqual(srcDifferentKey.status, 201);
      assert.strictEqual(srcDifferentKey.data.serverVerified, true);
      assert.notStrictEqual(String(srcDifferentKey.data.data._id), String(srcFirst.data.data._id));

      // Nested Missed Zakat segments & wealthArray order/value sensitivity check
      const missedKey1 = `missed_src_1_${Date.now()}`;
      const missedKey2 = `missed_src_2_${Date.now()}`;
      const missedCommon = {
        type: 'Missed Zakat (Bulk)',
        totalWealth: 20000,
        zakatAmount: 0,
        yearsCount: 2
      };
      const missedSeg1 = [{
        startDate: '2023-01-15',
        yearsCount: 2,
        wealthArray: [
          { cash: 10000, goldGm: 0, silverGm: 0 },
          { cash: 10000, goldGm: 0, silverGm: 0 }
        ]
      }];
      const missedSegReorderedKeys = [{
        wealthArray: [
          { silverGm: 0, goldGm: 0, cash: 10000 },
          { goldGm: 0, cash: 10000, silverGm: 0 }
        ],
        yearsCount: 2,
        startDate: '2023-01-15'
      }];
      const missedSegAltValues = [{
        startDate: '2023-01-15',
        yearsCount: 2,
        wealthArray: [
          { cash: 15000, goldGm: 0, silverGm: 0 },
          { cash: 5000, goldGm: 0, silverGm: 0 }
        ]
      }];

      const mFirst = await axios.post(`${baseURL}/api/zakat/save`, {
        ...missedCommon,
        idempotencyKey: missedKey1,
        sourceInputs: { segments: missedSeg1 }
      }, authHeaders);
      assert.strictEqual(mFirst.status, 201);
      assert.strictEqual(mFirst.data.serverVerified, true);

      const mRetry = await axios.post(`${baseURL}/api/zakat/save`, {
        ...missedCommon,
        idempotencyKey: missedKey1,
        sourceInputs: { segments: missedSegReorderedKeys }
      }, authHeaders);
      assert.strictEqual(mRetry.status, 200);
      assert.strictEqual(mRetry.data.duplicate, true);

      let mConflictStatus = null;
      try {
        await axios.post(`${baseURL}/api/zakat/save`, {
          ...missedCommon,
          idempotencyKey: missedKey1,
          sourceInputs: { segments: missedSegAltValues }
        }, authHeaders);
      } catch (e) { mConflictStatus = e.response?.status; }
      assert.strictEqual(mConflictStatus, 409);

      const mDifferentKey = await axios.post(`${baseURL}/api/zakat/save`, {
        ...missedCommon,
        idempotencyKey: missedKey2,
        sourceInputs: { segments: missedSegAltValues }
      }, authHeaders);
      assert.strictEqual(mDifferentKey.status, 201);
      assert.strictEqual(mDifferentKey.data.serverVerified, true);
    });

    // =========================================================================
    // H6: Correct Dashboard/Profile Wealth Totals
    // =========================================================================
    await runCase('H6.1: Shared computeHistoryTotals prevents repeated missed-wealth counting across years and records', async () => {
      const helperUrl = pathToFileURL(path.resolve(__dirname, '../frontend/src/utils/historyTotals.js')).href;
      const { computeHistoryTotals } = await import(helperUrl);

      // Multi-year missed record (5 years of 200,000 => cumulative 1,000,000) + older 3-year missed record (600,000)
      const missedOnlyHistory = [
        {
          _id: 'm2',
          type: 'Missed Zakat (Bulk)',
          totalWealth: 1000000,
          underlyingWealth: 200000,
          yearsCount: 5,
          zakatAmount: 25000,
          createdAt: '2026-12-19T10:00:00Z'
        },
        {
          _id: 'm1',
          type: 'Missed Zakat (Bulk)',
          totalWealth: 600000,
          underlyingWealth: 200000,
          yearsCount: 3,
          zakatAmount: 15000,
          createdAt: '2026-12-18T10:00:00Z'
        }
      ];
      const missedTotals = computeHistoryTotals(missedOnlyHistory);
      assert.strictEqual(missedTotals.totalWealth, 200000, 'Must NOT multiply or sum same missed wealth across years/records');
      assert.strictEqual(missedTotals.totalZakat, 40000);

      // Combined Current Zakat (250,000) + repeated Current Zakat (220,000) + Missed Zakat (1,000,000)
      const mixedHistory = [
        {
          _id: 'c2',
          type: 'Current Zakat',
          totalWealth: 250000,
          zakatAmount: 6250,
          createdAt: '2026-12-19T12:00:00Z'
        },
        {
          _id: 'c1',
          type: 'Current Zakat',
          totalWealth: 220000,
          zakatAmount: 5500,
          createdAt: '2026-12-17T12:00:00Z'
        },
        ...missedOnlyHistory
      ];
      const mixedTotals = computeHistoryTotals(mixedHistory);
      assert.strictEqual(mixedTotals.totalWealth, 250000, 'Latest Current Zakat reflects unique underlying wealth without double-counting missed/older wealth');
      assert.strictEqual(mixedTotals.totalZakat, 51750);
    });

    await runCase('H6.2: Legacy missed-Zakat records without yearsCount/underlyingWealth do not double-count across records', async () => {
      const fs = require('fs');
      const helperUrl = pathToFileURL(path.resolve(__dirname, '../frontend/src/utils/historyTotals.js')).href;
      const { computeHistoryTotals } = await import(helperUrl);

      const legacyMissedOnly = [
        { _id: 'l2', type: 'Missed Zakat (Bulk)', totalWealth: 450000, zakatAmount: 11250, createdAt: '2026-12-19T11:00:00Z' },
        { _id: 'l1', type: 'Missed Zakat (Bulk)', totalWealth: 400000, zakatAmount: 10000, createdAt: '2026-12-18T11:00:00Z' }
      ];
      const legacyTotals = computeHistoryTotals(legacyMissedOnly);
      assert.strictEqual(legacyTotals.totalWealth, 450000, 'Must use latest record instead of summing repeated legacy missed records');
      assert.strictEqual(legacyTotals.totalZakat, 21250);

      // Verify both Dashboard.jsx and Profile.jsx use the same shared computeHistoryTotals helper
      const dashSrc = fs.readFileSync(path.resolve(__dirname, '../frontend/src/pages/Dashboard.jsx'), 'utf8');
      const profSrc = fs.readFileSync(path.resolve(__dirname, '../frontend/src/pages/Profile.jsx'), 'utf8');
      assert.ok(dashSrc.includes('computeHistoryTotals(history)'), 'Dashboard must use computeHistoryTotals');
      assert.ok(profSrc.includes('computeHistoryTotals(history)'), 'Profile must use computeHistoryTotals');
    });

    await runCase('H6.3: computeHistoryTotals handles zero-wealth records accurately without resurrecting stale wealth', async () => {
      const helperUrl = pathToFileURL(path.resolve(__dirname, '../frontend/src/utils/historyTotals.js')).href;
      const { computeHistoryTotals } = await import(helperUrl);

      // All zero records -> totalWealth 0, totalZakat 0
      const allZero = computeHistoryTotals([
        { _id: 'z1', type: 'Current Zakat', totalWealth: 0, zakatAmount: 0, createdAt: '2026-12-19T12:00:00Z' },
        { _id: 'z2', type: 'Missed Zakat (Bulk)', totalWealth: 0, underlyingWealth: 0, yearsCount: 3, zakatAmount: 0, createdAt: '2026-12-18T12:00:00Z' }
      ]);
      assert.strictEqual(allZero.totalWealth, 0);
      assert.strictEqual(allZero.totalZakat, 0);

      // Newer zero Current Zakat supersedes older non-zero Current Zakat
      const newerZero = computeHistoryTotals([
        { _id: 'c_new', type: 'Current Zakat', totalWealth: 0, zakatAmount: 0, createdAt: '2026-12-19T12:00:00Z' },
        { _id: 'c_old', type: 'Current Zakat', totalWealth: 300000, zakatAmount: 7500, createdAt: '2026-12-10T12:00:00Z' }
      ]);
      assert.strictEqual(newerZero.totalWealth, 0);
      assert.strictEqual(newerZero.totalZakat, 7500);
    });

    console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    if (testUser) {
      await ZakatRecord.deleteMany({ userId: testUser._id });
      await PastZakatRecord.deleteMany({ userId: testUser._id });
      await User.deleteOne({ _id: testUser._id });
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
