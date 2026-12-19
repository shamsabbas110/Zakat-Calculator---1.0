const mongoose = require('mongoose');
const crypto = require('crypto');
const moment = require('moment-hijri');
require('moment-timezone');
const { getCurrentHijriYear } = require('../utils/hijriCalendar');
const ZakatRecord = require('../models/ZakatRecord');
const PastZakatRecord = require('../models/PastZakatRecord');
const User = require('../models/User');
const PastRate = require('../models/PastRate');
const imagekit = require('../config/imagekit');
const {
  parseStrictNumber,
  parseBooleanFlag,
  validateStrictIsoDate,
  getIstHijriAnniversaryMoment,
  isIstDateInFuture,
  MAX_YEARS_COUNT
} = require('../utils/numericValidation');

moment.locale('en');

const NISAB_SILVER_WEIGHT = 612.36; // grams
const ZAKAT_RATE = 0.025; // 2.5%
const DUPLICATE_SAVE_WINDOW_MS = 5000;
const IDEMPOTENCY_CACHE_TTL_MS = 60000;
const MAX_IDEMPOTENCY_CACHE_SIZE = 1000;
const inFlightSaves = new Map();
const recentIdempotencySaves = new Map();

const HIJRI_MONTHS = [
  "Muharram", "Safar", "Rabi' al-awwal", "Rabi' al-thani",
  "Jumada al-ula", "Jumada al-akhira", "Rajab", "Sha'ban",
  "Ramadan", "Shawwal", "Dhu al-Qi'dah", "Dhu al-Hijjah"
];

const getSaveHijriParts = (dateStr) => {
  let baseMoment;
  if (typeof dateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) {
    baseMoment = moment(`${dateStr.trim()}T12:00:00+05:30`).tz('Asia/Kolkata');
  } else {
    baseMoment = moment(dateStr).tz('Asia/Kolkata');
  }
  const m = baseMoment.subtract(1, 'days');
  if (!m.isValid()) {
    throw new Error('Invalid date supplied for Hijri conversion.');
  }
  const monthIndex = m.iMonth();
  return {
    day: m.iDate(),
    monthNum: monthIndex,
    monthName: HIJRI_MONTHS[monthIndex],
    year: m.iYear()
  };
};

