const cron = require('node-cron');
const axios = require('axios');
const moment = require('moment-hijri');
require('moment-timezone'); // Extends the moment object above
const mongoose = require('mongoose');
const PastRate = require('../models/PastRate');
const {
  getAdjustedHijriDate,
  getUtcDayName,
  getTodayIstMidnightUtc,
  carryForwardMissingWeekends
} = require('./weekendCarryForward');

// Force English locale
moment.locale('en');

// Website helper emulators
function D(y, m, d) { return new Date(Date.UTC(y, m - 1, d)); }
function R(v, p) { return v / Math.pow(10, p); }
function getIstCurrentYear(now = new Date()) { return moment(now).tz('Asia/Kolkata').year(); }

async function updateRates(forceSync = false) {
  try {
    console.log(`[Cron] Updating rates at ${new Date().toISOString()}`);
    const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' };
    const currentYear = getIstCurrentYear();

    // 1. Scrape Gold
    const goldRes = await axios.get(`https://www.rupeerates.in/gold/${currentYear}`, { headers });
    const goldMatches = goldRes.data.match(/chart_MetalChart\.addChartGroup\(.*?,\[(.*?)\]\);/);
    
    // 2. Scrape Silver
    const silverRes = await axios.get(`https://www.rupeerates.in/silver/${currentYear}`, { headers });
    const silverMatches = silverRes.data.match(/chart_MetalChart\.addChartGroup\(.*?,\[(.*?)\]\);/);

    let latestDate = null;
    let goldPrice = null;
    let silverPrice = null;
    let hDate = null;

    if (goldMatches && silverMatches && goldMatches[1].trim() && silverMatches[1].trim()) {
      const goldItems = goldMatches[1].split('],[');
      const lastGoldItem = goldItems[goldItems.length - 1];
      const goldParts = lastGoldItem.match(/D\((\d+),(\d+),(\d+)\),R\((\d+),(\d+)\)/);

      const silverItems = silverMatches[1].split('],[');
      const lastSilverItem = silverItems[silverItems.length - 1];
      const silverParts = lastSilverItem.match(/D\((\d+),(\d+),(\d+)\),R\((\d+),(\d+)\)/);

      if (goldParts && silverParts) {
        latestDate = D(goldParts[1], goldParts[2], goldParts[3]);
        goldPrice = R(goldParts[4], goldParts[5]);
        silverPrice = R(silverParts[4], silverParts[5]);

        // 3. Save to DB (Only if it's a real new date from website)
        hDate = getAdjustedHijriDate(latestDate);
        const dayName = getUtcDayName(latestDate);

        await PastRate.findOneAndUpdate(
          { date: latestDate },
          {
            day: dayName,
            hijriDate: hDate,
            goldRatePerGram: goldPrice,
            silverRatePerGram: silverPrice,
            isCarriedForward: false
          },
          { upsert: true, new: true }
        );

        console.log(`[Cron] Successfully updated rates for ${latestDate.toISOString().split('T')[0]} (${dayName})`);
      } else {
        console.warn(`[Cron] No parseable rate items yet for ${currentYear}; running weekend lookback only.`);
      }
    } else {
      console.warn(`[Cron] No chart data arrays available yet for ${currentYear}; running weekend lookback only.`);
    }

    // --- WEEKEND-ONLY CARRY-FORWARD LOOKBACK ---
    // Repairs missing Saturday/Sunday entries using their preceding Friday even if
    // Monday's real rate was already published before this cron run, without ever
    // filling missing weekdays or overwriting existing records.
    let finalResult = latestDate ? { date: latestDate, goldPrice, silverPrice, hDate } : null;
    const today = getTodayIstMidnightUtc();
    const minSupported = new Date('2021-01-01T00:00:00.000Z');
    const lookbackStart = new Date(today);
    lookbackStart.setUTCDate(lookbackStart.getUTCDate() - 30);
    const windowStart = lookbackStart < minSupported ? minSupported : lookbackStart;

    const weekendSummary = await carryForwardMissingWeekends({
      startDate: windowStart,
      endDate: today
    });
    if (weekendSummary.inserted.length > 0) {
      console.log(`[Cron] Carried forward ${weekendSummary.inserted.length} missing weekend rate(s).`);
    }

    if (!finalResult || today > latestDate) {
      const todayDoc = await PastRate.findOne({ date: today }).lean();
      if (todayDoc) {
        finalResult = {
          date: today,
          goldPrice: todayDoc.goldRatePerGram,
          silverPrice: todayDoc.silverRatePerGram,
          hDate: todayDoc.hijriDate
        };
      } else if (!finalResult) {
        const newestDoc = await PastRate.findOne().sort({ date: -1 }).lean();
        if (newestDoc) {
          finalResult = {
            date: newestDoc.date,
            goldPrice: newestDoc.goldRatePerGram,
            silverPrice: newestDoc.silverRatePerGram,
            hDate: newestDoc.hijriDate
          };
        }
      }
    }

    return finalResult;

  } catch (err) {
    console.error('[Cron] Error in rate update task:', err.message);
    return null;
  }
}

let isCronInitialized = false;

// Initialize Cron Job (Runs at 12 AM, 10 AM, 2 PM, and 6 PM IST every day)
const initCron = () => {
  if (isCronInitialized) {
    return;
  }
  isCronInitialized = true;

  // 0 0,10,14,18 * * * = Runs 4 times a day for fresh market updates
  cron.schedule('0 0,10,14,18 * * *', () => {
    console.log(`[Cron] Scheduled Sync Triggered at ${moment().tz('Asia/Kolkata').format('HH:mm')}`);
    updateRates(false); 
  }, {
    scheduled: true,
    timezone: "Asia/Kolkata"
  });
  console.log('✅ Gold/Silver Rate Cron Job Initialized (10 AM, 2 PM, 6 PM, 12 AM IST)');
  
  // Also run once on startup
  updateRates(false);
};

module.exports = { initCron, updateRates, getIstCurrentYear };
