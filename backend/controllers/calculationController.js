const PastRate = require('../models/PastRate');
const mongoose = require('mongoose');
const moment = require('moment-hijri');
require('moment-timezone'); // Extends the moment object above
const {
    parseStrictNumber,
    parseBooleanFlag,
    validateStrictIsoDate,
    getIstHijriAnniversaryMoment,
    isIstDateInFuture,
    MAX_YEARS_COUNT
} = require('../utils/numericValidation');

// Force English locale to prevent Arabic numerals in dates
moment.locale('en');

/**
 * Standard Zakat Formula Constants
 */
const NISAB_SILVER_WEIGHT = 612.36; // grams
const ZAKAT_RATE = 0.025; // 2.5%

/**
 * Helper to get Hijri Parts (locked to IST with -1 day adjustment for local moon sighting).
 * Date-only YYYY-MM-DD strings are anchored at IST noon to prevent host-timezone day shifts.
 */
const getHijriParts = (date) => {
    let baseMoment;
    if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
        const trimmed = date.trim();
        if (!moment(trimmed, 'YYYY-MM-DD', true).isValid()) {
            throw new Error('Invalid date supplied for Hijri conversion.');
        }
        baseMoment = moment(`${trimmed}T12:00:00+05:30`).tz('Asia/Kolkata');
    } else {
        baseMoment = moment(date).tz('Asia/Kolkata');
    }
    const m = baseMoment.subtract(1, 'days');
    if (!m.isValid()) {
        throw new Error('Invalid date supplied for Hijri conversion.');
    }
    const day = m.iDate();
    const monthIndex = m.iMonth();
    const year = m.iYear();
    const hijriMonths = ["Muharram", "Safar", "Rabi' al-awwal", "Rabi' al-thani", "Jumada al-ula", "Jumada al-akhira", "Rajab", "Sha'ban", "Ramadan", "Shawwal", "Dhu al-Qi'dah", "Dhu al-Hijjah"];
    return { day, monthNum: monthIndex, monthName: hijriMonths[monthIndex], year };
};