const verifyCurrentSourceInputs = async (sourceInputs, numWealth, numZakat) => {
  const sCash = parseStrictNumber(sourceInputs.netCash, 'sourceInputs.netCash', { allowUndefined: true, defaultValue: 0, min: 0 });
  const sGold = parseStrictNumber(sourceInputs.goldGm, 'sourceInputs.goldGm', { allowUndefined: true, defaultValue: 0, min: 0 });
  const sSilver = parseStrictNumber(sourceInputs.silverGm, 'sourceInputs.silverGm', { allowUndefined: true, defaultValue: 0, min: 0 });
  if (!sCash.valid || !sGold.valid || !sSilver.valid) {
    return { ok: false, status: 400, message: sCash.message || sGold.message || sSilver.message };
  }

  const hawlCompleteRes = parseBooleanFlag(sourceInputs.isOneYearComplete, 'sourceInputs.isOneYearComplete', { defaultValue: false });
  const droppedRes = parseBooleanFlag(sourceInputs.droppedBelowNisab, 'sourceInputs.droppedBelowNisab', { defaultValue: false });
  const brokenRes = parseBooleanFlag(sourceInputs.isHawlBroken, 'sourceInputs.isHawlBroken', { defaultValue: false });
  if (!hawlCompleteRes.valid || !droppedRes.valid || !brokenRes.valid) {
    return { ok: false, status: 400, message: hawlCompleteRes.message || droppedRes.message || brokenRes.message };
  }

  let minWealthValue = undefined;
  if (sourceInputs.minWealthDuringHawl !== undefined && sourceInputs.minWealthDuringHawl !== null && sourceInputs.minWealthDuringHawl !== '') {
    const minRes = parseStrictNumber(sourceInputs.minWealthDuringHawl, 'sourceInputs.minWealthDuringHawl', { allowUndefined: false, min: 0 });
    if (!minRes.valid) return { ok: false, status: 400, message: minRes.message };
    minWealthValue = minRes.value;
  }

  let hasCompletedHawlByDate = true;
  if (sourceInputs.hawlStartDate !== undefined && sourceInputs.hawlStartDate !== null && String(sourceInputs.hawlStartDate).trim() !== '') {
    const startStr = String(sourceInputs.hawlStartDate).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startStr) || !moment(startStr, 'YYYY-MM-DD', true).isValid()) {
      return { ok: false, status: 400, message: 'sourceInputs.hawlStartDate must be a valid YYYY-MM-DD date.' };
    }
    const startMoment = moment(`${startStr}T00:00:00+05:30`).tz('Asia/Kolkata');
    const nowCheck = moment().tz('Asia/Kolkata');
    if (startMoment.isAfter(nowCheck, 'day')) {
      return { ok: false, status: 400, message: 'sourceInputs.hawlStartDate cannot be in the future.' };
    }
    if (nowCheck.isBefore(startMoment.clone().add(1, 'iYear'), 'day')) {
      hasCompletedHawlByDate = false;
    }
  }

  const latestRate = await PastRate.findOne().sort({ date: -1 }).lean();
  if (!latestRate) {
    if (droppedRes.value || brokenRes.value || !hawlCompleteRes.value || !hasCompletedHawlByDate) {
      if (numWealth > 0.05 || numZakat > 0.05) {
        return { ok: false, status: 400, message: "Submitted totals do not match incomplete or broken Hawl state." };
      }
      return { ok: true, verified: true };
    }
    return { ok: true, verified: false };
  }

  const goldRate = Number(latestRate.goldRatePerGram);
  const silverRate = Number(latestRate.silverRatePerGram);
  const nisab = NISAB_SILVER_WEIGHT * silverRate;
  const expectedWealth = sCash.value + (sGold.value * goldRate) + (sSilver.value * silverRate);
  if (!Number.isFinite(expectedWealth)) {
    return { ok: false, status: 400, message: "Calculated wealth exceeds supported numeric limits." };
  }
  const wealthMismatchTol = Math.max(1, expectedWealth * 0.005);

  // When Hawl is incomplete or broken, zakatAmount must be 0, while totalWealth may reflect assessed assets or 0
  if (droppedRes.value || brokenRes.value || !hawlCompleteRes.value || !hasCompletedHawlByDate || (minWealthValue !== undefined && minWealthValue < nisab)) {
    if (numZakat > 0.05 || (numWealth > 0.05 && Math.abs(numWealth - expectedWealth) > wealthMismatchTol)) {
      return { ok: false, status: 400, message: "Submitted calculation values do not match incomplete or broken Hawl state." };
    }
    return { ok: true, verified: true };
  }

  const expectedZakat = expectedWealth >= nisab ? expectedWealth * ZAKAT_RATE : 0;
  const zakatMismatchTol = Math.max(0.5, expectedZakat * 0.005);
  if (Math.abs(numWealth - expectedWealth) > wealthMismatchTol || Math.abs(numZakat - expectedZakat) > zakatMismatchTol) {
    return { ok: false, status: 400, message: "Submitted calculation values do not match verified server calculation." };
  }
  return { ok: true, verified: true };
};

