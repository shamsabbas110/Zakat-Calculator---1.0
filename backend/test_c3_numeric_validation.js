/**
 * test_c3_numeric_validation.js
 * Regression Test Suite for C3: Backend Numeric String Concatenation & Input Validation
 *
 * Verifies:
 * 1. Valid numeric strings produce IDENTICAL results to JavaScript numbers across:
 *    - POST /api/zakat/current (calculationController)
 *    - POST /api/zakat/past (calculationController)
 *    - POST /api/zakat/past-bulk (calculationController)
 *    - Direct zakatController handlers (calculateCurrentZakat, calculateMissedZakat, calculatePastZakatArray)
 * 2. Invalid values (empty strings, whitespace-only, non-numeric strings, NaN, Infinity, negative numbers)
 *    are rejected with HTTP 400 and NEVER silently converted to 0 or concatenated.
 */

require('node:dns/promises').setServers(['1.1.1.1', '8.8.8.8']);
const path = require('path');
process.env.NODE_ENV = 'test';
require('dotenv').config({ path: path.join(__dirname, '.env') });

const assert = require('assert');
const http = require('http');
const axios = require('axios');
const mongoose = require('mongoose');
const connectDB = require('./config/db');
const app = require('./app');
const zakatController = require('./controllers/zakatController');