const calculateCurrentZakat = async (req, res) => {
    try {
        const {
            isOneYearComplete,
            droppedBelowNisab,
            isHawlBroken,
            minWealthDuringHawl,
            hawlStartDate,
            netCash,
            goldGm,
            silverGm
        } = req.body || {};

        const cashRes = parseStrictNumber(netCash, 'netCash', { allowUndefined: true, defaultValue: 0, min: 0 });
        if (!cashRes.valid) return res.status(400).json({ success: false, message: cashRes.message });

        const goldRes = parseStrictNumber(goldGm, 'goldGm', { allowUndefined: true, defaultValue: 0, min: 0 });
        if (!goldRes.valid) return res.status(400).json({ success: false, message: goldRes.message });

        const silverRes = parseStrictNumber(silverGm, 'silverGm', { allowUndefined: true, defaultValue: 0, min: 0 });
        if (!silverRes.valid) return res.status(400).json({ success: false, message: silverRes.message });

        const hawlCompleteRes = parseBooleanFlag(isOneYearComplete, 'isOneYearComplete', { defaultValue: false });
        if (!hawlCompleteRes.valid) return res.status(400).json({ success: false, message: hawlCompleteRes.message });

        const droppedRes = parseBooleanFlag(droppedBelowNisab, 'droppedBelowNisab', { defaultValue: false });
        if (!droppedRes.valid) return res.status(400).json({ success: false, message: droppedRes.message });

        const brokenRes = parseBooleanFlag(isHawlBroken, 'isHawlBroken', { defaultValue: false });
        if (!brokenRes.valid) return res.status(400).json({ success: false, message: brokenRes.message });

        let minWealthValue = undefined;
        if (minWealthDuringHawl !== undefined && minWealthDuringHawl !== null && minWealthDuringHawl !== '') {
            const minWealthRes = parseStrictNumber(minWealthDuringHawl, 'minWealthDuringHawl', { allowUndefined: false, min: 0 });
            if (!minWealthRes.valid) return res.status(400).json({ success: false, message: minWealthRes.message });
            minWealthValue = minWealthRes.value;
        }

        let hasCompletedHawlByDate = true;
        if (hawlStartDate !== undefined && hawlStartDate !== null && String(hawlStartDate).trim() !== '') {
            const startStr = String(hawlStartDate).trim();
            if (!/^\d{4}-\d{2}-\d{2}$/.test(startStr)) {
                return res.status(400).json({ success: false, message: 'hawlStartDate must be in YYYY-MM-DD format.' });
            }
            const strictHawl = moment(startStr, 'YYYY-MM-DD', true);
            if (!strictHawl.isValid()) {
                return res.status(400).json({ success: false, message: 'hawlStartDate is not a valid calendar date.' });
            }
            const startMoment = moment(`${startStr}T00:00:00+05:30`).tz('Asia/Kolkata');
            const nowCheck = moment().tz('Asia/Kolkata');
            if (startMoment.isAfter(nowCheck, 'day')) {
                return res.status(400).json({ success: false, message: 'hawlStartDate cannot be in the future.' });
            }
            const oneHijriYearAfterStart = startMoment.clone().add(1, 'iYear');
            if (nowCheck.isBefore(oneHijriYearAfterStart, 'day')) {
                hasCompletedHawlByDate = false;
            }
        }

        const latestRate = await PastRate.findOne().sort({ date: -1 });
        if (!latestRate) {
            if (droppedRes.value || brokenRes.value) {
                return res.status(200).json({
                    success: true,
                    zakatAmount: 0,
                    totalWealth: 0,
                    nisab: 0,
                    isEligible: false,
                    meetsNisab: false,
                    cycleBroken: true,
                    hawlStatus: 'broken',
                    message: 'Hawl cycle was broken because wealth fell below Nisab during the lunar year.'
                });
            }
            if (!hawlCompleteRes.value || !hasCompletedHawlByDate) {
                return res.status(200).json({
                    success: true,
                    zakatAmount: 0,
                    totalWealth: 0,
                    nisab: 0,
                    isEligible: false,
                    meetsNisab: false,
                    cycleBroken: false,
                    hawlStatus: 'incomplete'
                });
            }
            return res.status(200).json({ success: false, message: "Market rates unavailable." });
        }

        const goldRate = Number(latestRate.goldRatePerGram);
        const silverRate = Number(latestRate.silverRatePerGram);
        const nisab = NISAB_SILVER_WEIGHT * silverRate;
        const totalWealth = cashRes.value + (goldRes.value * goldRate) + (silverRes.value * silverRate);
        if (!Number.isFinite(totalWealth) || !Number.isFinite(nisab)) {
            return res.status(400).json({ success: false, message: "Calculated financial totals exceed supported numeric limits." });
        }
        const meetsNisab = totalWealth >= nisab;

        // Current IST date and adjusted Hijri display (-1 day IST local moon sighting)
        const nowIST = moment().tz('Asia/Kolkata');
        const currentGregorian = nowIST.format('YYYY-MM-DD');
        const { day: cDay, monthName: cMonth, year: cYear } = getHijriParts(nowIST.toDate());
        const currentHijriDate = `${cDay} ${cMonth} ${cYear} AH`;

        if (droppedRes.value || brokenRes.value || (minWealthValue !== undefined && minWealthValue < nisab)) {
            return res.status(200).json({
                success: true,
                totalWealth,
                nisab,
                goldRate,
                silverRate,
                zakatAmount: 0,
                isEligible: false,
                meetsNisab,
                cycleBroken: true,
                hawlStatus: 'broken',
                date: currentGregorian,
                hijriDate: currentHijriDate,
                message: 'Hawl cycle was broken because wealth dropped below Nisab during the lunar year.'
            });
        }

        if (!hawlCompleteRes.value || !hasCompletedHawlByDate) {
            return res.status(200).json({
                success: true,
                totalWealth,
                nisab,
                goldRate,
                silverRate,
                zakatAmount: 0,
                isEligible: false,
                meetsNisab,
                cycleBroken: false,
                hawlStatus: 'incomplete',
                date: currentGregorian,
                hijriDate: currentHijriDate
            });
        }

        let zakatAmount = 0;
        let isEligible = false;
        if (meetsNisab) { isEligible = true; zakatAmount = totalWealth * ZAKAT_RATE; }

        // Next Due Date Calculation: 1 Hijri year after the current -1 day adjusted IST date
        const adjustedCurrentHijri = moment(nowIST.toDate()).tz('Asia/Kolkata').subtract(1, 'days');
        const nextDueDateGregorian = adjustedCurrentHijri.clone().add(1, 'iYear').add(1, 'days').format('YYYY-MM-DD');
        const { day: nDay, monthName: nMonth, year: nYear } = getHijriParts(nextDueDateGregorian);
        const nextDueDateHijri = `${nDay} ${nMonth} ${nYear} AH`;

        return res.status(200).json({ 
            success: true, 
            totalWealth, 
            nisab, 
            goldRate, 
            silverRate, 
            zakatAmount, 
            isEligible, 
            meetsNisab,
            cycleBroken: false,
            hawlStatus: isEligible ? 'complete' : 'below_nisab',
            date: currentGregorian, 
            hijriDate: currentHijriDate, 
            ...(isEligible ? { nextDueDateGregorian, nextDueDateHijri } : {})
        });
    } catch (error) { res.status(500).json({ success: false, message: error.message }); }
};

