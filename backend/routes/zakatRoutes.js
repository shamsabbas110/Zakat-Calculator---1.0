const express = require('express');
const path = require('path');
const router = express.Router();
const multer = require('multer');
const moment = require('moment-hijri');
require('moment-timezone'); // Extends the moment object above
moment.locale('en');

const { requireAuth, optionalAuth, requireAdmin } = require('../middleware/authMiddleware');

// Import our controller functions
const { 
  calculateMissedZakat, 
  calculatePastZakatArray,
  uploadReceipt,
  saveZakatRecord,
  getZakatHistory,
  deleteZakatRecord,
  testDbConnection
} = require('../controllers/zakatController');

const {
  calculateCurrentZakat,
  calculatePastZakat,
  calculatePastZakatBulk,
  getPastDates,
  forceUpdateRates,
  updateRatesManual,
  validateRateInputs
} = require('../controllers/calculationController');

const MAX_RECEIPT_FILE_SIZE = 5 * 1024 * 1024; // 5 MB max upload limit
const ALLOWED_RECEIPT_TYPES = new Map([
  ['image/jpeg', ['.jpg', '.jpeg']],
  ['image/png', ['.png']],
  ['image/webp', ['.webp']]
]);

const detectImageFormat = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_RECEIPT_FILE_SIZE,
    files: 1
  },
  fileFilter: (req, file, cb) => {
    const mime = (file?.mimetype || '').toLowerCase().trim();
    const ext = path.extname(file?.originalname || '').toLowerCase();
    const allowedExts = ALLOWED_RECEIPT_TYPES.get(mime);
    if (!allowedExts || !allowedExts.includes(ext)) {
      const err = new Error('Unsupported receipt file type. Only JPEG (.jpg/.jpeg), PNG (.png), and WebP (.webp) images are allowed.');
      err.status = 400;
      return cb(err);
    }
    return cb(null, true);
  }
});

const handleReceiptUpload = (req, res, next) => {
  const uploadSingle = upload.single('receiptImage');
  uploadSingle(req, res, (err) => {
    if (err) {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({
            success: false,
            message: 'Receipt image exceeds the 5 MB maximum file size limit.'
          });
        }
        return res.status(400).json({
          success: false,
          message: err.message || 'Invalid multipart receipt upload.'
        });
      }
      return res.status(err.status || 400).json({
        success: false,
        message: err.message || 'Malformed receipt upload request.'
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: 'No image file provided.'
      });
    }

    const detectedMime = detectImageFormat(req.file.buffer);
    const declaredMime = (req.file.mimetype || '').toLowerCase().trim();
    if (!detectedMime || detectedMime !== declaredMime) {
      req.file = undefined;
      return res.status(400).json({
        success: false,
        message: 'Invalid receipt image content. File signature does not match declared JPEG, PNG, or WebP format.'
      });
    }

    return next();
  });
};

// --- PUBLIC CALCULATION & RATE ROUTES ---

router.get('/test-db', testDbConnection);

