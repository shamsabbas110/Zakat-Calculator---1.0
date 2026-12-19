/**
 * Shared wealth & Zakat aggregation for Dashboard and Profile.
 *
 * Why this exists (H6):
 * - A saved record in ZakatRecord or PastZakatRecord represents a calculation event,
 *   not a separate pool of underlying wealth.
 * - Multi-year Missed Zakat (Bulk) records store cumulative wealth summed across N years
 *   in `totalWealth` (to match multi-year `zakatAmount`), plus optional `underlyingWealth`
 *   (the latest valid year's single-year wealth) and `yearsCount`.
 * - Summing `record.totalWealth` across all history records counts the same underlying
 *   wealth repeatedly across recalculations and across missed years.
 */

export function isMissedZakatRecord(record) {
  return Boolean(record?.type && String(record.type).toLowerCase().includes('missed'));
}

export function getRecordUnderlyingWealth(record) {
  if (!record) return 0;

  if (
    record.underlyingWealth !== undefined &&
    record.underlyingWealth !== null &&
    Number.isFinite(Number(record.underlyingWealth)) &&
    Number(record.underlyingWealth) >= 0
  ) {
    return Number(record.underlyingWealth);
  }

  const totalWealth = Math.max(0, Number(record.totalWealth) || 0);
  const yearsCount = Number(record.yearsCount);
  if (isMissedZakatRecord(record) && Number.isFinite(yearsCount) && yearsCount > 0) {
    return totalWealth / yearsCount;
  }

  return totalWealth;
}

export function computeHistoryTotals(history) {
  if (!Array.isArray(history) || history.length === 0) {
    return {
      totalZakat: 0,
      totalWealth: 0,
      currentCount: 0,
      missedCount: 0
    };
  }

  const sorted = [...history].sort((a, b) => {
    const tA = a?.createdAt ? new Date(a.createdAt).getTime() : 0;
    const tB = b?.createdAt ? new Date(b.createdAt).getTime() : 0;
    return (Number.isFinite(tB) ? tB : 0) - (Number.isFinite(tA) ? tA : 0);
  });

  const totalZakat = sorted.reduce(
    (sum, r) => sum + Math.max(0, Number(r?.zakatAmount) || 0),
    0
  );

  const currentRecords = sorted.filter((r) => !isMissedZakatRecord(r));
  const missedRecords = sorted.filter((r) => isMissedZakatRecord(r));

  // Use the latest Current Zakat assessment as current unique underlying wealth when present;
  // otherwise use the latest Missed Zakat record's single-year underlying wealth.
  // Do not skip a newer zero-wealth record to resurrect superseded older wealth.
  let totalWealth = 0;
  if (currentRecords.length > 0) {
    totalWealth = getRecordUnderlyingWealth(currentRecords[0]);
  } else if (missedRecords.length > 0) {
    totalWealth = getRecordUnderlyingWealth(missedRecords[0]);
  }

  return {
    totalZakat,
    totalWealth,
    currentCount: currentRecords.length,
    missedCount: missedRecords.length
  };
}

/**
 * Format date-only strings ("YYYY-MM-DD" or ISO timestamps at midnight) without
 * suffering UTC-to-local timezone day shifts across client browsers.
 */
export function formatDateOnlyDisplay(rawDate) {
  if (!rawDate || typeof rawDate !== 'string') return '';
  const trimmed = rawDate.trim();
  const isoDateMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T)/);
  if (isoDateMatch) {
    const [, y, m, d] = isoDateMatch;
    // If explicit IST/Z timestamp near midnight is passed, parse date part cleanly
    if (trimmed.length === 10 || trimmed.endsWith('T00:00:00.000Z')) {
      return `${d}-${m}-${y}`;
    }
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      const dd = String(parsed.getDate()).padStart(2, '0');
      const mm = String(parsed.getMonth() + 1).padStart(2, '0');
      return `${dd}-${mm}-${parsed.getFullYear()}`;
    }
    return `${d}-${m}-${y}`;
  }
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    const dd = String(parsed.getDate()).padStart(2, '0');
    const mm = String(parsed.getMonth() + 1).padStart(2, '0');
    return `${dd}-${mm}-${parsed.getFullYear()}`;
  }
  return trimmed;
}