const calculatePastZakat = async (req, res) => {
    try {
        const { englishDate, netCash, goldGm, silverGm, singleYear = false } = req.body || {};

        const singleYearRes = parseBooleanFlag(singleYear, 'singleYear', { defaultValue: false });
        if (!singleYearRes.valid) return res.status(400).json({ success: false, message: singleYearRes.message });
        const isSingleYear = singleYearRes.value;

        const cashRes = parseStrictNumber(netCash, 'netCash', { allowUndefined: true, defaultValue: 0, min: 0 });
        if (!cashRes.valid) return res.status(400).json({ success: false, message: cashRes.message });

        const goldRes = parseStrictNumber(goldGm, 'goldGm', { allowUndefined: true, defaultValue: 0, min: 0 });
        if (!goldRes.valid) return res.status(400).json({ success: false, message: goldRes.message });

        const silverRes = parseStrictNumber(silverGm, 'silverGm', { allowUndefined: true, defaultValue: 0, min: 0 });
        if (!silverRes.valid) return res.status(400).json({ success: false, message: silverRes.message });

        const dateRes = validateStrictIsoDate(englishDate, 'englishDate', { minYear: 2021 });
        if (!dateRes.valid) return res.status(400).json({ success: false, message: dateRes.message });

        const startHijri = getHijriParts(dateRes.value);
        const anniversaryDay = startHijri.day;
        const anniversaryMonth = startHijri.monthName;
        let currentHijriYear = moment().tz('Asia/Kolkata').subtract(1, 'days').iYear();
        let loopYear = startHijri.year + 1;
        let yearlyBreakdown = [];
        let totalPendingZakat = 0;
        let currentWealth = cashRes.value;

        while (loopYear <= currentHijriYear) {
            const searchString = new RegExp(`^${anniversaryDay} ${anniversaryMonth} ${loopYear}`, 'i');
            let pastRate = await PastRate.findOne({ hijriDate: searchString });
            if (!pastRate) {
                const monthSearch = new RegExp(`${anniversaryMonth} ${loopYear}`, 'i');
                pastRate = await PastRate.findOne({ hijriDate: monthSearch });
                if (!pastRate) { loopYear++; if (isSingleYear) break; continue; }
            }
            const goldRate = Number(pastRate.goldRatePerGram);
            const silverRate = Number(pastRate.silverRatePerGram);
            const nisab = NISAB_SILVER_WEIGHT * silverRate;
            const totalWealthAtPoint = currentWealth + (goldRes.value * goldRate) + (silverRes.value * silverRate);
            if (!Number.isFinite(totalWealthAtPoint)) {
                return res.status(400).json({ success: false, message: "Calculated wealth exceeds supported numeric limits." });
            }
            if (totalWealthAtPoint >= nisab) {
                const zakatForThisYear = totalWealthAtPoint * ZAKAT_RATE;
                currentWealth -= zakatForThisYear;
                totalPendingZakat += zakatForThisYear;
                yearlyBreakdown.push({ year: loopYear, hijriDate: pastRate.hijriDate, gregorianDate: pastRate.date, totalWealth: totalWealthAtPoint, nisab: nisab, zakatAmount: zakatForThisYear, status: "Eligible" });
            } else {
                yearlyBreakdown.push({ year: loopYear, hijriDate: pastRate.hijriDate, gregorianDate: pastRate.date, totalWealth: totalWealthAtPoint, nisab: nisab, zakatAmount: 0, status: "Below Nisab" });
            }
            if (isSingleYear) break;
            loopYear++;
        }
        return res.status(200).json({ success: true, anniversary: `${anniversaryDay} ${anniversaryMonth}`, totalPendingZakat, yearlyBreakdown });
    } catch (error) { res.status(500).json({ success: false, message: error.message }); }
};