const verifyMissedSourceInputs = async (sourceInputs, numWealth, numZakat) => {
  const segments = Array.isArray(sourceInputs.segments) ? sourceInputs.segments : [sourceInputs];
  if (segments.length === 0) {
    return { ok: false, status: 400, message: "sourceInputs must include at least one missed-Zakat calculation segment." };
  }

  let expectedCumulativeWealth = 0;
  let expectedTotalPendingZakat = 0;

  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    if (!seg || typeof seg !== 'object' || Array.isArray(seg)) {
      return { ok: false, status: 400, message: `Invalid segment at sourceInputs.segments[${sIdx}].` };
    }
    const dateRes = validateStrictIsoDate(seg.startDate, `sourceInputs.segments[${sIdx}].startDate`, { minYear: 2021 });
    if (!dateRes.valid) return { ok: false, status: 400, message: dateRes.message };

    const yearsSegRes = parseStrictNumber(seg.yearsCount, `sourceInputs.segments[${sIdx}].yearsCount`, {
      allowUndefined: false,
      integerOnly: true,
      min: 1,
      max: MAX_YEARS_COUNT
    });
    if (!yearsSegRes.valid) return { ok: false, status: 400, message: yearsSegRes.message };
    if (!Array.isArray(seg.wealthArray)) {
      return { ok: false, status: 400, message: `sourceInputs.segments[${sIdx}].wealthArray must be an array.` };
    }

    const startHijri = getSaveHijriParts(dateRes.value);
    const anniversaryDay = startHijri.day;
    const anniversaryMonth = startHijri.monthName;
    let cumulativeUnpaidInSegment = 0;

    for (let i = 0; i < yearsSegRes.value; i++) {
      const loopYear = startHijri.year + i + 1;
      const gregMoment = getIstHijriAnniversaryMoment(startHijri, loopYear);
      if (isIstDateInFuture(gregMoment)) break;

      const yearInputs = seg.wealthArray[i];
      if (!yearInputs || typeof yearInputs !== 'object') {
        return { ok: false, status: 400, message: `Missing wealth inputs for year ${i + 1} in segment ${sIdx + 1}.` };
      }
      const cRes = parseStrictNumber(yearInputs.cash, `wealthArray[${i}].cash`, { allowUndefined: true, defaultValue: 0, min: 0 });
      const gRes = parseStrictNumber(yearInputs.goldGm, `wealthArray[${i}].goldGm`, { allowUndefined: true, defaultValue: 0, min: 0 });
      const svRes = parseStrictNumber(yearInputs.silverGm, `wealthArray[${i}].silverGm`, { allowUndefined: true, defaultValue: 0, min: 0 });
      if (!cRes.valid || !gRes.valid || !svRes.valid) {
        return { ok: false, status: 400, message: cRes.message || gRes.message || svRes.message };
      }

      const searchString = new RegExp(`^${anniversaryDay}\\s+${anniversaryMonth}\\s+${loopYear}(\\s|$)`, 'i');
      const selectedRate = await PastRate.findOne({ hijriDate: searchString }).lean();
      if (!selectedRate) continue;

      const nisab = NISAB_SILVER_WEIGHT * selectedRate.silverRatePerGram;
      const userProvidedWealth = cRes.value + (gRes.value * selectedRate.goldRatePerGram) + (svRes.value * selectedRate.silverRatePerGram);
      expectedCumulativeWealth += userProvidedWealth;

      const effectiveWealth = userProvidedWealth - cumulativeUnpaidInSegment;
      if (effectiveWealth >= nisab) {
        const zakatForThisYear = effectiveWealth * ZAKAT_RATE;
        cumulativeUnpaidInSegment += zakatForThisYear;
        expectedTotalPendingZakat += zakatForThisYear;
      }
    }
  }

  const wealthTol = Math.max(1, expectedCumulativeWealth * 0.005);
  const zakatTol = Math.max(0.5, expectedTotalPendingZakat * 0.005);
  if (Math.abs(numWealth - expectedCumulativeWealth) > wealthTol || Math.abs(numZakat - expectedTotalPendingZakat) > zakatTol) {
    return {
      ok: false,
      status: 400,
      message: "Submitted missed-Zakat totals do not match verified server calculation."
    };
  }
  return { ok: true, verified: true };
};

const SENSITIVE_HASH_KEYS = new Set(['password', 'token', 'jwt', 'secret', 'authorization']);

/**
 * Deterministically serializes arbitrary JSON values (sorting object keys, preserving
 * array order, normalizing -0/undefined, and excluding any accidental secret keys).
 */
const serializeDeterministicValue = (value) => {
  if (value === undefined || value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (Object.is(value, -0)) return '0';
    return Number.isFinite(value) ? String(value) : 'null';
  }
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) {
    const items = value.map((item) => (
      item === undefined || typeof item === 'function' || typeof item === 'symbol'
        ? 'null'
        : serializeDeterministicValue(item)
    ));
    return `[${items.join(',')}]`;
  }
  if (typeof value === 'object') {
    const sortedKeys = Object.keys(value)
      .filter((k) => (
        !SENSITIVE_HASH_KEYS.has(k.toLowerCase()) &&
        value[k] !== undefined &&
        typeof value[k] !== 'function' &&
        typeof value[k] !== 'symbol'
      ))
      .sort();
    const entries = sortedKeys.map((k) => `${JSON.stringify(k)}:${serializeDeterministicValue(value[k])}`);
    return `{${entries.join(',')}}`;
  }
  return 'null';
};

const hashSourceInputs = (inputs) => {
  if (inputs === undefined || inputs === null) return '';
  return crypto
    .createHash('sha256')
    .update(serializeDeterministicValue(inputs))
    .digest('hex');
};

const pruneIdempotencyCache = () => {
  const now = Date.now();
  for (const [k, v] of recentIdempotencySaves.entries()) {
    if (v.expiresAt <= now) recentIdempotencySaves.delete(k);
  }
  while (recentIdempotencySaves.size >= MAX_IDEMPOTENCY_CACHE_SIZE) {
    const oldestKey = recentIdempotencySaves.keys().next().value;
    recentIdempotencySaves.delete(oldestKey);
  }
};