router.get('/rates', async (req, res) => {
    try {
        const PastRate = require('../models/PastRate');
        const latestRate = await PastRate.findOne().sort({ date: -1 });

        if (!latestRate) {
            return res.status(404).json({ success: false, message: "No rates found in database" });
        }
        
        // --- DYNAMIC TODAY (IST) ---
        const nowIST = moment().tz("Asia/Kolkata");
        const todayDateStr = nowIST.format('YYYY-MM-DD');
        
        // Use the harmonized moment with IST lock and -1 day adjustment
        const hToday = moment(nowIST.toDate()).tz("Asia/Kolkata").subtract(1, 'days');
        const hijriMonths = ["Muharram", "Safar", "Rabi' al-awwal", "Rabi' al-thani", "Jumada al-ula", "Jumada al-akhira", "Rajab", "Sha'ban", "Ramadan", "Shawwal", "Dhu al-Qi'dah", "Dhu al-Hijjah"];
        const hijriDisplay = `${hToday.iDate()} ${hijriMonths[hToday.iMonth()]} ${hToday.iYear()} AH`;

        const NISAB_SILVER_WEIGHT = 612.36;
        const nisab = NISAB_SILVER_WEIGHT * latestRate.silverRatePerGram;

        // Compute supported historical range dynamically in Asia/Kolkata from 2021 onwards
        // and clamp maxSupportedDate to the latest available PastRate record.
        const { computeSupportedHistoricalRange } = require('../utils/numericValidation');
        const earliestRate = await PastRate.findOne().sort({ date: 1 }).select('date').lean();
        const {
            minSupportedDate,
            maxSupportedDate,
            maxSupportedYears
        } = computeSupportedHistoricalRange({
            minRateDate: earliestRate?.date,
            latestRateDate: latestRate.date,
            now: nowIST.toDate()
        });
        
        res.status(200).json({
            success: true,
            goldRate: latestRate.goldRatePerGram,
            silverRate: latestRate.silverRatePerGram,
            nisab,
            date: todayDateStr,
            hijriDate: hijriDisplay,
            minSupportedDate,
            maxSupportedDate,
            maxSupportedYears
        });
    } catch (error) {
        console.error("❌ Error in /rates:", error.message);
        res.status(500).json({ success: false, message: error.message });
    }
});

// Calculation endpoints (preserve all existing mathematical logic)
router.post('/current', optionalAuth, calculateCurrentZakat);
router.post('/past', calculatePastZakat);
router.post('/past-bulk', calculatePastZakatBulk);
router.post('/past-dates', getPastDates);
router.post('/missed', calculateMissedZakat);
router.post('/calculate-past', optionalAuth, calculatePastZakatArray);

// --- PROTECTED USER RECORD STORAGE ROUTES (User Data Isolation) ---
router.post('/save', requireAuth, saveZakatRecord);
router.get('/history', requireAuth, getZakatHistory);
router.delete('/:id', requireAuth, deleteZakatRecord);
router.post('/upload-receipt', requireAuth, handleReceiptUpload, uploadReceipt);

// --- ADMIN ROUTES (Protected by JWT Authentication + Explicit Admin Role) ---
router.post('/admin/update-rates', requireAuth, requireAdmin, forceUpdateRates);
router.post('/admin/update-rates-manual', requireAuth, requireAdmin, updateRatesManual);

router.post('/update-manual-rates', requireAuth, requireAdmin, async (req, res) => {
    const { goldRate, silverRate } = req.body;
    const validation = validateRateInputs(goldRate, silverRate);
    if (!validation.valid) {
        return res.status(400).json({ success: false, message: validation.message });
    }

    try {
        const PastRate = require('../models/PastRate');
        const nowIST = moment().tz("Asia/Kolkata");
        const targetDate = new Date(Date.UTC(nowIST.year(), nowIST.month(), nowIST.date()));
        const m = moment(targetDate).tz("Asia/Kolkata").subtract(1, 'days');
        const hijriMonths = ["Muharram", "Safar", "Rabi' al-awwal", "Rabi' al-thani", "Jumada al-ula", "Jumada al-akhira", "Rajab", "Sha'ban", "Ramadan", "Shawwal", "Dhu al-Qi'dah", "Dhu al-Hijjah"];
        const hDate = `${m.iDate()} ${hijriMonths[m.iMonth()]} ${m.iYear()} AH`;
        const dayName = new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(targetDate);
        const updatedRate = await PastRate.findOneAndUpdate(
            { date: targetDate },
            { day: dayName, hijriDate: hDate, goldRatePerGram: validation.goldRatePerGram, silverRatePerGram: validation.silverRatePerGram },
            { upsert: true, new: true }
        );
        res.status(200).json({ success: true, message: "Rates updated!", data: updatedRate });
    } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

module.exports = router;