const calculatePastZakatBulk = async (req, res) => {
    try {
        const { startDate, yearsCount: rawYearsCount, wealthArray } = req.body || {};

        const yearsRes = parseStrictNumber(rawYearsCount, 'yearsCount', {
            allowUndefined: false,
            integerOnly: true,
            min: 1,
            max: MAX_YEARS_COUNT
        });
        if (!yearsRes.valid) {
            return res.status(400).json({ success: false, message: yearsRes.message });
        }
        if (!Array.isArray(wealthArray)) {
            return res.status(400).json({ success: false, message: 'wealthArray must be an array.' });
        }
        if (wealthArray.length > MAX_YEARS_COUNT) {
            return res.status(400).json({ success: false, message: `wealthArray cannot exceed ${MAX_YEARS_COUNT} years.` });
        }

        const dateRes = validateStrictIsoDate(startDate, 'startDate', { minYear: 2021 });
        if (!dateRes.valid) {
            return res.status(400).json({ success: false, message: dateRes.message });
        }

        const yearsCount = yearsRes.value;
        const startHijri = getHijriParts(dateRes.value);

        console.log('Connected Database:', mongoose.connection.name);
        console.log('Connected Host:', mongoose.connection.host);
        console.log('PastRate Collection:', PastRate.collection.name);
        console.log('Total PastRate Documents:', await PastRate.countDocuments());
        console.log('Selected Gregorian Date:', startDate);
        console.log('Calculated Hijri Parts:', startHijri);

        const anniversaryDay = startHijri.day;
        const anniversaryMonth = startHijri.monthName;
        let yearlyBreakdown = [];
        let totalPendingZakat = 0;
        let cumulativeUnpaidZakat = 0;

        for (let i = 0; i < yearsCount; i++) {
            const loopYear = startHijri.year + i + 1; 
            console.log(`[Bulk] Processing Year: ${loopYear}, Month: ${anniversaryMonth}, Day: ${anniversaryDay}`);
            
            const gregMoment = getIstHijriAnniversaryMoment(startHijri, loopYear);
            if (isIstDateInFuture(gregMoment)) {
                console.log(`[Bulk] Year ${loopYear} is in the future, skipping.`);
                break;
            }

            const yearInputs = wealthArray[i];
            if (!yearInputs || typeof yearInputs !== 'object') {
                return res.status(400).json({ success: false, message: `Missing wealth inputs for year ${i + 1}.` });
            }

            const cashRes = parseStrictNumber(yearInputs.cash, `wealthArray[${i}].cash`, { allowUndefined: true, defaultValue: 0, min: 0 });
            if (!cashRes.valid) return res.status(400).json({ success: false, message: cashRes.message });

            const goldRes = parseStrictNumber(yearInputs.goldGm, `wealthArray[${i}].goldGm`, { allowUndefined: true, defaultValue: 0, min: 0 });
            if (!goldRes.valid) return res.status(400).json({ success: false, message: goldRes.message });

            const silverRes = parseStrictNumber(yearInputs.silverGm, `wealthArray[${i}].silverGm`, { allowUndefined: true, defaultValue: 0, min: 0 });
            if (!silverRes.valid) return res.status(400).json({ success: false, message: silverRes.message });

            const userCash = cashRes.value;
            const userGoldGm = goldRes.value;
            const userSilverGm = silverRes.value;

            
const searchString = new RegExp(
    `^${anniversaryDay}\\s+${anniversaryMonth}\\s+${loopYear}(\\s|$)`,
    'i'
);

console.log(`[Bulk] Searching with regex: ${searchString}`);

const selectedRate = await PastRate.findOne({
    hijriDate: searchString
}).lean();

if (!selectedRate) {
    console.warn(
        `[Bulk] EXACT RATE NOT FOUND for ${anniversaryDay} ${anniversaryMonth} ${loopYear}`
    );

    yearlyBreakdown.push({
        year: loopYear,
        hijriDate: `${anniversaryDay} ${anniversaryMonth} ${loopYear} AH`,
        gregorianDate: new Date(Date.UTC(gregMoment.year(), gregMoment.month(), gregMoment.date())),
        userWealth: null,
        nisab: null,
        zakatAmount: null,
        rateMissing: true,
        status: "Rate Data Missing"
    });

    continue;
}

            
            console.log(`[Bulk] Found Rate: Gold=${selectedRate.goldRatePerGram}, Silver=${selectedRate.silverRatePerGram}`);

            const nisab = NISAB_SILVER_WEIGHT * selectedRate.silverRatePerGram;
            const userProvidedWealth = userCash + (userGoldGm * selectedRate.goldRatePerGram) + (userSilverGm * selectedRate.silverRatePerGram);
            if (!Number.isFinite(userProvidedWealth)) {
                return res.status(400).json({ success: false, message: 'Calculated wealth exceeds supported numeric limits.' });
            }
            const effectiveWealth = userProvidedWealth - cumulativeUnpaidZakat;
            
            if (effectiveWealth >= nisab) {
                const zakatForThisYear = effectiveWealth * ZAKAT_RATE;
                cumulativeUnpaidZakat += zakatForThisYear;
                totalPendingZakat += zakatForThisYear;
                yearlyBreakdown.push({ year: loopYear, hijriDate: selectedRate.hijriDate, gregorianDate: selectedRate.date, userWealth: userProvidedWealth, effectiveWealth, nisab, zakatAmount: zakatForThisYear, status: "Eligible" });
            } else {
                yearlyBreakdown.push({ year: loopYear, hijriDate: selectedRate.hijriDate, gregorianDate: selectedRate.date, userWealth: userProvidedWealth, effectiveWealth, nisab, zakatAmount: 0, status: "Below Nisab" });
            }
        }
        if (yearlyBreakdown.length === 0 || yearlyBreakdown.every((y) => y.rateMissing)) {
            return res.status(400).json({
                success: false,
                message: 'Historical rate data is unavailable for the selected period. Supported range is 2021 to today.'
            });
        }
        return res.status(200).json({ success: true, cycleBroken: false, totalPendingZakat, yearlyBreakdown });
    } catch (error) { res.status(500).json({ success: false, message: error.message }); }
};