// Note: Nisab is the minimum amount of wealth a Muslim must have before they are obligated to pay Zakat.
const DEFAULT_NISAB_THRESHOLD = 5000; 

/**
 * Controller to calculate Current Zakat and save it to the database
 */
const calculateCurrentZakat = async (req, res) => {
  try {
    const body = req.body || {};
    // 1. Validate & parse numeric values sent from the user (frontend)
    const cashRes = parseStrictNumber(body.cash, 'cash', { allowUndefined: true, defaultValue: 0, min: 0 });
    if (!cashRes.valid) return res.status(400).json({ success: false, message: cashRes.message });

    const goldRes = parseStrictNumber(body.goldValue, 'goldValue', { allowUndefined: true, defaultValue: 0, min: 0 });
    if (!goldRes.valid) return res.status(400).json({ success: false, message: goldRes.message });

    const silverRes = parseStrictNumber(body.silverValue, 'silverValue', { allowUndefined: true, defaultValue: 0, min: 0 });
    if (!silverRes.valid) return res.status(400).json({ success: false, message: silverRes.message });

    const nisabRes = parseStrictNumber(body.nisab, 'nisab', { allowUndefined: true, defaultValue: DEFAULT_NISAB_THRESHOLD, min: 0 });
    if (!nisabRes.valid) return res.status(400).json({ success: false, message: nisabRes.message });

    const cash = cashRes.value;
    const goldValue = goldRes.value;
    const silverValue = silverRes.value;
    const nisab = nisabRes.value;

    // Date context from frontend
    const { gregorianDate, hijriDate, nextDueDateGregorian, nextDueDateHijri } = body;

    // 2. Calculate the total wealth
    const totalWealth = cash + goldValue + silverValue;

    // 3. Check if total wealth meets the minimum threshold (Nisab)
    let zakatAmount = 0;
    let isEligible = false;

    if (totalWealth >= nisab) {
      isEligible = true;
      zakatAmount = totalWealth * 0.025;
    }

    // 4. Save the record to MongoDB if the date context is provided
    let savedRecord = null;
    if (gregorianDate) {
      const recordData = {
        totalWealth,
        zakatAmount,
        gregorianDate,
        hijriDate,
        nextDueDateGregorian,
        nextDueDateHijri,
        status: isEligible ? "Calculated" : "Below Nisab"
      };

      // If user is authenticated, attach their verified userId, username, and userEmail
      if (req.userId) {
        recordData.userId = req.userId;
        let username = req.user?.name;
        let userEmail = req.user?.email;
        if (!username || !userEmail) {
          const u = await User.findById(req.userId);
          if (u) {
            username = username || u.name;
            userEmail = userEmail || u.email;
          }
        }
        if (username) recordData.username = username;
        if (userEmail) recordData.userEmail = userEmail;
      }

      const newRecord = new ZakatRecord(recordData);
      savedRecord = await newRecord.save();
    }

    // 5. Send the result back to the user
    res.status(200).json({
      success: true,
      totalWealth: totalWealth,
      isEligible: isEligible,
      zakatAmount: zakatAmount,
      savedRecord: savedRecord,
      message: isEligible ? "You are eligible to pay Zakat. Record saved." : "Your wealth is below the Nisab threshold. No Zakat is due."
    });

  } catch (error) {
    console.error("❌ MONGOOSE VALIDATION ERROR:", error.message);
    res.status(500).json({ success: false, message: error.message, details: error.errors });
  }
};

/**
 * Controller to calculate Missed (Past) Zakat
 */
