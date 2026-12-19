/**
 * rateLimiter.js
 * In-memory sliding window rate limiter for security-sensitive authentication endpoints.
 * Zero external dependencies.
 * Note: State is process-local (effective for single-instance Render deployments; resets on restart).
 */

const createRateLimiter = ({
  scope = 'auth',
  windowMs = 15 * 60 * 1000, // 15 minutes default
  max = 5,                    // 5 attempts per window default
  skipSuccessfulRequests = false,
  maxEntries = 10000,
  message = 'Too many requests. Please try again later.'
}) => {
  const requests = new Map();

  // Periodic cleanup to avoid memory leaks (runs every 5 minutes)
  const cleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [key, data] of requests.entries()) {
      if (now - data.startTime > windowMs) {
        requests.delete(key);
      }
    }
  }, 5 * 60 * 1000);

  if (cleanupInterval.unref) {
    cleanupInterval.unref(); // Don't prevent Node process from exiting
  }

  return (req, res, next) => {
    // In test environment, allow explicit bypass header for non-rate-limit tests
    if (process.env.NODE_ENV === 'test' && req.headers['x-bypass-rate-limit'] === 'true') {
      return next();
    }

    // Use Express req.ip (respecting app.set('trust proxy', 1)) to prevent leftmost X-Forwarded-For spoofing
    const rawIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const clientIp = String(rawIp).trim() || 'unknown';

    const key = `${scope}_${clientIp}`;
    const now = Date.now();

    let record = requests.get(key);
    if (!record || now - record.startTime > windowMs) {
      if (!record && requests.size >= maxEntries) {
        const oldestKey = requests.keys().next().value;
        requests.delete(oldestKey);
      }
      record = { count: 0, startTime: now };
      requests.set(key, record);
    }

    if (record.count >= max) {
      const retryAfterSeconds = Math.max(1, Math.ceil((record.startTime + windowMs - now) / 1000));
      res.setHeader('Retry-After', retryAfterSeconds);
      return res.status(429).json({
        success: false,
        message
      });
    }

    // Increment synchronously so concurrent bursts cannot bypass the limit
    record.count++;

    if (skipSuccessfulRequests) {
      let adjusted = false;
      res.on('finish', () => {
        if (!adjusted && res.statusCode < 400) {
          adjusted = true;
          record.count = Math.max(0, record.count - 1);
        }
      });
    }

    next();
  };
};

// Register limiter: throttles automated account-enumeration probes against signup
const registerLimiter = createRateLimiter({
  scope: 'register',
  windowMs: 15 * 60 * 1000,
  max: 25,
  skipSuccessfulRequests: true,
  message: 'Too many registration attempts. Please try again after 15 minutes.'
});

// Login limiter: blocks repeated failed login attempts without locking out legitimate successful logins
const loginLimiter = createRateLimiter({
  scope: 'login',
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  message: 'Too many failed login attempts. Please try again after 15 minutes.'
});

// Google auth limiter: protects OAuth verification endpoint from token-stuffing/flooding
const googleAuthLimiter = createRateLimiter({
  scope: 'google_auth',
  windowMs: 15 * 60 * 1000,
  max: 20,
  skipSuccessfulRequests: true,
  message: 'Too many Google authentication attempts. Please try again after 15 minutes.'
});

// Specialized limiter for forgot password OTP requests (5 per 15 minutes)
const forgotPasswordLimiter = createRateLimiter({
  scope: 'forgot_password',
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: 'Too many password reset requests from this IP. Please try again after 15 minutes.'
});

// Specialized limiter for 6-digit OTP verification attempts (15 per 15 minutes per IP)
const verifyOtpLimiter = createRateLimiter({
  scope: 'verify_reset_otp',
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: 'Too many OTP verification attempts from this IP. Please try again after 15 minutes.'
});

// Specialized limiter for reset password completion (10 per 15 minutes)
const resetPasswordLimiter = createRateLimiter({
  scope: 'reset_password',
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many reset attempts from this IP. Please try again after 15 minutes.'
});

module.exports = {
  createRateLimiter,
  registerLimiter,
  loginLimiter,
  googleAuthLimiter,
  forgotPasswordLimiter,
  verifyOtpLimiter,
  resetPasswordLimiter
};
