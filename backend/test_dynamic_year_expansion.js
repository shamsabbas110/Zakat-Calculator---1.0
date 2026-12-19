/**
 * test_dynamic_year_expansion.js
 * Automated regression suite for Dynamic Past Zakat Year Expansion (2021 Onwards).
 * Tests 2026, 2027, 2028, and 2029 calendar rollovers in Asia/Kolkata without mutating
 * production MongoDB records or hardcoding unverified Hijri dates.
 */

require('node:dns/promises').setServers(['1.1.1.1', '8.8.8.8']);
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');
process.env.NODE_ENV = 'test';
require('dotenv').config({ path: path.join(__dirname, '.env') });

const assert = require('assert');
const http = require('http');
const axios = require('axios');
const mongoose = require('mongoose');
const moment = require('moment-hijri');
require('moment-timezone');

moment.locale('en');

const connectDB = require('./config/db');
const PastRate = require('./models/PastRate');
const app = require('./app');
const {
  computeSupportedHistoricalRange,
  getIstHijriAnniversaryMoment,
  isIstDateInFuture,
  MAX_YEARS_COUNT
} = require('./utils/numericValidation');
const { getAdjustedHijriDate } = require('./utils/weekendCarryForward');
const { getIstCurrentYear, updateRates } = require('./utils/cronJob');
const { getBackfillYearRange } = require('./scripts/backfillHistoricalRates');

const ZAKAT_RATE = 0.025;
const NISAB_SILVER_WEIGHT = 612.36;

function deriveStartHijriParts(isoDate) {
  const m = moment(`${isoDate}T12:00:00+05:30`).tz('Asia/Kolkata').subtract(1, 'days');
  const hijriMonths = [
    "Muharram", "Safar", "Rabi' al-awwal", "Rabi' al-thani",
    "Jumada al-ula", "Jumada al-akhira", "Rajab", "Sha'ban",
    "Ramadan", "Shawwal", "Dhu al-Qi'dah", "Dhu al-Hijjah"
  ];
  return {
    day: m.iDate(),
    monthNum: m.iMonth(),
    monthName: hijriMonths[m.iMonth()],
    year: m.iYear()
  };
}

function makePastRateStub(gregMoment, goldRatePerGram, silverRatePerGram) {
  const utcDate = new Date(Date.UTC(gregMoment.year(), gregMoment.month(), gregMoment.date()));
  return {
    _id: new mongoose.Types.ObjectId(),
    date: utcDate,
    day: new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(utcDate),
    hijriDate: getAdjustedHijriDate(utcDate),
    goldRatePerGram,
    silverRatePerGram,
    isCarriedForward: false
  };
}

async function withMockedClockAndRates(fakeIsoNow, extraRateDocs, fn) {
  const origDateNow = Date.now;
  const origFindOne = PastRate.findOne.bind(PastRate);
  const origCountDocuments = PastRate.countDocuments.bind(PastRate);
  const fakeMs = new Date(fakeIsoNow).getTime();

  Date.now = () => fakeMs;

  if (Array.isArray(extraRateDocs)) {
    const sortedExtras = [...extraRateDocs].sort((a, b) => a.date - b.date);
    PastRate.findOne = function (query = {}, ...rest) {
      const hasHijriQuery = query && query.hijriDate instanceof RegExp;
      const isEmptySortQuery = !query || Object.keys(query).length === 0;

      if (hasHijriQuery) {
        const matchedExtra = sortedExtras.find((doc) => query.hijriDate.test(doc.hijriDate));
        if (matchedExtra) {
          return {
            lean: async () => matchedExtra,
            then: (resolve, reject) => Promise.resolve(matchedExtra).then(resolve, reject)
          };
        }
      }

      const realQuery = origFindOne(query, ...rest);
      if (!isEmptySortQuery) {
        return realQuery;
      }

      // Intercept PastRate.findOne().sort({ date: -1 / 1 }) so latestRate includes/excludes synthetic docs
      let sortSpec = null;
      const wrapper = {
        sort(spec) {
          sortSpec = spec;
          realQuery.sort(spec);
          return wrapper;
        },
        select(sel) {
          realQuery.select(sel);
          return wrapper;
        },
        async lean() {
          const base = await realQuery.lean();
          if (sortSpec && sortSpec.date === -1 && sortedExtras.length > 0) {
            const topExtra = sortedExtras[sortedExtras.length - 1];
            if (!base || topExtra.date > base.date) return topExtra;
          }
          return base;
        },
        then(resolve, reject) {
          return Promise.resolve(realQuery)
            .then((base) => {
              if (sortSpec && sortSpec.date === -1 && sortedExtras.length > 0) {
                const topExtra = sortedExtras[sortedExtras.length - 1];
                if (!base || topExtra.date > base.date) return topExtra;
              }
              return base;
            })
            .then(resolve, reject);
        }
      };
      return wrapper;
    };

    PastRate.countDocuments = async function (...args) {
      const baseCount = await origCountDocuments(...args);
      return baseCount + sortedExtras.length;
    };
  }

  try {
    return await fn();
  } finally {
    Date.now = origDateNow;
    PastRate.findOne = origFindOne;
    PastRate.countDocuments = origCountDocuments;
  }
}