const calculateMissedZakat = async (req, res) => {
  try {
    const body = req.body || {};
    const yearsRes = parseStrictNumber(body.yearsMissed, 'yearsMissed', { allowUndefined: true, defaultValue: 0, integerOnly: true, min: 0, max: MAX_YEARS_COUNT });
    if (!yearsRes.valid) return res.status(400).json({ success: false, message: yearsRes.message });

    const nisabRes = parseStrictNumber(body.nisab, 'nisab', { allowUndefined: true, defaultValue: DEFAULT_NISAB_THRESHOLD, min: 0 });
    if (!nisabRes.valid) return res.status(400).json({ success: false, message: nisabRes.message });

    const yearsMissed = yearsRes.value;
    const wealthHistory = body.wealthHistory || {};
    const nisab = nisabRes.value;

    const currentHijriYear = await getCurrentHijriYear();

    let totalAccumulatedZakat = 0;
    const yearByYearBreakdown = [];
    let isZakatPaused = false;

    for (let i = yearsMissed; i >= 1; i--) {
      const pastHijriYear = currentHijriYear - i;
      const wealthRes = parseStrictNumber(wealthHistory[i.toString()], `wealthHistory[${i}]`, { allowUndefined: true, defaultValue: 0, min: 0 });
      if (!wealthRes.valid) return res.status(400).json({ success: false, message: wealthRes.message });

      const wealthThatYear = wealthRes.value;
      let zakatForThatYear = 0;

      if (wealthThatYear < nisab) {
        isZakatPaused = true;
        zakatForThatYear = 0;
      } else {
        isZakatPaused = false;
        zakatForThatYear = wealthThatYear * 0.025;
      }

      totalAccumulatedZakat += zakatForThatYear;

      yearByYearBreakdown.push({
        yearsAgo: i,
        hijriYear: pastHijriYear,
        wealthAmount: wealthThatYear,
        wasBelowNisab: isZakatPaused,
        zakatOwed: zakatForThatYear
      });
    }

    res.status(200).json({
      success: true,
      totalAccumulatedZakat: totalAccumulatedZakat,
      breakdown: yearByYearBreakdown
    });

  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Controller to upload a receipt image using ImageKit
 */
const uploadReceipt = async (req, res) => {
  try {
    if (!req.file || !Buffer.isBuffer(req.file.buffer) || req.file.buffer.length === 0) {
      return res.status(400).json({ success: false, message: "No image file provided." });
    }

    if (req.file.buffer.length > 5 * 1024 * 1024) {
      return res.status(413).json({ success: false, message: "Receipt image exceeds the 5 MB maximum file size limit." });
    }

    const safeFileName = typeof req.file.originalname === 'string' && req.file.originalname.trim()
      ? req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120)
      : 'receipt.jpg';

    const response = await imagekit.upload({
      file: req.file.buffer,
      fileName: safeFileName,
      folder: "/zakat_receipts"
    });

    res.status(200).json({
      success: true,
      message: "Receipt uploaded successfully",
      imageUrl: response.url
    });

  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Save a new Zakat calculation record to the database
 * STRICTLY SCOPED to the authenticated req.userId.
 */
const saveZakatRecord = async (req, res) => {
  try {
    // Enforce authentication
    if (!req.userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required to save records."
      });
    }

    const { 
      totalWealth, 
      zakatAmount, 
      gregorianDate, 
      hijriDate, 
      nextDueDateGregorian, 
      nextDueDateHijri,
      type,
      status,
      yearsCount,
      underlyingWealth,
      sourceInputs,
      idempotencyKey
    } = req.body;

    const wealthRes = parseStrictNumber(totalWealth, 'totalWealth', { allowUndefined: false, min: 0 });
    const zakatRes = parseStrictNumber(zakatAmount, 'zakatAmount', { allowUndefined: false, min: 0 });

    if (!wealthRes.valid || !zakatRes.valid) {
      return res.status(400).json({
        success: false,
        message: "Invalid calculation values: totalWealth and zakatAmount must be non-negative numbers."
      });
    }

    const numWealth = wealthRes.value;
    const numZakat = zakatRes.value;
    const isMissed = typeof type === 'string' && type.toLowerCase().includes('missed');
    const recordType = type || (isMissed ? 'Missed Zakat' : 'Current Zakat');

    if (numWealth === 0 && numZakat > 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid calculation values: zakatAmount cannot be positive when totalWealth is zero."
      });
    }

    // H3: Enforce mathematical invariants for derived values
    const zakatTol = Math.max(0.05, numWealth * 0.0001);
    if (!isMissed) {
      const expectedZakatForWealth = numWealth * ZAKAT_RATE;
      const isZeroOrValidPercentage = numZakat === 0 || Math.abs(numZakat - expectedZakatForWealth) <= zakatTol;
      if (!isZeroOrValidPercentage) {
        return res.status(400).json({
          success: false,
          message: "Invalid calculation values: zakatAmount must be 0 or 2.5% of totalWealth for Current Zakat."
        });
      }
    } else if (numZakat > (numWealth * ZAKAT_RATE) + zakatTol) {
      return res.status(400).json({
        success: false,
        message: "Invalid calculation values: zakatAmount cannot exceed 2.5% of assessed wealth."
      });
    }

    // Optional H6 metadata validation
    const yearsRes = parseStrictNumber(yearsCount, 'yearsCount', { allowUndefined: true, integerOnly: true, min: 1, max: MAX_YEARS_COUNT });
    if (!yearsRes.valid) {
      return res.status(400).json({ success: false, message: yearsRes.message });
    }
    const underlyingRes = parseStrictNumber(underlyingWealth, 'underlyingWealth', { allowUndefined: true, min: 0 });
    if (!underlyingRes.valid) {
      return res.status(400).json({ success: false, message: underlyingRes.message });
    }
    if (isMissed && underlyingWealth !== undefined && underlyingRes.value > numWealth + Math.max(0.05, numWealth * 0.0001)) {
      return res.status(400).json({
        success: false,
        message: "Invalid calculation values: underlyingWealth cannot exceed cumulative totalWealth."
      });
    }

    // Validate optional idempotencyKey type
    let normalizedKey = '';
    if (idempotencyKey !== undefined && idempotencyKey !== null) {
      if (typeof idempotencyKey !== 'string' || idempotencyKey.trim().length > 128) {
        return res.status(400).json({
          success: false,
          message: "idempotencyKey must be a string of at most 128 characters."
        });
      }
      normalizedKey = idempotencyKey.trim();
    }

    // H3: Reject non-object sourceInputs and independently verify whenever sourceInputs are supplied
    if (sourceInputs !== undefined && sourceInputs !== null && (typeof sourceInputs !== 'object' || Array.isArray(sourceInputs))) {
      return res.status(400).json({
        success: false,
        message: "sourceInputs must be a valid object when provided."
      });
    }

    let serverVerified = false;
    if (sourceInputs && typeof sourceInputs === 'object') {
      const verifyResult = isMissed
        ? await verifyMissedSourceInputs(sourceInputs, numWealth, numZakat)
        : await verifyCurrentSourceInputs(sourceInputs, numWealth, numZakat);
      if (!verifyResult.ok) {
        return res.status(verifyResult.status || 400).json({
          success: false,
          message: verifyResult.message
        });
      }
      serverVerified = Boolean(verifyResult.verified);
    }

    // Obtain verified user identity snapshot strictly from server authentication state
    let username = req.user?.name;
    let userEmail = req.user?.email;
    if (!username || !userEmail) {
      const u = await User.findById(req.userId);
      if (u) {
        username = username || u.name;
        userEmail = userEmail || u.email;
      }
    }

    // H5: Prevent duplicate saves safely for both keyed retries and unkeyed double-clicks
    const sourceInputsDigest = hashSourceInputs(sourceInputs);
    const payloadHash = [
      isMissed ? 'past' : 'current',
      recordType,
      numWealth,
      numZakat,
      gregorianDate || '',
      hijriDate || '',
      yearsRes.value ?? '',
      underlyingRes.value ?? '',
      sourceInputsDigest
    ].join('::');

    const dedupKey = normalizedKey
      ? `${String(req.userId)}::key::${normalizedKey}`
      : `${String(req.userId)}::${payloadHash}`;

    if (normalizedKey) {
      const cached = recentIdempotencySaves.get(dedupKey);
      if (cached && cached.expiresAt > Date.now()) {
        if (cached.payloadHash !== payloadHash) {
          return res.status(409).json({
            success: false,
            message: "Idempotency key already used with a different calculation payload."
          });
        }
        return res.status(200).json({
          success: true,
          duplicate: true,
          serverVerified: cached.serverVerified,
          message: "Duplicate save prevented; returning existing record.",
          data: cached.record
        });
      }
    }

    if (inFlightSaves.has(dedupKey)) {
      const existingFlight = inFlightSaves.get(dedupKey);
      if (existingFlight.payloadHash !== payloadHash) {
        return res.status(409).json({
          success: false,
          message: "Idempotency key already in flight with a different calculation payload."
        });
      }
      const inFlightResult = await existingFlight.promise;
      return res.status(200).json({
        success: true,
        duplicate: true,
        serverVerified: inFlightResult.serverVerified,
        message: "Duplicate save prevented; returning existing record.",
        data: inFlightResult.record
      });
    }

    const executeSave = async () => {
      const windowStart = new Date(Date.now() - DUPLICATE_SAVE_WINDOW_MS);

      if (isMissed) {
        // Only apply the 5-second identical-value DB fallback for unkeyed requests
        // so intentional separate saves with distinct idempotencyKeys are never blocked.
        if (!normalizedKey) {
          const pastDedupQuery = {
            userId: req.userId,
            type: recordType,
            totalWealth: numWealth,
            zakatAmount: numZakat,
            createdAt: { $gte: windowStart }
          };
          if (yearsCount !== undefined) pastDedupQuery.yearsCount = yearsRes.value;
          if (underlyingWealth !== undefined) pastDedupQuery.underlyingWealth = underlyingRes.value;

          const recentPast = await PastZakatRecord.findOne(pastDedupQuery).sort({ createdAt: -1 });
          if (recentPast) {
            return { record: recentPast, duplicate: true, serverVerified };
          }
        }

        const pastRecord = new PastZakatRecord({
          userId: req.userId,
          username: username || undefined,
          userEmail: userEmail || undefined,
          totalWealth: numWealth,
          zakatAmount: numZakat,
          yearsCount: yearsCount !== undefined ? yearsRes.value : undefined,
          underlyingWealth: underlyingWealth !== undefined ? underlyingRes.value : undefined,
          type: recordType
        });
        return { record: await pastRecord.save(), duplicate: false, serverVerified };
      }

      if (!normalizedKey) {
        const currentDedupQuery = {
          userId: req.userId,
          type: recordType,
          totalWealth: numWealth,
          zakatAmount: numZakat,
          createdAt: { $gte: windowStart }
        };
        if (gregorianDate !== undefined) currentDedupQuery.gregorianDate = gregorianDate;
        if (hijriDate !== undefined) currentDedupQuery.hijriDate = hijriDate;

        const recentCurrent = await ZakatRecord.findOne(currentDedupQuery).sort({ createdAt: -1 });
        if (recentCurrent) {
          return { record: recentCurrent, duplicate: true, serverVerified };
        }
      }

      const newRecord = new ZakatRecord({
        userId: req.userId,
        username: username || undefined,
        userEmail: userEmail || undefined,
        totalWealth: numWealth,
        zakatAmount: numZakat,
        gregorianDate,
        hijriDate,
        nextDueDateGregorian,
        nextDueDateHijri,
        status: typeof status === 'string' && status.trim() ? status.trim().slice(0, 60) : undefined,
        type: recordType
      });
      return { record: await newRecord.save(), duplicate: false, serverVerified };
    };

    const savePromise = executeSave();
    inFlightSaves.set(dedupKey, { payloadHash, promise: savePromise });
    let result;
    try {
      result = await savePromise;
      if (normalizedKey) {
        pruneIdempotencyCache();
        recentIdempotencySaves.set(dedupKey, {
          payloadHash,
          record: result.record,
          serverVerified: result.serverVerified,
          expiresAt: Date.now() + IDEMPOTENCY_CACHE_TTL_MS
        });
      }
    } finally {
      inFlightSaves.delete(dedupKey);
    }

    res.status(result.duplicate ? 200 : 201).json({
      success: true,
      ...(result.duplicate ? { duplicate: true } : {}),
      serverVerified: result.serverVerified,
      message: result.duplicate
        ? "Duplicate save prevented; returning existing record."
        : "Zakat calculation saved permanently to your account.",
      data: result.record
    });
  } catch (error) {
    console.error("❌ MONGOOSE VALIDATION ERROR:", error.message);
    res.status(500).json({ success: false, message: error.message, details: error.errors });
  }
};

