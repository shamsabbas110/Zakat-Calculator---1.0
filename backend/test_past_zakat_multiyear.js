/**
 * test_past_zakat_multiyear.js
 * End-to-End Test Suite for Multi-Year Past Zakat Calculation (Zero Propagation Bug Fix)
 * Runs against the real Express app and real MongoDB historical PastRate collection (read-only).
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
const PastRate = require('./models/PastRate');
const app = require('./app');

const ZAKAT_RATE = 0.025;
const NISAB_SILVER_WEIGHT = 612.36;

function approxEqual(a, b, tol = 1e-6) {
  return Math.abs(a - b) <= tol;
}

async function runTests() {
  console.log('════════════════════════════════════════════════════════════════════');
  console.log('🕰️  TESTING MULTI-YEAR PAST ZAKAT (ZERO PROPAGATION BUG FIX)');
  console.log('════════════════════════════════════════════════════════════════════\n');

  await connectDB();
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, resolve));
  const { port } = server.address();
  const baseURL = `http://localhost:${port}`;
  console.log(`✅ Test server listening on ${baseURL}`);

  let passed = 0;
  let total = 0;

  // Helper to run an individual test
  async function runCase(name, fn) {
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
    // ---------------------------------------------------------------
    // CASE 1: One year has zero Zakat (Year 1 = ₹0 out of 4 years)
    // ---------------------------------------------------------------
    await runCase('Case 1A: First year is ₹0 out of 4 selected years', async () => {
      const res = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
        startDate: '2021-02-01',
        yearsCount: 4,
        wealthArray: [
          { cash: 5000, goldGm: 0, silverGm: 0 },   // Year 1: Below Nisab -> ₹0
          { cash: 200000, goldGm: 0, silverGm: 0 }, // Year 2: Eligible
          { cash: 300000, goldGm: 0, silverGm: 0 }, // Year 3: Eligible
          { cash: 400000, goldGm: 0, silverGm: 0 }  // Year 4: Eligible
        ]
      });

      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.data.success, true);
      assert.strictEqual(res.data.cycleBroken, false);
      assert.strictEqual(res.data.yearlyBreakdown.length, 4, 'All 4 years must be evaluated');

      const [y1, y2, y3, y4] = res.data.yearlyBreakdown;
      assert.strictEqual(y1.zakatAmount, 0, 'Year 1 must be 0');
      assert.strictEqual(y1.status, 'Below Nisab');
      assert.ok(y2.zakatAmount > 0, 'Year 2 must still be calculated (> 0)');
      assert.ok(y3.zakatAmount > 0, 'Year 3 must still be calculated (> 0)');
      assert.ok(y4.zakatAmount > 0, 'Year 4 must still be calculated (> 0)');

      const sum = y1.zakatAmount + y2.zakatAmount + y3.zakatAmount + y4.zakatAmount;
      assert.ok(approxEqual(res.data.totalPendingZakat, sum), 'Total must equal sum of all years');
      console.log(`  Breakdown: [${y1.zakatAmount}, ${y2.zakatAmount.toFixed(2)}, ${y3.zakatAmount.toFixed(2)}, ${y4.zakatAmount.toFixed(2)}] -> Total: ${res.data.totalPendingZakat.toFixed(2)}`);
    });

    // ---------------------------------------------------------------
    // CASE 1B: Middle year has zero Zakat (Year 2 = ₹0 out of 3 years)
    // ---------------------------------------------------------------
    await runCase('Case 1B: Middle year is ₹0 out of 3 selected years', async () => {
      const res = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
        startDate: '2021-03-01',
        yearsCount: 3,
        wealthArray: [
          { cash: 200000, goldGm: 0, silverGm: 0 }, // Year 1: Eligible (5,000)
          { cash: 1000, goldGm: 0, silverGm: 0 },   // Year 2: Below Nisab -> ₹0
          { cash: 300000, goldGm: 0, silverGm: 0 }  // Year 3: Eligible
        ]
      });

      assert.strictEqual(res.data.yearlyBreakdown.length, 3);
      const [y1, y2, y3] = res.data.yearlyBreakdown;
      assert.ok(approxEqual(y1.zakatAmount, 5000));
      assert.strictEqual(y2.zakatAmount, 0);
      assert.ok(approxEqual(y3.zakatAmount, (300000 - 5000) * ZAKAT_RATE));
      assert.ok(approxEqual(res.data.totalPendingZakat, y1.zakatAmount + y2.zakatAmount + y3.zakatAmount));
      console.log(`  Breakdown: [${y1.zakatAmount}, ${y2.zakatAmount}, ${y3.zakatAmount}] -> Total: ${res.data.totalPendingZakat}`);
    });

    // ---------------------------------------------------------------
    // CASE 2: Multiple years have zero Zakat (5 years, 2 are ₹0)
    // ---------------------------------------------------------------
    await runCase('Case 2: Five years with Years 1 & 3 = ₹0 and Years 2, 4, 5 > 0', async () => {
      // Choose cash values so Year 2 = 4000, Year 4 = 6000, Year 5 = 8000 (mirroring prompt example!)
      // Year 1: 0 (< Nisab) -> 0
      // Year 2: 160,000 * 0.025 = 4,000 (cumulative = 4,000)
      // Year 3: 5,000 (< Nisab) -> 0 (cumulative stays 4,000)
      // Year 4: (244,000 - 4,000) * 0.025 = 6,000 (cumulative = 10,000)
      // Year 5: (330,000 - 10,000) * 0.025 = 8,000 (total = 18,000)
      const res = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
        startDate: '2021-01-15',
        yearsCount: 5,
        wealthArray: [
          { cash: 0, goldGm: 0, silverGm: 0 },
          { cash: 160000, goldGm: 0, silverGm: 0 },
          { cash: 5000, goldGm: 0, silverGm: 0 },
          { cash: 244000, goldGm: 0, silverGm: 0 },
          { cash: 330000, goldGm: 0, silverGm: 0 }
        ]
      });

      assert.strictEqual(res.data.cycleBroken, false);
      assert.strictEqual(res.data.yearlyBreakdown.length, 5);
      const amounts = res.data.yearlyBreakdown.map(y => y.zakatAmount);
      assert.deepStrictEqual(amounts, [0, 4000, 0, 6000, 8000]);
      assert.strictEqual(res.data.totalPendingZakat, 18000);
      console.log(`  Breakdown: ${JSON.stringify(amounts)} -> Total: ₹${res.data.totalPendingZakat}`);
    });

    // ---------------------------------------------------------------
    // CASE 3: All selected years have zero Zakat
    // ---------------------------------------------------------------
    await runCase('Case 3: All selected years produce ₹0', async () => {
      const res = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
        startDate: '2021-05-01',
        yearsCount: 4,
        wealthArray: [
          { cash: 1000, goldGm: 0, silverGm: 0 },
          { cash: 2000, goldGm: 0, silverGm: 0 },
          { cash: 0, goldGm: 0, silverGm: 0 },
          { cash: 500, goldGm: 0, silverGm: 0 }
        ]
      });

      assert.strictEqual(res.data.yearlyBreakdown.length, 4);
      assert.ok(res.data.yearlyBreakdown.every(y => y.zakatAmount === 0 && y.status === 'Below Nisab'));
      assert.strictEqual(res.data.totalPendingZakat, 0);
      console.log('  All 4 years returned ₹0 individually, Total = ₹0');
    });

    // ---------------------------------------------------------------
    // CASE 4: No year has zero Zakat (exact preservation of math)
    // ---------------------------------------------------------------
    await runCase('Case 4: All positive years match existing calculation & aggregation identically', async () => {
      const res = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
        startDate: '2021-04-01',
        yearsCount: 3,
        wealthArray: [
          { cash: 200000, goldGm: 10, silverGm: 50 },
          { cash: 250000, goldGm: 10, silverGm: 50 },
          { cash: 300000, goldGm: 10, silverGm: 50 }
        ]
      });

      assert.strictEqual(res.data.yearlyBreakdown.length, 3);
      let expectedCumulative = 0;
      for (const y of res.data.yearlyBreakdown) {
        assert.strictEqual(y.status, 'Eligible');
        assert.ok(y.nisab > 0);
        const expectedEff = y.userWealth - expectedCumulative;
        assert.ok(approxEqual(y.effectiveWealth, expectedEff));
        const expectedZakat = expectedEff * ZAKAT_RATE;
        assert.ok(approxEqual(y.zakatAmount, expectedZakat));
        expectedCumulative += expectedZakat;
      }
      assert.ok(approxEqual(res.data.totalPendingZakat, expectedCumulative));
      console.log(`  Verified exact formula preservation across all 3 years -> Total: ₹${res.data.totalPendingZakat.toFixed(2)}`);
    });

    // ---------------------------------------------------------------
    // CASE 5: Missing historical rate data (valid 2021+ date with missing year + valid years)
    // ---------------------------------------------------------------
    await runCase('Case 5: Missing historical rate data handled as missing, NOT zero Zakat', async () => {
      // 2021-01-15 is 1 Jumada al-akhira 1442 AH -> +1 year is 1443 AH (stubbed missing),
      // +2 years is 1444 AH (exists in DB), +3 years is 1445 AH (exists in DB)
      const originalFindOne = PastRate.findOne.bind(PastRate);
      PastRate.findOne = (query, ...rest) => {
        const pattern = query?.hijriDate?.source || String(query?.hijriDate || '');
        if (pattern.includes('1443')) {
          return { lean: async () => null };
        }
        return originalFindOne(query, ...rest);
      };

      try {
        const res = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
          startDate: '2021-01-15',
          yearsCount: 3,
          wealthArray: [
            { cash: 500000, goldGm: 0, silverGm: 0 }, // 1443 AH - Rate Data Missing
            { cash: 200000, goldGm: 0, silverGm: 0 }, // 1444 AH - Valid rate -> 5000
            { cash: 300000, goldGm: 0, silverGm: 0 }  // 1445 AH - Valid rate -> (300000 - 5000) * 0.025 = 7375
          ]
        });

        assert.strictEqual(res.data.yearlyBreakdown.length, 3);
        const [yMissing, y2, y3] = res.data.yearlyBreakdown;
        assert.strictEqual(yMissing.status, 'Rate Data Missing');
        assert.strictEqual(yMissing.rateMissing, true);
        assert.strictEqual(yMissing.zakatAmount, null, 'Missing rate must NOT be reported as zakatAmount: 0');
        assert.ok(approxEqual(y2.zakatAmount, 5000), 'Year 2 must calculate normally');
        assert.ok(approxEqual(y3.zakatAmount, 7375), 'Year 3 must calculate normally');
        assert.ok(approxEqual(res.data.totalPendingZakat, 5000 + 7375));
        console.log(`  Year 1 status=${yMissing.status}, zakatAmount=${yMissing.zakatAmount}; Year 2=${y2.zakatAmount}, Year 3=${y3.zakatAmount}`);
      } finally {
        PastRate.findOne = originalFindOne;
      }
    });

    // ---------------------------------------------------------------
    // CASE 6: Different combinations (2 years, 5 years alternating, last year 0)
    // ---------------------------------------------------------------
    await runCase('Case 6: Various year counts & alternating zero positions', async () => {
      // 2 years: [0, 5000]
      const r2 = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
        startDate: '2023-01-15',
        yearsCount: 2,
        wealthArray: [
          { cash: 0, goldGm: 0, silverGm: 0 },
          { cash: 200000, goldGm: 0, silverGm: 0 }
        ]
      });
      assert.strictEqual(r2.data.yearlyBreakdown.length, 2);
      assert.strictEqual(r2.data.totalPendingZakat, 5000);

      // 5 years: [5000, 5000, 0, 0, 5000] (approx)
      const r5 = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
        startDate: '2021-01-15',
        yearsCount: 5,
        wealthArray: [
          { cash: 200000, goldGm: 0, silverGm: 0 }, // 5000
          { cash: 205000, goldGm: 0, silverGm: 0 }, // (205000-5000)*0.025 = 5000
          { cash: 1000, goldGm: 0, silverGm: 0 },   // 0
          { cash: 2000, goldGm: 0, silverGm: 0 },   // 0
          { cash: 210000, goldGm: 0, silverGm: 0 }  // (210000-10000)*0.025 = 5000
        ]
      });
      assert.strictEqual(r5.data.yearlyBreakdown.length, 5);
      assert.deepStrictEqual(r5.data.yearlyBreakdown.map(y => y.zakatAmount), [5000, 5000, 0, 0, 5000]);
      assert.strictEqual(r5.data.totalPendingZakat, 15000);
      console.log('  Verified 2-year and 5-year alternating combinations cleanly.');
    });

    // ---------------------------------------------------------------
    // CASE 7: Single-year calculation & /past endpoint parity
    // ---------------------------------------------------------------
    await runCase('Case 7: Single-year /past-bulk & /past endpoint behavior', async () => {
      // Single year eligible
      const sEligible = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
        startDate: '2024-02-01',
        yearsCount: 1,
        wealthArray: [{ cash: 200000, goldGm: 0, silverGm: 0 }]
      });
      assert.strictEqual(sEligible.data.yearlyBreakdown.length, 1);
      assert.strictEqual(sEligible.data.totalPendingZakat, 5000);

      // Single year zero
      const sZero = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
        startDate: '2024-02-01',
        yearsCount: 1,
        wealthArray: [{ cash: 1000, goldGm: 0, silverGm: 0 }]
      });
      assert.strictEqual(sZero.data.yearlyBreakdown.length, 1);
      assert.strictEqual(sZero.data.totalPendingZakat, 0);

      // Legacy /past endpoint singleYear: true
      const pSingle = await axios.post(`${baseURL}/api/zakat/past`, {
        englishDate: '2023-02-01',
        netCash: 200000,
        goldGm: 0,
        silverGm: 0,
        singleYear: true
      });
      assert.strictEqual(pSingle.data.yearlyBreakdown.length, 1);
      assert.strictEqual(pSingle.data.totalPendingZakat, 5000);

      console.log('  Single-year Past Zakat calculations preserved identically.');
    });

  } finally {
    await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
  }

  console.log('\n════════════════════════════════════════════════════════════════════');
  console.log(`🎉 SUMMARY: ${passed}/${total} TEST CASES PASSED`);
  console.log('════════════════════════════════════════════════════════════════════\n');

  process.exit(passed === total ? 0 : 1);
}

runTests().catch(err => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
