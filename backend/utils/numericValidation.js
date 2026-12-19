/**
 * numericValidation.js
 * Strict numeric parsing and validation helper for calculation boundaries.
 * Prevents JavaScript string concatenation (e.g., "100" + "200" -> "100200")
 * and rejects empty, non-numeric, NaN, Infinity, or out-of-bounds values.
 */

const moment = require('moment-hijri');
require('moment-timezone');

moment.locale('en');

const STRICT_DECIMAL_REGEX = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;
const DEFAULT_MAX_FINANCIAL_VALUE = 1e12; // Prevents arithmetic overflow & JSON Infinity->null serialization
const MAX_YEARS_COUNT = 25; // Bounded reasonably beyond 2021-present historical range

/**
 * Parses and validates a numeric input (number or numeric string).
 * @param {*} rawValue - Input value from request
 * @param {string} fieldName - Field label for clear 400 error responses
 * @param {Object} [options]
 * @param {boolean} [options.allowUndefined=true] - If true, undefined resolves to defaultValue
 * @param {number} [options.defaultValue=0] - Fallback when rawValue is undefined and allowUndefined=true
 * @param {number|null} [options.min=0] - Minimum allowed numeric value (null disables min check)
 * @param {number|null} [options.max=1e12] - Maximum allowed numeric value (null disables max check)
 * @param {boolean} [options.integerOnly=false] - Require whole integer
 * @returns {{ valid: true, value: number } | { valid: false, message: string }}
 */
const parseStrictNumber = (rawValue, fieldName, options = {}) => {
  const {
    allowUndefined = true,
    defaultValue = 0,
    min = 0,
    max = DEFAULT_MAX_FINANCIAL_VALUE,
    integerOnly = false
  } = options;

  if (rawValue === undefined) {
    if (allowUndefined) {
      return { valid: true, value: defaultValue };
    }
    return { valid: false, message: `${fieldName} is required.` };
  }

  if (rawValue === null || typeof rawValue === 'boolean' || typeof rawValue === 'object') {
    return { valid: false, message: `Invalid ${fieldName}: must be a valid number.` };
  }

  let num;
  if (typeof rawValue === 'number') {
    num = rawValue;
  } else if (typeof rawValue === 'string') {
    const trimmed = rawValue.trim();
    if (!trimmed) {
      return { valid: false, message: `Invalid ${fieldName}: empty value is not allowed.` };
    }
    if (!STRICT_DECIMAL_REGEX.test(trimmed)) {
      return { valid: false, message: `Invalid ${fieldName}: must be a valid numeric value.` };
    }
    num = Number(trimmed);
  } else {
    return { valid: false, message: `Invalid ${fieldName}: unsupported type.` };
  }

  if (!Number.isFinite(num)) {
    return { valid: false, message: `Invalid ${fieldName}: must be a finite number.` };
  }

  if (integerOnly && !Number.isInteger(num)) {
    return { valid: false, message: `Invalid ${fieldName}: must be an integer.` };
  }

  if (min !== null && num < min) {
    return {
      valid: false,
      message: min === 0
        ? `Invalid ${fieldName}: value cannot be negative.`
        : `Invalid ${fieldName}: must be at least ${min}.`
    };
  }

  if (max !== null && num > max) {
    return { valid: false, message: `Invalid ${fieldName}: exceeds maximum allowed value.` };
  }

  return { valid: true, value: num };
};

/**
 * Strictly parses boolean-like values without JavaScript string-truthiness pitfalls
 * (e.g., "false" and "0" resolve to boolean false, invalid strings fail validation).
 */
const parseBooleanFlag = (rawValue, fieldName, { defaultValue = false } = {}) => {
  if (rawValue === undefined || rawValue === null) {
    return { valid: true, value: defaultValue };
  }
  if (typeof rawValue === 'boolean') {
    return { valid: true, value: rawValue };
  }
  if (typeof rawValue === 'number') {
    if (rawValue === 1) return { valid: true, value: true };
    if (rawValue === 0) return { valid: true, value: false };
    return { valid: false, message: `${fieldName} must be a valid boolean.` };
  }
  if (typeof rawValue === 'string') {
    const normalized = rawValue.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return { valid: true, value: true };
    if (normalized === 'false' || normalized === '0' || normalized === '') return { valid: true, value: false };
  }
  return { valid: false, message: `${fieldName} must be a valid boolean.` };
};