/**
 * Fetch Zakat calculation history from the database
 * STRICTLY SCOPED to the authenticated req.userId.
 * Never returns records belonging to other users.
 */
const getZakatHistory = async (req, res) => {
  try {
    if (!req.userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required to view calculation history."
      });
    }

    // Scoped strictly to authenticated user's ID
    const currentHistory = await ZakatRecord.find({ userId: req.userId }).lean();
    const pastHistory = await PastZakatRecord.find({ userId: req.userId }).lean();
    
    // Combine both arrays and sort by createdAt descending
    const combinedHistory = [...currentHistory, ...pastHistory].sort((a, b) => {
      return new Date(b.createdAt) - new Date(a.createdAt);
    });

    res.status(200).json({
      success: true,
      data: combinedHistory
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Delete a Zakat calculation record from the database by ID
 * STRICTLY SCOPED to the authenticated req.userId.
 * Users cannot delete another user's records.
 */
const deleteZakatRecord = async (req, res) => {
  try {
    if (!req.userId) {
      return res.status(401).json({
        success: false,
        message: "Authentication required to delete records."
      });
    }

    const { id } = req.params;

    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid record ID format."
      });
    }
    
    // Find and delete only if the record belongs to the authenticated user
    let deletedRecord = await ZakatRecord.findOneAndDelete({ _id: id, userId: req.userId });
    
    if (!deletedRecord) {
      deletedRecord = await PastZakatRecord.findOneAndDelete({ _id: id, userId: req.userId });
    }

    if (!deletedRecord) {
      return res.status(404).json({
        success: false,
        message: "Record not found or you do not have permission to delete it."
      });
    }

    res.status(200).json({
      success: true,
      message: "Record successfully deleted.",
      deletedId: id
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Controller to calculate Past Zakat from an array of historical data
 */
const calculatePastZakatArray = async (req, res) => {
  try {
    const historicalData = req.body.years || req.body.historicalData;
    
    if (!historicalData || !Array.isArray(historicalData)) {
      return res.status(400).json({ 
        success: false, 
        message: "Invalid data format. Expected an array of historical data."
      });
    }
    if (historicalData.length > MAX_YEARS_COUNT) {
      return res.status(400).json({
        success: false,
        message: `Historical data cannot exceed ${MAX_YEARS_COUNT} years.`
      });
    }

    let grandTotalZakat = 0;
    let grandTotalWealth = 0;
    const timelineResults = [];

    for (let i = 0; i < historicalData.length; i++) {
      const yearData = historicalData[i];
      if (!yearData || typeof yearData !== 'object') {
        return res.status(400).json({ success: false, message: `Invalid year entry at index ${i}.` });
      }
      const { yearLabel, hijriYear, gregorianApprox, gregorianDate, totalWealth, droppedBelowNisab } = yearData;

      const droppedRes = parseBooleanFlag(droppedBelowNisab, `years[${i}].droppedBelowNisab`, { defaultValue: false });
      if (!droppedRes.valid) {
        return res.status(400).json({ success: false, message: droppedRes.message });
      }

      const wealthRes = parseStrictNumber(totalWealth, `years[${i}].totalWealth`, { allowUndefined: true, defaultValue: 0, min: 0 });
      if (!wealthRes.valid) {
        return res.status(400).json({ success: false, message: wealthRes.message });
      }
      const parsedWealth = wealthRes.value;

      let zakatAmount = 0;
      let status = "";

      if (droppedRes.value) {
        zakatAmount = 0;
        status = "Skipped - Balance dropped below Nisab";
      } else {
        zakatAmount = parsedWealth * 0.025;
        status = "Calculated";
      }

      grandTotalZakat += zakatAmount;
      grandTotalWealth += parsedWealth;

      timelineResults.push({
        yearLabel,
        hijriYear: String(hijriYear),
        gregorianDate: gregorianDate || gregorianApprox || 'Unknown',
        totalWealth: parsedWealth,
        droppedBelowNisab: droppedRes.value,
        zakatAmount,
        status
      });
    }

    // Save summary record scoped to req.userId if user is logged in
    let summaryRecord = null;
    if (req.userId) {
      let username = req.user?.name;
      let userEmail = req.user?.email;
      if (!username || !userEmail) {
        const u = await User.findById(req.userId);
        if (u) {
          username = username || u.name;
          userEmail = userEmail || u.email;
        }
      }

      summaryRecord = new PastZakatRecord({
        userId: req.userId,
        username: username || undefined,
        userEmail: userEmail || undefined,
        type: 'Missed Zakat',
        totalWealth: grandTotalWealth,
        zakatAmount: grandTotalZakat
      });
      await summaryRecord.save();
    }

    res.status(200).json({
      success: true,
      grandTotalZakat: grandTotalZakat,
      timelineResults: timelineResults,
      savedRecord: summaryRecord
    });

  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Standalone Test Route to verify MongoDB connection and Schema
 */
const testDbConnection = async (req, res) => {
  try {
    const count = await ZakatRecord.countDocuments();
    res.status(200).json({
      success: true,
      message: "Database connection verified.",
      recordCount: count
    });
  } catch (error) {
    res.status(500).json({ success: false, message: "Database test failed.", error: error.message });
  }
};

module.exports = {
  calculateCurrentZakat,
  calculateMissedZakat,
  calculatePastZakatArray,
  uploadReceipt,
  saveZakatRecord,
  getZakatHistory,
  deleteZakatRecord,
  testDbConnection
};