function invokeController(handler, body) {
  return new Promise((resolve, reject) => {
    const req = { body, headers: {}, userId: null };
    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(data) {
        resolve({ status: this.statusCode, data });
      }
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

async function runTests() {
  console.log('════════════════════════════════════════════════════════════════════');
  console.log('🔢 C3 REGRESSION SUITE: NUMERIC STRING CONCATENATION & VALIDATION');
  console.log('════════════════════════════════════════════════════════════════════\n');

  await connectDB();
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, resolve));
  const { port } = server.address();
  const baseURL = `http://localhost:${port}`;
  console.log(`✅ Test server started on ${baseURL}`);

  let passed = 0;
  let total = 0;

  async function runTest(name, fn) {
    total++;
    console.log(`\n--- ${name} ---`);
    try {
      await fn();
      console.log(`  ✅ PASSED: ${name}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ FAILED: ${name}`);
      console.error(`     ${err.message}`);
    }
  }

  try {
    // 1. POST /api/zakat/current: string inputs vs numeric inputs
    await runTest('1. /api/zakat/current: numeric strings match JS numbers identically (no concatenation)', async () => {
      const resNum = await axios.post(`${baseURL}/api/zakat/current`, {
        isOneYearComplete: true,
        netCash: 100000,
        goldGm: 10,
        silverGm: 50
      });

      const resStr = await axios.post(`${baseURL}/api/zakat/current`, {
        isOneYearComplete: true,
        netCash: '100000',
        goldGm: '10',
        silverGm: '50'
      });

      assert.strictEqual(typeof resStr.data.totalWealth, 'number', `totalWealth must be number, got ${typeof resStr.data.totalWealth} (${resStr.data.totalWealth})`);
      assert.strictEqual(typeof resStr.data.zakatAmount, 'number');
      assert.strictEqual(resStr.data.totalWealth, resNum.data.totalWealth);
      assert.strictEqual(resStr.data.zakatAmount, resNum.data.zakatAmount);
      assert.strictEqual(resStr.data.isEligible, resNum.data.isEligible);
      console.log(`  Number totalWealth=${resNum.data.totalWealth}, String totalWealth=${resStr.data.totalWealth} (Exact Match)`);
    });

    // 2. POST /api/zakat/past: string inputs vs numeric inputs
    await runTest('2. /api/zakat/past: numeric strings match JS numbers identically', async () => {
      const resNum = await axios.post(`${baseURL}/api/zakat/past`, {
        englishDate: '2023-02-01',
        netCash: 200000,
        goldGm: 5,
        silverGm: 20,
        singleYear: true
      });

      const resStr = await axios.post(`${baseURL}/api/zakat/past`, {
        englishDate: '2023-02-01',
        netCash: '200000',
        goldGm: '5',
        silverGm: '20',
        singleYear: true
      });

      assert.strictEqual(typeof resStr.data.totalPendingZakat, 'number');
      assert.strictEqual(resStr.data.totalPendingZakat, resNum.data.totalPendingZakat);
      assert.strictEqual(resStr.data.yearlyBreakdown[0].totalWealth, resNum.data.yearlyBreakdown[0].totalWealth);
      console.log(`  Exact Match: totalPendingZakat=${resStr.data.totalPendingZakat}`);
    });

    // 3. POST /api/zakat/past-bulk: numeric strings match JS numbers
    await runTest('3. /api/zakat/past-bulk: numeric strings match JS numbers across multiple years', async () => {
      const resNum = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
        startDate: '2022-01-15',
        yearsCount: 2,
        wealthArray: [
          { cash: 160000, goldGm: 0, silverGm: 0 },
          { cash: 204000, goldGm: 2, silverGm: 10 }
        ]
      });

      const resStr = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
        startDate: '2022-01-15',
        yearsCount: '2',
        wealthArray: [
          { cash: '160000', goldGm: '0', silverGm: '0' },
          { cash: '204000', goldGm: '2', silverGm: '10' }
        ]
      });

      assert.strictEqual(typeof resStr.data.totalPendingZakat, 'number');
      assert.strictEqual(resStr.data.totalPendingZakat, resNum.data.totalPendingZakat);
      assert.strictEqual(resStr.data.yearlyBreakdown[1].userWealth, resNum.data.yearlyBreakdown[1].userWealth);
      console.log(`  Exact Match: bulk totalPendingZakat=${resStr.data.totalPendingZakat}`);
    });

    // 4. zakatController legacy endpoints: string concatenation prevention
    await runTest('4. zakatController endpoints: numeric strings do not concatenate', async () => {
      const cNum = await invokeController(zakatController.calculateCurrentZakat, {
        cash: 100, goldValue: 200, silverValue: 300, nisab: 500
      });
      const cStr = await invokeController(zakatController.calculateCurrentZakat, {
        cash: '100', goldValue: '200', silverValue: '300', nisab: '500'
      });
      assert.strictEqual(cStr.status, 200);
      assert.strictEqual(cStr.data.totalWealth, 600, `Expected 600, got ${cStr.data.totalWealth}`);
      assert.strictEqual(cStr.data.zakatAmount, cNum.data.zakatAmount);

      const pArrNum = await invokeController(zakatController.calculatePastZakatArray, {
        years: [
          { yearLabel: 'Year 1', hijriYear: 1444, totalWealth: 100000, droppedBelowNisab: false },
          { yearLabel: 'Year 2', hijriYear: 1445, totalWealth: 200000, droppedBelowNisab: false }
        ]
      });
      const pArrStr = await invokeController(zakatController.calculatePastZakatArray, {
        years: [
          { yearLabel: 'Year 1', hijriYear: 1444, totalWealth: '100000', droppedBelowNisab: false },
          { yearLabel: 'Year 2', hijriYear: 1445, totalWealth: '200000', droppedBelowNisab: false }
        ]
      });
      assert.strictEqual(pArrStr.status, 200);
      assert.strictEqual(pArrStr.data.grandTotalZakat, pArrNum.data.grandTotalZakat);
      assert.strictEqual(typeof pArrStr.data.timelineResults[0].totalWealth, 'number');
      console.log(`  Verified calculateCurrentZakat total=600 and calculatePastZakatArray grandTotal=${pArrStr.data.grandTotalZakat}`);
    });

    // 5. Invalid inputs rejected with HTTP 400 (never silently turned into 0)
    await runTest('5. /api/zakat/current rejects empty strings, non-numeric strings, NaN, Infinity, and negative values with 400', async () => {
      const invalidBodies = [
        { isOneYearComplete: true, netCash: '', goldGm: 0, silverGm: 0 },
        { isOneYearComplete: true, netCash: '   ', goldGm: 0, silverGm: 0 },
        { isOneYearComplete: true, netCash: 'abc', goldGm: 0, silverGm: 0 },
        { isOneYearComplete: true, netCash: '100abc', goldGm: 0, silverGm: 0 },
        { isOneYearComplete: true, netCash: 100000, goldGm: 'invalid', silverGm: 0 },
        { isOneYearComplete: true, netCash: -500, goldGm: 0, silverGm: 0 },
        { isOneYearComplete: true, netCash: 100000, goldGm: -1, silverGm: 0 },
        { isOneYearComplete: true, netCash: null, goldGm: 0, silverGm: 0 }
      ];

      for (const body of invalidBodies) {
        try {
          await axios.post(`${baseURL}/api/zakat/current`, body);
          throw new Error(`Expected 400 for body ${JSON.stringify(body)}`);
        } catch (err) {
          assert.strictEqual(err.response?.status, 400, `Expected 400 for ${JSON.stringify(body)}, got ${err.response?.status}`);
        }
      }

      // Direct in-process NaN and Infinity checks (JSON serializes NaN/Infinity to null over HTTP)
      const nanRes = await invokeController(require('./controllers/calculationController').calculateCurrentZakat, {
        isOneYearComplete: true, netCash: NaN, goldGm: 0, silverGm: 0
      });
      assert.strictEqual(nanRes.status, 400, 'Expected 400 for NaN');

      const infRes = await invokeController(require('./controllers/calculationController').calculateCurrentZakat, {
        isOneYearComplete: true, netCash: Infinity, goldGm: 0, silverGm: 0
      });
      assert.strictEqual(infRes.status, 400, 'Expected 400 for Infinity');

      console.log('  All invalid inputs cleanly rejected with HTTP 400.');
    });

    // 6. Invalid inputs rejected on /api/zakat/past-bulk and /api/zakat/past
    await runTest('6. /api/zakat/past-bulk and /api/zakat/past reject invalid numeric inputs with 400', async () => {
      const invalidBulk = [
        { startDate: '2023-01-15', yearsCount: 1, wealthArray: [{ cash: '', goldGm: 0, silverGm: 0 }] },
        { startDate: '2023-01-15', yearsCount: 1, wealthArray: [{ cash: 'abc', goldGm: 0, silverGm: 0 }] },
        { startDate: '2023-01-15', yearsCount: 1, wealthArray: [{ cash: -100, goldGm: 0, silverGm: 0 }] },
        { startDate: '2023-01-15', yearsCount: 0, wealthArray: [] },
        { startDate: '2023-01-15', yearsCount: 'abc', wealthArray: [] }
      ];

      for (const body of invalidBulk) {
        try {
          await axios.post(`${baseURL}/api/zakat/past-bulk`, body);
          throw new Error(`Expected 400 for bulk body ${JSON.stringify(body)}`);
        } catch (err) {
          assert.strictEqual(err.response?.status, 400, `Expected 400 for bulk ${JSON.stringify(body)}, got ${err.response?.status}`);
        }
      }

      try {
        await axios.post(`${baseURL}/api/zakat/past`, {
          englishDate: '2023-02-01', netCash: 'invalid', goldGm: 0, silverGm: 0, singleYear: true
        });
        throw new Error('Expected 400 for invalid /past netCash');
      } catch (err) {
        assert.strictEqual(err.response?.status, 400);
      }
      console.log('  /past-bulk and /past reject invalid inputs with HTTP 400.');
    });

  } finally {
    await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
  }

  console.log('\n════════════════════════════════════════════════════════════════════');
  console.log(`🎉 C3 SUMMARY: ${passed}/${total} TESTS PASSED`);
  console.log('════════════════════════════════════════════════════════════════════\n');

  process.exit(passed === total ? 0 : 1);
}

runTests().catch(err => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
