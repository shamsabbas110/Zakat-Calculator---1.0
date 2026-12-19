require('node:dns/promises').setServers(['1.1.1.1', '8.8.8.8']);
const path = require('path');
const fs = require('fs');
process.env.NODE_ENV = 'test';
require('dotenv').config({ path: path.join(__dirname, '.env') });

const assert = require('assert');
const mongoose = require('mongoose');
const connectDB = require('./config/db');
const PastRate = require('./models/PastRate');
const {
  getAdjustedHijriDate,
  getUtcDayName,
  toUtcMidnight,
  carryForwardMissingWeekends
} = require('./utils/weekendCarryForward');

async function runTests() {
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

  // Use isolated future 2099 test dates strictly outside 2021-2026 production data
  // 2099-01-09 = Friday, 10 = Sat, 11 = Sun, 12 = Mon, 13 = Tue, 14 = Wed, 15 = Thu, 16 = Fri, 17 = Sat, 18 = Sun
  const testRangeStart = new Date('2099-01-01T00:00:00.000Z');
  const testRangeEnd = new Date('2099-01-31T00:00:00.000Z');

  try {
    await connectDB();
    await PastRate.deleteMany({ date: { $gte: testRangeStart, $lte: testRangeEnd } });

    await runCase('1. Hijri & UTC weekday helpers compute exact Oct 17 & Oct 18, 2026 values', async () => {
      const sat = toUtcMidnight('2026-10-17');
      const sun = toUtcMidnight('2026-10-18');
      assert.strictEqual(sat.getUTCDay(), 6);
      assert.strictEqual(sun.getUTCDay(), 0);
      assert.strictEqual(getUtcDayName(sat), 'Saturday');
      assert.strictEqual(getUtcDayName(sun), 'Sunday');
      assert.strictEqual(getAdjustedHijriDate(sat), '5 Jumada al-ula 1448 AH');
      assert.strictEqual(getAdjustedHijriDate(sun), '6 Jumada al-ula 1448 AH');
    });

    await runCase('2. Weekend-only carry-forward fills Sat/Sun from Friday, preserves Mon/Tue, skips missing Wed, and skips when Friday is absent', async () => {
      const dFri1 = toUtcMidnight('2099-01-09'); // Friday (present)
      const dMon = toUtcMidnight('2099-01-12');  // Monday (present - already exists)
      const dTue = toUtcMidnight('2099-01-13');  // Tuesday (present)
      const dThu = toUtcMidnight('2099-01-15');  // Thursday (present; Fri 2099-01-16 intentionally missing!)

      assert.strictEqual(dFri1.getUTCDay(), 5);
      assert.strictEqual(dMon.getUTCDay(), 1);

      await PastRate.create([
        {
          date: dFri1,
          day: 'Friday',
          hijriDate: getAdjustedHijriDate(dFri1),
          goldRatePerGram: 12738.04,
          silverRatePerGram: 176.1457,
          isCarriedForward: false
        },
        {
          date: dMon,
          day: 'Monday',
          hijriDate: getAdjustedHijriDate(dMon),
          goldRatePerGram: 12714.16,
          silverRatePerGram: 175.7643,
          isCarriedForward: false
        },
        {
          date: dTue,
          day: 'Tuesday',
          hijriDate: getAdjustedHijriDate(dTue),
          goldRatePerGram: 12568.99,
          silverRatePerGram: 174.3516,
          isCarriedForward: false
        },
        {
          date: dThu,
          day: 'Thursday',
          hijriDate: getAdjustedHijriDate(dThu),
          goldRatePerGram: 12600.0,
          silverRatePerGram: 175.0,
          isCarriedForward: false
        }
      ]);

      const res = await carryForwardMissingWeekends({
        startDate: '2099-01-09',
        endDate: '2099-01-18'
      });

      // Only Sat 2099-01-10 and Sun 2099-01-11 should be inserted
      assert.deepStrictEqual(res.inserted.map((r) => r.date), ['2099-01-10', '2099-01-11']);

      const satDoc = await PastRate.findOne({ date: toUtcMidnight('2099-01-10') }).lean();
      const sunDoc = await PastRate.findOne({ date: toUtcMidnight('2099-01-11') }).lean();
      assert.ok(satDoc && sunDoc);
      assert.strictEqual(satDoc.day, 'Saturday');
      assert.strictEqual(satDoc.goldRatePerGram, 12738.04);
      assert.strictEqual(satDoc.silverRatePerGram, 176.1457);
      assert.strictEqual(satDoc.isCarriedForward, true);
      assert.strictEqual(satDoc.hijriDate, getAdjustedHijriDate(toUtcMidnight('2099-01-10')));

      assert.strictEqual(sunDoc.day, 'Sunday');
      assert.strictEqual(sunDoc.goldRatePerGram, 12738.04);
      assert.strictEqual(sunDoc.silverRatePerGram, 176.1457);
      assert.strictEqual(sunDoc.isCarriedForward, true);
      assert.strictEqual(sunDoc.hijriDate, getAdjustedHijriDate(toUtcMidnight('2099-01-11')));

      // Monday & Tuesday must keep their original real historical rates untouched
      const monAfter = await PastRate.findOne({ date: dMon }).lean();
      const tueAfter = await PastRate.findOne({ date: dTue }).lean();
      assert.strictEqual(monAfter.goldRatePerGram, 12714.16);
      assert.strictEqual(monAfter.silverRatePerGram, 175.7643);
      assert.strictEqual(monAfter.isCarriedForward, false);
      assert.strictEqual(tueAfter.goldRatePerGram, 12568.99);
      assert.strictEqual(tueAfter.silverRatePerGram, 174.3516);
      assert.strictEqual(tueAfter.isCarriedForward, false);

      // Missing Wednesday (2099-01-14) MUST remain null (never carried forward to weekdays)
      const wedDoc = await PastRate.findOne({ date: toUtcMidnight('2099-01-14') }).lean();
      assert.strictEqual(wedDoc, null);

      // Weekend 2099-01-17/18 whose Friday (2099-01-16) is missing MUST NOT copy Thursday; must be reported
      const satNoFri = await PastRate.findOne({ date: toUtcMidnight('2099-01-17') }).lean();
      const sunNoFri = await PastRate.findOne({ date: toUtcMidnight('2099-01-18') }).lean();
      assert.strictEqual(satNoFri, null);
      assert.strictEqual(sunNoFri, null);
      assert.deepStrictEqual(res.missingFridayGaps, [
        { date: '2099-01-17', day: 'Saturday', expectedFriday: '2099-01-16' },
        { date: '2099-01-18', day: 'Sunday', expectedFriday: '2099-01-16' }
      ]);
    });

    await runCase('3. Re-running carryForwardMissingWeekends is idempotent and creates zero duplicates', async () => {
      const res2 = await carryForwardMissingWeekends({
        startDate: '2099-01-09',
        endDate: '2099-01-18'
      });
      assert.strictEqual(res2.inserted.length, 0);
      assert.strictEqual(await PastRate.countDocuments({ date: toUtcMidnight('2099-01-10') }), 1);
      assert.strictEqual(await PastRate.countDocuments({ date: toUtcMidnight('2099-01-11') }), 1);
    });

    await runCase('4. Standalone scripts import weekendCarryForward.js without importing cronJob.js', async () => {
      const fillGapsSrc = fs.readFileSync(path.join(__dirname, 'utils/fillGaps.js'), 'utf8');
      const backfillSrc = fs.readFileSync(path.join(__dirname, 'scripts/backfillHistoricalRates.js'), 'utf8');
      const cronSrc = fs.readFileSync(path.join(__dirname, 'utils/cronJob.js'), 'utf8');

      assert.ok(fillGapsSrc.includes('./weekendCarryForward') && !fillGapsSrc.includes('cronJob'));
      assert.ok(backfillSrc.includes('../utils/weekendCarryForward') && !backfillSrc.includes('cronJob'));
      assert.ok(cronSrc.includes('./weekendCarryForward') && cronSrc.includes('carryForwardMissingWeekends'));
    });

    console.log(`\nSummary: ${passed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await PastRate.deleteMany({ date: { $gte: testRangeStart, $lte: testRangeEnd } });
    await mongoose.disconnect();
  }
}

runTests().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
