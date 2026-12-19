const express = require('express');
const router = express.Router();
const {
  register,
  login,
  googleAuth,
  getMe,
  updateProfile,
  forgotPassword,
  verifyResetOtp,
  resetPassword
} = require('../controllers/authController');
const { requireAuth } = require('../middleware/authMiddleware');
const {
  registerLimiter,
  loginLimiter,
  googleAuthLimiter,
  forgotPasswordLimiter,
  verifyOtpLimiter,
  resetPasswordLimiter
} = require('../middleware/rateLimiter');

// Public authentication routes (signup, login & Google flows rate-limited)
router.post('/register', registerLimiter, register);
router.post('/login', loginLimiter, login);
router.post('/google', googleAuthLimiter, googleAuth);
router.post('/google/login', googleAuthLimiter, (req, res) => { req.body.mode = 'login'; return googleAuth(req, res); });
router.post('/google/signup', googleAuthLimiter, (req, res) => { req.body.mode = 'signup'; return googleAuth(req, res); });

// Password Reset OTP routes (rate-limited)
router.post('/forgot-password', forgotPasswordLimiter, forgotPassword);
router.post('/verify-reset-otp', verifyOtpLimiter, verifyResetOtp);
router.post('/reset-password', resetPasswordLimiter, resetPassword);
router.post('/reset-password/:token', resetPasswordLimiter, resetPassword);

// Protected routes (require valid JWT)
router.get('/me', requireAuth, getMe);
router.put('/profile', requireAuth, updateProfile);

module.exports = router;