async function runTests() {
  console.log('====================================================================');
  console.log('DYNAMIC PAST ZAKAT YEAR EXPANSION (2021 ONWARDS) TEST SUITE');
  console.log('====================================================================\n');

  await connectDB();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseURL = `http://localhost:${port}`;

  let passed = 0;
  let total = 0;

  async function runCase(name, fn) {
    total++;
    try {
      await fn();
      console.log(`  PASS: ${name}`);
      passed++;
    } catch (err) {
      console.error(`  FAIL: ${name}`);
      console.error(`     ${err.stack || err.message}`);
    }
  }

  try {
    // 1. Supported-range helper across 2026 -> 2027 -> 2028 -> 2029 rollovers in IST
    await runCase('1. computeSupportedHistoricalRange expands immediately on 1 Jan IST (2026->6, 2027->7, 2028->8, 2029->9)', async () => {
      const minRate = new Date('2021-01-01T00:00:00.000Z');

      const dec31_2026 = computeSupportedHistoricalRange({
        minRateDate: minRate,
        latestRateDate: new Date('2026-12-31T00:00:00.000Z'),
        now: new Date('2026-12-31T18:29:59.000Z') // 2026-12-31 23:59:59 IST
      });
      assert.strictEqual(dec31_2026.currentIstYear, 2026);
      assert.strictEqual(dec31_2026.maxSupportedYears, 6);
      assert.strictEqual(dec31_2026.maxSupportedDate, '2026-12-31');

      const jan1_2027_midnightIst = computeSupportedHistoricalRange({
        minRateDate: minRate,
        latestRateDate: new Date('2026-12-31T00:00:00.000Z'),
        now: new Date('2026-12-31T18:30:00.000Z') // 2027-01-01 00:00:00 IST (still Dec 31 UTC!)
      });
      assert.strictEqual(jan1_2027_midnightIst.currentIstYear, 2027);
      assert.strictEqual(jan1_2027_midnightIst.maxSupportedYears, 7);
      // maxSupportedDate must never exceed latest available PastRate date
      assert.strictEqual(jan1_2027_midnightIst.maxSupportedDate, '2026-12-31');

      const jan1_2027_synced = computeSupportedHistoricalRange({
        minRateDate: minRate,
        latestRateDate: new Date('2027-01-01T00:00:00.000Z'),
        now: new Date('2027-01-01T06:00:00.000Z')
      });
      assert.strictEqual(jan1_2027_synced.maxSupportedYears, 7);
      assert.strictEqual(jan1_2027_synced.maxSupportedDate, '2027-01-01');

      const jan1_2028 = computeSupportedHistoricalRange({
        minRateDate: minRate,
        latestRateDate: new Date('2028-01-01T00:00:00.000Z'),
        now: new Date('2027-12-31T18:30:00.000Z') // 2028-01-01 00:00:00 IST
      });
      assert.strictEqual(jan1_2028.currentIstYear, 2028);
      assert.strictEqual(jan1_2028.maxSupportedYears, 8);
      assert.strictEqual(jan1_2028.maxSupportedDate, '2028-01-01');

      const jan1_2029 = computeSupportedHistoricalRange({
        minRateDate: minRate,
        latestRateDate: new Date('2029-01-01T00:00:00.000Z'),
        now: new Date('2028-12-31T18:30:00.000Z') // 2029-01-01 00:00:00 IST
      });
      assert.strictEqual(jan1_2029.currentIstYear, 2029);
      assert.strictEqual(jan1_2029.maxSupportedYears, 9);
      assert.strictEqual(jan1_2029.maxSupportedDate, '2029-01-01');

      // Bounded by MAX_YEARS_COUNT (25)
      const farFuture = computeSupportedHistoricalRange({
        minRateDate: minRate,
        latestRateDate: new Date('2060-01-01T00:00:00.000Z'),
        now: new Date('2060-01-01T00:00:00.000Z')
      });
      assert.strictEqual(farFuture.maxSupportedYears, MAX_YEARS_COUNT);
    });

    // 2. Frontend IST fallback helpers consistency across distinct OS timezones
    await runCase('2. Frontend IST fallback helpers ignore browser local timezone across New_York, UTC, and Kolkata', async () => {
      const historyUrl = pathToFileURL(path.resolve(__dirname, '../frontend/src/utils/historyTotals.js')).href;
      const script = `
        import(${JSON.stringify(historyUrl)}).then(({ getIstIsoDateString, getIstMaxSupportedYears }) => {
          const jan1_2027_ist = new Date('2026-12-31T18:30:00.000Z');
          const jan1_2028_ist = new Date('2027-12-31T18:30:00.000Z');
          if (getIstIsoDateString(jan1_2027_ist) !== '2027-01-01') process.exit(2);
          if (getIstMaxSupportedYears(jan1_2027_ist) !== 7) process.exit(3);
          if (getIstIsoDateString(jan1_2028_ist) !== '2028-01-01') process.exit(4);
          if (getIstMaxSupportedYears(jan1_2028_ist) !== 8) process.exit(5);
          process.stdout.write('OK');
        });
      `;
      for (const tz of ['America/New_York', 'UTC', 'Asia/Kolkata']) {
        const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
          env: { ...process.env, TZ: tz },
          encoding: 'utf8'
        });
        assert.strictEqual(out, 'OK', `Failed under TZ=${tz}`);
      }
    });

    // 3. Cron and Backfill script have no 2026 caps and use IST year
    await runCase('3. cronJob IST year, empty New Year guard, and dynamic backfillHistoricalRates range', async () => {
      assert.strictEqual(getIstCurrentYear(new Date('2026-12-31T18:30:00.000Z')), 2027);
      assert.strictEqual(getIstCurrentYear(new Date('2027-12-31T18:30:00.000Z')), 2028);
      assert.deepStrictEqual(
        getBackfillYearRange(new Date('2028-01-01T00:00:00.000Z')),
        { startYear: 2021, endYear: 2028 }
      );

      const backfillSrc = fs.readFileSync(path.join(__dirname, 'scripts/backfillHistoricalRates.js'), 'utf8');
      assert.ok(!backfillSrc.includes('year <= 2026'), 'backfillHistoricalRates.js must not hardcode <= 2026');

      const missedSrc = fs.readFileSync(path.join(__dirname, '../frontend/src/pages/MissedZakat.jsx'), 'utf8');
      assert.ok(!missedSrc.includes('maxSupportedYears: 6'), 'MissedZakat.jsx must not hardcode fallback maxSupportedYears: 6');

      // Simulate Jan 1 2027 before rupeerates.in/gold/2027 publishes any data rows (mock all DB writes)
      const origAxiosGet = axios.get;
      const origUpdateOne = PastRate.updateOne;
      const origFindOneAndUpdate = PastRate.findOneAndUpdate;
      axios.get = async () => ({
        data: '<html><script>chart_MetalChart.addChartGroup("x",[]);</script></html>'
      });
      PastRate.updateOne = async () => ({ upsertedCount: 0, modifiedCount: 0 });
      PastRate.findOneAndUpdate = async () => null;
      try {
        const res = await withMockedClockAndRates('2027-01-01T01:00:00+05:30', null, async () => {
          return await updateRates(false);
        });
        assert.ok(res && res.goldPrice > 0 && res.silverPrice > 0, 'Empty Jan 1 chart should fall back cleanly without crashing');
      } finally {
        axios.get = origAxiosGet;
        PastRate.updateOne = origUpdateOne;
        PastRate.findOneAndUpdate = origFindOneAndUpdate;
      }
    });

    // 4. Live 2026 E2E check against production DB (read-only)
    await runCase('4. Live 2026 /rates and /past-bulk calculate 6 completed years and treat Year 7 as future', async () => {
      const latestDoc = await PastRate.findOne().sort({ date: -1 }).select('date').lean();
      const expectedLatestIso = latestDoc.date.toISOString().split('T')[0];

      const ratesRes = await axios.get(`${baseURL}/api/zakat/rates`);
      assert.strictEqual(ratesRes.status, 200);
      assert.strictEqual(ratesRes.data.minSupportedDate, '2021-01-01');
      assert.strictEqual(ratesRes.data.maxSupportedDate, expectedLatestIso);
      assert.strictEqual(ratesRes.data.maxSupportedYears, 6);

      const startHijri = deriveStartHijriParts('2021-01-01');
      const year7Moment = getIstHijriAnniversaryMoment(startHijri, startHijri.year + 7);
      const expectedYear7Greg = year7Moment.format('DD-MM-YYYY');
      const expectedYear7Hijri = `${startHijri.day} ${startHijri.monthName} ${startHijri.year + 7} AH`;

      const datesRes = await axios.post(`${baseURL}/api/zakat/past-dates`, {
        startDate: '2021-01-01',
        yearsCount: 7
      });
      assert.strictEqual(datesRes.status, 200);
      assert.strictEqual(datesRes.data.dates.length, 7);
      assert.strictEqual(datesRes.data.dates[6].gregorian, expectedYear7Greg);
      assert.strictEqual(datesRes.data.dates[6].hijri, expectedYear7Hijri);
      assert.strictEqual(datesRes.data.dates[6].isFuture, isIstDateInFuture(year7Moment));
      assert.strictEqual(datesRes.data.dates[6].isFuture, true);

      const bulkRes = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
        startDate: '2021-01-01',
        yearsCount: 7,
        wealthArray: Array.from({ length: 7 }, () => ({ cash: 250000, goldGm: 0, silverGm: 0 }))
      });
      assert.strictEqual(bulkRes.status, 200);
      assert.strictEqual(bulkRes.data.yearlyBreakdown.length, 6, 'Future 7th year must not be calculated in 2026');
    });

    // 5. Simulated 2027-01-01: 7th year appears in /rates, maxSupportedDate clamped to latest DB rate, Year 7 stays future
    await runCase('5. Simulated 2027-01-01: maxSupportedYears becomes 7 while future Year 7 stays ineligible & maxSupportedDate clamps to DB rate', async () => {
      const latestReal = await PastRate.findOne().sort({ date: -1 }).select('date').lean();
      const dec31_2026_stub = makePastRateStub(moment('2026-12-31T00:00:00+05:30'), 13000, 180);

      await withMockedClockAndRates('2027-01-01T00:05:00+05:30', [dec31_2026_stub], async () => {
        const ratesRes = await axios.get(`${baseURL}/api/zakat/rates`);
        assert.strictEqual(ratesRes.status, 200);
        assert.strictEqual(ratesRes.data.maxSupportedYears, 7);
        assert.strictEqual(ratesRes.data.date, '2027-01-01');
        // Clamped to 2026-12-31 (or latestReal if somehow newer) because 2027-01-01 rate does not exist yet
        const latestAllowed = latestReal.date > dec31_2026_stub.date
          ? latestReal.date.toISOString().split('T')[0]
          : '2026-12-31';
        assert.strictEqual(ratesRes.data.maxSupportedDate, latestAllowed);

        const datesRes = await axios.post(`${baseURL}/api/zakat/past-dates`, {
          startDate: '2021-01-01',
          yearsCount: 7
        });
        assert.strictEqual(datesRes.data.dates[5].isFuture, false);
        assert.strictEqual(datesRes.data.dates[6].isFuture, true);

        const bulkRes = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
          startDate: '2021-01-01',
          yearsCount: 7,
          wealthArray: Array.from({ length: 7 }, () => ({ cash: 250000, goldGm: 0, silverGm: 0 }))
        });
        assert.strictEqual(bulkRes.data.yearlyBreakdown.length, 6, 'Future Year 7 must not be calculated prematurely on 2027-01-01');
      });
    });

    // 6. Simulated 2027 late-year (once Year 7 anniversary has passed): rate present vs rate missing -> N/A
    await runCase('6. Simulated 2027 after Year 7 anniversary: calculates all 7 years when rate exists, or returns N/A when rate missing', async () => {
      const startHijri = deriveStartHijriParts('2021-01-01');
      const year7Moment = getIstHijriAnniversaryMoment(startHijri, startHijri.year + 7);
      // PastRate.hijriDate uses getAdjustedHijriDate (-1 day IST), so the DB rate whose adjusted
      // Hijri date matches year7Moment's target Hijri anniversary is +1 Gregorian day.
      const year7RateDate = year7Moment.clone().add(1, 'days');
      const afterYear7Iso = year7RateDate.clone().add(1, 'days').format('YYYY-MM-DD') + 'T12:00:00+05:30';
      const year7RateStub = makePastRateStub(year7RateDate, 13200, 185);

      // Case A: Year 7 rate exists (derived dynamically from getAdjustedHijriDate)
      await withMockedClockAndRates(afterYear7Iso, [year7RateStub], async () => {
        const res = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
          startDate: '2021-01-01',
          yearsCount: 7,
          wealthArray: Array.from({ length: 7 }, () => ({ cash: 300000, goldGm: 0, silverGm: 0 }))
        });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.data.yearlyBreakdown.length, 7);
        const y7 = res.data.yearlyBreakdown[6];
        assert.strictEqual(y7.hijriDate, year7RateStub.hijriDate);
        assert.strictEqual(y7.status, 'Eligible');
        const expectedNisab7 = NISAB_SILVER_WEIGHT * year7RateStub.silverRatePerGram;
        assert.ok(Math.abs(y7.nisab - expectedNisab7) < 1e-6);
        assert.ok(y7.zakatAmount > 0);
        assert.strictEqual(
          Math.abs(res.data.totalPendingZakat - res.data.yearlyBreakdown.reduce((s, y) => s + (y.zakatAmount || 0), 0)) < 1e-6,
          true
        );
      });

      // Case B: Year 7 rate is MISSING after anniversary -> rateMissing: true, zakatAmount: null (never 0)
      await withMockedClockAndRates(afterYear7Iso, [], async () => {
        const res = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
          startDate: '2021-01-01',
          yearsCount: 7,
          wealthArray: Array.from({ length: 7 }, () => ({ cash: 300000, goldGm: 0, silverGm: 0 }))
        });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.data.yearlyBreakdown.length, 7);
        const y7 = res.data.yearlyBreakdown[6];
        assert.strictEqual(y7.rateMissing, true);
        assert.strictEqual(y7.zakatAmount, null);
        assert.strictEqual(y7.userWealth, null);
        assert.strictEqual(y7.nisab, null);
        assert.strictEqual(y7.status, 'Rate Data Missing');
      });
    });

    // 7. Simulated 2028 full 8-year expansion + calculation
    await runCase('7. Simulated 2028: /rates reports maxSupportedYears === 8 and /past-bulk calculates all 8 years when rates exist', async () => {
      const startHijri = deriveStartHijriParts('2021-01-01');
      const year7Moment = getIstHijriAnniversaryMoment(startHijri, startHijri.year + 7);
      const year8Moment = getIstHijriAnniversaryMoment(startHijri, startHijri.year + 8);
      const year7RateDate = year7Moment.clone().add(1, 'days');
      const year8RateDate = year8Moment.clone().add(1, 'days');
      const afterYear8Iso = year8RateDate.clone().add(1, 'days').format('YYYY-MM-DD') + 'T12:00:00+05:30';

      const y7Stub = makePastRateStub(year7RateDate, 13200, 185);
      const y8Stub = makePastRateStub(year8RateDate, 14000, 195);

      await withMockedClockAndRates(afterYear8Iso, [y7Stub, y8Stub], async () => {
        const ratesRes = await axios.get(`${baseURL}/api/zakat/rates`);
        assert.strictEqual(ratesRes.status, 200);
        assert.strictEqual(ratesRes.data.maxSupportedYears, 8);
        assert.strictEqual(ratesRes.data.maxSupportedDate, year8RateDate.format('YYYY-MM-DD'));

        const bulkRes = await axios.post(`${baseURL}/api/zakat/past-bulk`, {
          startDate: '2021-01-01',
          yearsCount: 8,
          wealthArray: Array.from({ length: 8 }, () => ({ cash: 400000, goldGm: 0, silverGm: 0 }))
        });
        assert.strictEqual(bulkRes.status, 200);
        assert.strictEqual(bulkRes.data.yearlyBreakdown.length, 8);
        assert.strictEqual(bulkRes.data.yearlyBreakdown[7].hijriDate, y8Stub.hijriDate);
        assert.strictEqual(bulkRes.data.yearlyBreakdown[7].status, 'Eligible');
        assert.ok(bulkRes.data.yearlyBreakdown[7].zakatAmount > 0);
        assert.ok(ZAKAT_RATE === 0.025);
      });
    });

    console.log(`\nSUMMARY: ${passed}/${total} tests passed.`);
    if (passed !== total) process.exitCode = 1;
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
