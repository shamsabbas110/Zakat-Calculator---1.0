require('node:dns/promises').setServers(['1.1.1.1', '8.8.8.8']);
const mongoose = require('mongoose');
const dotenv = require('dotenv');
const path = require('path');
const {
  getTodayIstMidnightUtc,
  carryForwardMissingWeekends
} = require('./weekendCarryForward');

dotenv.config({ path: path.join(__dirname, '../.env') });

async function run() {
  try {
    await mongoose.connect(process.env.MONGO_URI);
    console.log('Connected to DB.');

    const startDate = '2021-01-01';
    const endDate = getTodayIstMidnightUtc();
    console.log(`Checking weekend gaps (Sat/Sun only) from ${startDate} to ${endDate.toISOString().split('T')[0]}...`);

    const { inserted, skippedExisting, missingFridayGaps } = await carryForwardMissingWeekends({
      startDate,
      endDate
    });

    console.log(`Existing weekend records preserved: ${skippedExisting.length}`);
    console.log(`Inserted missing weekend records: ${inserted.length}`);
    for (const item of inserted) {
      console.log(
        `  + ${item.date} (${item.day}) | ${item.hijriDate} | Gold=${item.goldRatePerGram}, Silver=${item.silverRatePerGram} | Source Friday=${item.sourceFriday} | isCarriedForward=${item.isCarriedForward}`
      );
    }

    if (missingFridayGaps.length > 0) {
      console.warn(`Missing Friday rates skipped (${missingFridayGaps.length}):`, missingFridayGaps);
    }

    await mongoose.disconnect();
    console.log('Weekend gap fill complete. Database connection closed.');
    process.exit(0);
  } catch (err) {
    console.error('❌ Gap fill failed:', err);
    try { await mongoose.disconnect(); } catch { /* ignore */ }
    process.exit(1);
  }
}

run();