const getPastDates = async (req, res) => {
    try {
        const { startDate, yearsCount: rawYearsCount } = req.body || {};
        const yearsRes = parseStrictNumber(rawYearsCount, 'yearsCount', {
            allowUndefined: false,
            integerOnly: true,
            min: 1,
            max: MAX_YEARS_COUNT
        });
        if (!yearsRes.valid) {
            return res.status(400).json({ success: false, message: yearsRes.message });
        }
        const dateRes = validateStrictIsoDate(startDate, 'startDate', { minYear: 2021 });
        if (!dateRes.valid) {
            return res.status(400).json({ success: false, message: dateRes.message });
        }
        const yearsCount = yearsRes.value;
        const startHijri = getHijriParts(dateRes.value);
        const anniversaryDay = startHijri.day;
        const anniversaryMonth = startHijri.monthName;
        let dates = [];
        for (let i = 0; i < yearsCount; i++) {
            const loopYear = startHijri.year + i + 1;
            const gregMoment = getIstHijriAnniversaryMoment(startHijri, loopYear);
            dates.push({
                gregorian: gregMoment.format('DD-MM-YYYY'),
                hijri: `${anniversaryDay} ${anniversaryMonth} ${loopYear} AH`,
                isFuture: isIstDateInFuture(gregMoment)
            });
        }
        res.status(200).json({ success: true, dates });
    } catch (error) { res.status(500).json({ success: false, message: error.message }); }
};