/**
 * Parse a YYYY-MM-DD date-only string at local midday (12:00) so timezone offsets
 * between UTC-12 and UTC+14 never shift the calendar day backward/forward.
 */
export function parseDateOnlyToLocalNoon(rawDate) {
  if (!rawDate || typeof rawDate !== 'string') return null;
  const match = rawDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]) - 1;
    const day = Number(match[3]);
    const dt = new Date(year, month, day, 12, 0, 0, 0);
    if (dt.getFullYear() === year && dt.getMonth() === month && dt.getDate() === day) {
      return dt;
    }
    return null;
  }
  const fallback = new Date(rawDate);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

/**
 * Return today's date as YYYY-MM-DD in the user's local calendar (not UTC date,
 * which shifts backward by 1 day before 05:30 IST).
 */
export function toLocalIsoDateString(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Return calendar date parts in Asia/Kolkata regardless of the browser's local timezone.
 */
export function getIstDateParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const year = Number(parts.find((p) => p.type === 'year')?.value);
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  return { year, month, day, isoDate: `${year}-${month}-${day}` };
}

/**
 * Return today's date as YYYY-MM-DD in Asia/Kolkata.
 */
export function getIstIsoDateString(date = new Date()) {
  return getIstDateParts(date).isoDate;
}

/**
 * Compute dynamic calendar-year count from 2021 onwards in Asia/Kolkata.
 */
export function getIstMaxSupportedYears(date = new Date(), { baseMinYear = 2021, maxYears = 25 } = {}) {
  const { year } = getIstDateParts(date);
  return Math.min(maxYears, Math.max(1, year - baseMinYear + 1));
}

/**
 * Derive Last Calculated display string from actual persisted history records.
 * Never substitutes today's date when no records exist (M9).
 */
export function getLastCalculatedDisplay(history) {
  if (!Array.isArray(history) || history.length === 0) {
    return 'Not calculated yet';
  }
  const sorted = [...history].sort((a, b) => {
    const tA = a?.createdAt ? new Date(a.createdAt).getTime() : 0;
    const tB = b?.createdAt ? new Date(b.createdAt).getTime() : 0;
    return (Number.isFinite(tB) ? tB : 0) - (Number.isFinite(tA) ? tA : 0);
  });
  const latest = sorted[0];
  if (!latest || !latest.createdAt) {
    return 'Not calculated yet';
  }
  const d = new Date(latest.createdAt);
  if (Number.isNaN(d.getTime())) {
    return 'Not calculated yet';
  }
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  const time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
  return `${day}-${month}-${year} • ${time}`;
}

/**
 * Format INR currency values consistently using Indian digit grouping (en-IN)
 * and controlled decimal precision (L1). Does not alter stored values.
 */
export function formatINR(value, { decimals = 2, prefix = '₹' } = {}) {
  const num = Number(value);
  if (!Number.isFinite(num)) return `${prefix}0.00`;
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  }).format(num);
  return `${prefix}${formatted}`;
}

/**
 * Format a single Missed Zakat breakdown year safely so missing historical rates
 * display "N/A" instead of misleadingly rendering ₹0.00.
 */
export function formatMissedYearDisplay(year) {
  if (year?.rateMissing) {
    return {
      isRateMissing: true,
      wealthText: 'N/A',
      nisabText: 'N/A',
      detailsText: 'Wealth: N/A • Nisab: N/A (Rate Data Missing)',
      zakatText: 'N/A'
    };
  }

  const wealthText = formatINR(year?.userWealth ?? 0, { decimals: 2 });
  const nisabText = formatINR(year?.nisab ?? 0, { decimals: 2 });
  const zakatText = formatINR(year?.zakatAmount ?? 0, { decimals: 2 });

  return {
    isRateMissing: false,
    wealthText,
    nisabText,
    detailsText: `Wealth: ${wealthText} • Nisab: ${nisabText}`,
    zakatText
  };
}
