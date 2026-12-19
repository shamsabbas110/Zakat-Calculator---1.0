require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const axios = require('axios');

const connectDB = require('../config/db');
const PastRate = require('../models/PastRate');
const {
  getAdjustedHijriDate,
  getUtcDayName,
  getTodayIstMidnightUtc,
  carryForwardMissingWeekends
} = require('../utils/weekendCarryForward');

function parseRates(html) {
  const regex = /\[D\((\d{4}),(\d{1,2}),(\d{1,2})\),R\((\d+),(\d+)\)\]/g;

  const rates = new Map();
  let match;

  while ((match = regex.exec(html)) !== null) {
    const [, year, month, day, value, precision] = match;

    const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

    rates.set(dateKey, {
      date: new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))),
      rate: Number(value) / Math.pow(10, Number(precision)),
    });
  }

  return rates;
}

async function fetchYearRates(metal, year, headers) {
  const url = `https://www.rupeerates.in/${metal}/${year}`;

  const response = await axios.get(url, { headers });

  return parseRates(response.data);
}

function getBackfillYearRange(nowIstMidnightUtc = getTodayIstMidnightUtc()) {
  const maxYear = Math.max(2021, nowIstMidnightUtc.getUTCFullYear());
  return { startYear: 2021, endYear: maxYear };
}

async function backfillHistoricalRates() {
  const headers = {
    'User-Agent': 'Mozilla/5.0',
  };

  await connectDB();

  try {
    const { startYear, endYear } = getBackfillYearRange();
    for (let year = startYear; year <= endYear; year++) {
      console.log(`\nFetching historical rates for ${year}...`);

      try {
        const goldRates = await fetchYearRates('gold', year, headers);
        const silverRates = await fetchYearRates('silver', year, headers);

        let saved = 0;

        for (const [dateKey, gold] of goldRates) {
          const silver = silverRates.get(dateKey);

          if (!silver) continue;

          const dayName = getUtcDayName(gold.date);

          await PastRate.findOneAndUpdate(
            { date: gold.date },
            {
              $set: {
                day: dayName,
                hijriDate: getAdjustedHijriDate(gold.date),
                goldRatePerGram: gold.rate,
                silverRatePerGram: silver.rate,
                isCarriedForward: false,
              },
            },
            { upsert: true, new: true }
          );

          saved++;
        }

        console.log(`${year}: ${saved} date records saved/updated.`);
      } catch (error) {
        console.log(`${year}: Could not fetch data - ${error.message}`);
      }
    }

    const weekendSummary = await carryForwardMissingWeekends({
      startDate: '2021-01-01',
      endDate: getTodayIstMidnightUtc()
    });
    console.log(`Weekend carry-forward inserted ${weekendSummary.inserted.length} missing Saturday/Sunday record(s).`);
    if (weekendSummary.missingFridayGaps.length > 0) {
      console.warn(`Missing Friday rates skipped (${weekendSummary.missingFridayGaps.length}):`, weekendSummary.missingFridayGaps);
    }

    console.log('\nHistorical backfill completed.');
  } catch (error) {
    console.error('Backfill failed:', error.message);
  } finally {
    const mongoose = require('mongoose');
    await mongoose.disconnect();
    console.log('Database connection closed.');
  }
}

if (require.main === module) {
  backfillHistoricalRates();
}

module.exports = { backfillHistoricalRates, getBackfillYearRange, parseRates };