/**
 * Strictly validates date-only YYYY-MM-DD strings without silent JS Date rollover
 * or host-timezone date shifts.
 */
const validateStrictIsoDate = (rawDate, fieldName = 'startDate', { minYear = 2021, maxYear = 2100 } = {}) => {
  if (typeof rawDate !== 'string' || !rawDate.trim()) {
    return { valid: false, message: `${fieldName} is required in YYYY-MM-DD format.` };
  }
  const trimmed = rawDate.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return { valid: false, message: `${fieldName} must be a valid date in YYYY-MM-DD format.` };
  }
  const strict = moment(trimmed, 'YYYY-MM-DD', true);
  if (!strict.isValid()) {
    return { valid: false, message: `${fieldName} is not a valid calendar date.` };
  }
  const parsedIST = moment(`${trimmed}T12:00:00+05:30`).tz('Asia/Kolkata');
  const year = parsedIST.year();
  if (minYear !== null && year < minYear) {
    return {
      valid: false,
      message: minYear === 2021
        ? 'Historical rates are only supported from 2021 onwards. Dates before 2021 cannot be processed.'
        : `${fieldName} year must be at least ${minYear}.`
    };
  }
  if (maxYear !== null && year > maxYear) {
    return { valid: false, message: `${fieldName} year cannot exceed ${maxYear}.` };
  }
  return { valid: true, value: trimmed, momentDate: parsedIST };
};

/**
 * Computes the supported historical date range and calendar-year count in Asia/Kolkata.
 * Expands automatically every 1 January in IST (`currentIstYear - 2021 + 1`), bounded by
 * `MAX_YEARS_COUNT`, while clamping `maxSupportedDate` to the latest available PastRate date.
 */
const computeSupportedHistoricalRange = ({
  minRateDate = null,
  latestRateDate = null,
  now = Date.now(),
  baseMinYear = 2021,
  maxYearsLimit = MAX_YEARS_COUNT
} = {}) => {
  const nowIst = moment(now).tz('Asia/Kolkata');
  const todayIstStr = nowIst.format('YYYY-MM-DD');

  const minSupportedDate = minRateDate
    ? moment.utc(minRateDate).format('YYYY-MM-DD')
    : `${baseMinYear}-01-01`;

  const latestRateDateStr = latestRateDate
    ? moment.utc(latestRateDate).format('YYYY-MM-DD')
    : todayIstStr;

  const maxSupportedDate = latestRateDateStr <= todayIstStr ? latestRateDateStr : todayIstStr;
  const currentIstYear = nowIst.year();
  const maxSupportedYears = Math.min(
    maxYearsLimit,
    Math.max(1, currentIstYear - baseMinYear + 1)
  );

  return {
    minSupportedDate,
    maxSupportedDate,
    maxSupportedYears,
    currentIstYear,
    todayIstStr
  };
};

/**
 * Resolves a Hijri anniversary moment anchored in Asia/Kolkata at start of IST day.
 */
const getIstHijriAnniversaryMoment = (startHijri, loopYear) => {
  const m = moment().tz('Asia/Kolkata').iYear(loopYear).iMonth(startHijri.monthNum).iDate(1);
  m.iDate(startHijri.day).startOf('day');
  return m;
};

/**
 * Checks whether an IST Hijri anniversary date is strictly in the future relative to today in IST.
 */
const isIstDateInFuture = (anniversaryMoment, now = Date.now()) => {
  const nowIst = moment(now).tz('Asia/Kolkata');
  return anniversaryMoment.isAfter(nowIst, 'day');
};

module.exports = {
  parseStrictNumber,
  parseBooleanFlag,
  validateStrictIsoDate,
  computeSupportedHistoricalRange,
  getIstHijriAnniversaryMoment,
  isIstDateInFuture,
  DEFAULT_MAX_FINANCIAL_VALUE,
  MAX_YEARS_COUNT
};