const forceUpdateRates = async (req, res) => {
    try {
        const { updateRates } = require('../utils/cronJob');
        const updatedData = await updateRates(true);
        if (updatedData) res.status(200).json({ success: true, message: "Sync complete.", data: updatedData });
        else res.status(500).json({ success: false, message: "Sync failed." });
    } catch (error) { res.status(500).json({ success: false, message: error.message }); }
};

const validateRateInputs = (goldRateRaw, silverRateRaw, dateRaw = null) => {
    const gold = Number(goldRateRaw);
    const silver = Number(silverRateRaw);

    if (
        goldRateRaw === undefined || goldRateRaw === null || goldRateRaw === '' ||
        !Number.isFinite(gold) || gold <= 0 || gold > 1000000
    ) {
        return { valid: false, message: 'Invalid gold rate. Must be a positive finite number between 0 and 1,000,000 per gram.' };
    }

    if (
        silverRateRaw === undefined || silverRateRaw === null || silverRateRaw === '' ||
        !Number.isFinite(silver) || silver <= 0 || silver > 100000
    ) {
        return { valid: false, message: 'Invalid silver rate. Must be a positive finite number between 0 and 100,000 per gram.' };
    }

    let validatedDate = null;
    if (dateRaw !== null && dateRaw !== undefined && dateRaw !== '') {
        const dateCheck = validateStrictIsoDate(dateRaw, 'date', { minYear: 2021, maxYear: 2100 });
        if (!dateCheck.valid) {
            return { valid: false, message: dateCheck.message };
        }
        validatedDate = dateCheck.momentDate;
    }

    return { valid: true, goldRatePerGram: gold, silverRatePerGram: silver, validatedDate };
};

const updateRatesManual = async (req, res) => {
    try {
        const { date, goldRatePerGram, silverRatePerGram } = req.body;

        const validation = validateRateInputs(goldRatePerGram, silverRatePerGram, date);
        if (!validation.valid) {
            return res.status(400).json({ success: false, message: validation.message });
        }

        // Use IST Today or validated date anchored to IST
        const targetIST = validation.validatedDate || moment().tz("Asia/Kolkata").startOf('day');
        const targetDate = new Date(Date.UTC(targetIST.year(), targetIST.month(), targetIST.date()));
        
        const hijriMonths = ["Muharram", "Safar", "Rabi' al-awwal", "Rabi' al-thani", "Jumada al-ula", "Jumada al-akhira", "Rajab", "Sha'ban", "Ramadan", "Shawwal", "Dhu al-Qi'dah", "Dhu al-Hijjah"];
        const m = moment(targetDate).tz('Asia/Kolkata').subtract(1, 'days');
        const hDate = `${m.iDate()} ${hijriMonths[m.iMonth()]} ${m.iYear()} AH`;
        const dayName = new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(targetDate);
        
        const updatedRate = await PastRate.findOneAndUpdate(
            { date: targetDate },
            { day: dayName, hijriDate: hDate, goldRatePerGram: validation.goldRatePerGram, silverRatePerGram: validation.silverRatePerGram },
            { upsert: true, new: true }
        );
        res.status(200).json({ success: true, message: "Manual rates saved.", data: updatedRate });
    } catch (error) { res.status(500).json({ success: false, message: error.message }); }
};

module.exports = { calculateCurrentZakat, calculatePastZakat, calculatePastZakatBulk, getPastDates, forceUpdateRates, updateRatesManual, validateRateInputs };
