const moment = require('moment-hijri');
require('moment-timezone');
const PastRate = require('../models/PastRate');

moment.locale('en');

const HIJRI_MONTHS = [
  "Muharram", "Safar", "Rabi' al-awwal", "Rabi' al-thani",
  "Jumada al-ula", "Jumada al-akhira", "Rajab", "Sha'ban",
  "Ramadan", "Shawwal", "Dhu al-Qi'dah", "Dhu al-Hijjah"
];

/**
 * Computes the -1 day IST-adjusted Hijri display string for a rate date.
 */
function getAdjustedHijriDate(date) {
  const m = moment(date).tz('Asia/Kolkata').subtract(1, 'days');
  return `${m.iDate()} ${HIJRI_MONTHS[m.iMonth()]} ${m.iYear()} AH`;
}

/**
 * Returns the English weekday name in UTC for a UTC-midnight date document.
 */
function getUtcDayName(date) {
  return new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' }).format(date);
}

/**
 * Normalizes a Date or YYYY-MM-DD string to UTC midnight.
 */
function toUtcMidnight(input) {
  if (typeof input === 'string') {
    const trimmed = input.trim();
    const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) {
      throw new Error(`Invalid date string supplied to toUtcMidnight: ${input}`);
    }
    return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  }
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid date supplied to toUtcMidnight: ${input}`);
  }
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/**
 * Returns today's IST calendar date normalized to UTC midnight.
 */
function getTodayIstMidnightUtc() {
  const todayIst = moment().tz('Asia/Kolkata');
  return new Date(Date.UTC(todayIst.year(), todayIst.month(), todayIst.date()));
}

/**
 * Idempotently carries forward Friday's gold/silver rates onto missing Saturday and Sunday
 * documents only. Existing documents and Monday-Friday dates are never overwritten or filled.
 * If the immediately preceding Friday record is missing, skips insertion and reports the gap.
 */
async function carryForwardMissingWeekends({ startDate, endDate, Model = PastRate } = {}) {
  const start = toUtcMidnight(startDate || '2021-01-01');
  const end = toUtcMidnight(endDate || getTodayIstMidnightUtc());

  const inserted = [];
  const skippedExisting = [];
  const missingFridayGaps = [];

  if (start > end) {
    return { inserted, skippedExisting, missingFridayGaps };
  }

  for (let cur = new Date(start); cur <= end; cur.setUTCDate(cur.getUTCDate() + 1)) {
    const utcDate = new Date(cur);
    const dow = utcDate.getUTCDay();

    // Carry forward ONLY to Saturday (6) and Sunday (0); never fill missing weekdays
    if (dow !== 6 && dow !== 0) {
      continue;
    }

    const isoDate = utcDate.toISOString().split('T')[0];

    const existing = await Model.findOne({ date: utcDate }).select('_id').lean();
    if (existing) {
      skippedExisting.push(isoDate);
      continue;
    }

    const fridayOffset = dow === 6 ? 1 : 2;
    const fridayDate = new Date(utcDate);
    fridayDate.setUTCDate(fridayDate.getUTCDate() - fridayOffset);
    const fridayIso = fridayDate.toISOString().split('T')[0];

    const fridayDoc = await Model.findOne({ date: fridayDate }).lean();
    if (
      !fridayDoc ||
      !Number.isFinite(Number(fridayDoc.goldRatePerGram)) ||
      Number(fridayDoc.goldRatePerGram) <= 0 ||
      !Number.isFinite(Number(fridayDoc.silverRatePerGram)) ||
      Number(fridayDoc.silverRatePerGram) <= 0
    ) {
      const dayName = getUtcDayName(utcDate);
      missingFridayGaps.push({
        date: isoDate,
        day: dayName,
        expectedFriday: fridayIso
      });
      console.warn(
        `[WeekendCarryForward] Skipping ${isoDate} (${dayName}): required Friday rate (${fridayIso}) is missing or invalid.`
      );
      continue;
    }

    const dayName = getUtcDayName(utcDate);
    const hijriDate = getAdjustedHijriDate(utcDate);

    const res = await Model.updateOne(
      { date: utcDate },
      {
        $setOnInsert: {
          date: utcDate,
          day: dayName,
          hijriDate,
          goldRatePerGram: Number(fridayDoc.goldRatePerGram),
          silverRatePerGram: Number(fridayDoc.silverRatePerGram),
          isCarriedForward: true
        }
      },
      { upsert: true }
    );

    if (res.upsertedCount > 0) {
      inserted.push({
        date: isoDate,
        day: dayName,
        hijriDate,
        sourceFriday: fridayIso,
        goldRatePerGram: Number(fridayDoc.goldRatePerGram),
        silverRatePerGram: Number(fridayDoc.silverRatePerGram),
        isCarriedForward: true
      });
    } else {
      skippedExisting.push(isoDate);
    }
  }

  return { inserted, skippedExisting, missingFridayGaps };
}

module.exports = {
  HIJRI_MONTHS,
  getAdjustedHijriDate,
  getUtcDayName,
  toUtcMidnight,
  getTodayIstMidnightUtc,
  carryForwardMissingWeekends
};
